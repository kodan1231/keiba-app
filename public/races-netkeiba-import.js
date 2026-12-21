// netkeiba のページをブックマークレットから受け取って取り込む(2026-10-08追加)。
// 仕様は docs/design/netkeiba-bookmarklet.md。
//
// 流れ: PC の Chrome で netkeiba の馬柱(5走)/結果ページを開き、ブックマークレット「馬券帳へ取込」を押す
//   → このページ(races.html?nk=1)が新しいタブで開く → こちらから opener へ "nk-ready" を送る
//   → ブックマークレットがページの HTML を postMessage で送ってくる → public/netkeiba-html.js で読み取る
//   - 馬柱(5走): 出走馬表モーダル(未登録のレースは新規登録)を開き、貼り付け取り込みと同じ確認画面を出す
//   - 結果: 確認画面(#nk-result-modal)を出し、「反映する」で結果取込API(POST /api/races/results-import)へ送る
// 受け取れない場合(netkeiba 側の設定で opener が切れている等)は、ブックマークレットがクリップボードへ
// コピーした内容を貼り付けて読み込む。アプリから netkeiba へは問い合わせない。

// 2026-10-10: JRA公式(PC版)の出走馬一覧・結果ページも受け取る(docs/design/netkeiba-bookmarklet.md「JRA公式ページ」)
// 2026-10-14: 過去レース(db.netkeiba.com)が漏れていて自動で受け取れず、毎回貼り付けになっていたため足した
const NK_ORIGINS = ["https://race.netkeiba.com", "https://nar.netkeiba.com", "https://db.netkeiba.com", "https://www.jra.go.jp"];
const JRA_ORIGIN = "https://www.jra.go.jp";
const NK_RECEIVE_TIMEOUT_MS = 5000;

const nkWanted = new URLSearchParams(window.location.search).get("nk") === "1";
let nkStarted = false;
let nkHandled = false;
let nkResultRecord = null;     // 結果取込に送るレコード
let nkResultExisting = null;   // 既存レース(GET /api/races/:id。無ければ null)
let nkJockeyAliasMap = new Map();
let nkKnownJockeys = null;     // [{ name, rides }](候補用。必要になったときだけ取る)

const nkReceivePanel = document.getElementById("nk-receive-panel");
const nkReceiveStatus = document.getElementById("nk-receive-status");
const nkResultModal = document.getElementById("nk-result-modal");

// races.js の loadRaces() の最後から呼ばれる(レース一覧の読み込み後でないと既存レースを探せないため)。
function nkOnRacesLoaded() {
  if (!nkWanted || nkStarted) return;
  nkStarted = true;
  if (!window.currentUser?.isAdmin) {
    alert("netkeibaからの取り込みは管理者のみ行えます。");
    return;
  }
  nkReceivePanel.hidden = false;
  window.addEventListener("message", nkOnMessage);
  // opener(netkeiba のタブ)へ「受け取れる状態になった」と伝える。opener の origin は2つのどちらかなので両方へ送る
  // (一致しない方は破棄される)。
  if (window.opener) {
    for (const o of NK_ORIGINS) {
      try { window.opener.postMessage("nk-ready", o); } catch { /* 無視 */ }
    }
  }
  setTimeout(() => {
    if (!nkHandled) document.getElementById("nk-paste-area").hidden = false;
  }, NK_RECEIVE_TIMEOUT_MS);
}

function nkOnMessage(e) {
  if (!NK_ORIGINS.includes(e.origin)) return;
  const data = e.data;
  // "nk-list"(2026-11-30): 地方のレース一覧から集めた race_id(docs/design/netkeiba-bookmarklet.md「地方の一括取り込み」)
  if (!data || (data.type !== "nk-page" && data.type !== "nk-list")) return;
  let host = "";
  try { host = new URL(data.url).origin; } catch { return; }
  if (host !== e.origin) return;
  nkHandlePage(data);
}

document.getElementById("nk-paste-btn")?.addEventListener("click", () => {
  const text = document.getElementById("nk-paste-text").value.trim();
  let data = null;
  try { data = JSON.parse(text); } catch { /* 下で案内 */ }
  if (!data || data.type !== "nk-page" || typeof data.html !== "string") {
    alert("ブックマークレットがコピーした内容ではありません。netkeibaのページでもう一度ブックマークレットを押してから貼り付けてください。");
    return;
  }
  nkHandlePage(data);
});

function nkFinishReceive(message) {
  nkHandled = true;
  window.removeEventListener("message", nkOnMessage);
  document.getElementById("nk-paste-area").hidden = true;
  nkReceiveStatus.textContent = message;
  history.replaceState(null, "", "races.html");
}

function nkHandlePage(data) {
  if (nkHandled) return;
  if (data.type === "nk-list") {
    nkHandleNarList(data);
    return;
  }
  // JRA公式のページは URL が共通(/JRADB/accessD.html 等)のため、中身で出走馬一覧か結果かを判定する
  let origin = "";
  try { origin = new URL(data.url).origin; } catch { /* 下で案内 */ }
  if (origin === JRA_ORIGIN) {
    nkHandleJraPage(new DOMParser().parseFromString(data.html, "text/html"));
    return;
  }
  const kind = nkPageKind(data.url);
  if (!kind) {
    alert("netkeibaの馬柱(5走)・結果・払戻、または過去レース(db.netkeiba.com/race/…)のページではありません。");
    return;
  }
  const doc = new DOMParser().parseFromString(data.html, "text/html"); // スクリプトは実行されない
  // 過去レースのデータベース(db.netkeiba.com/race/<ID>/。2026-10-13追加): 結果・払戻と同じ確認画面へ。調教師はフルネームなのでそのまま送る
  if (kind === "db_result") {
    const record = nkParseDbResult(doc);
    if (!record) {
      alert("過去レースのページから結果を読み取れませんでした。");
      return;
    }
    nkFinishReceive(`結果を受け取りました(netkeibaデータベース): ${record.race_date} ${record.track}${record.race_number}R ${record.race_name || ""}`.trim());
    nkOpenResult(record);
    return;
  }
  const meta = nkParseRaceMeta(doc);
  if (!meta) {
    alert("ページからレースの開催日・競馬場・レース番号を読み取れませんでした。");
    return;
  }
  const raceLabel = `${meta.race_date} ${meta.track}${meta.race_number}R ${meta.race_name || ""}`.trim();
  if (kind === "shutuba_past") {
    const horses = nkParseShutubaPast(doc);
    if (!horses.length) {
      alert("出走馬を読み取れませんでした(枠順確定前のページは読み取れません)。");
      return;
    }
    nkFinishReceive(`馬柱を受け取りました: ${raceLabel}(${horses.length}頭)`);
    nkOpenShutuba(meta, horses);
  } else {
    // 結果ページからまとめて(2026-12-07): ページの中に他のレースがあれば、このレースだけか、まとめてかを選ぶ。
    // まとめてなら一覧から来たときと同じ選ぶ画面へ(netkeiba のタブが読みに行く。貼り付けで来たときは opener が無いのでこのレースだけ)
    let ids = Array.isArray(data.race_ids) ? data.race_ids.filter((id) => /^\d{12}$/.test(String(id))) : [];
    // 中央(2026-12-07 実機で修正): ページの中の全リンクだと、競馬場の切り替え(他の場は 1R だけ)と、ページの他の場所にある
    // 別の日のレースへのリンクが混ざる。競馬場・R の切り替えは href が "?race_id=…" の相対リンクなので、それだけを使い、
    // 開催(race_id の先頭10桁)ごとに 1〜12R をそろえる。どれも同じ日なので開催日はこのページの日付
    let groupDates = null;
    if (new URL(data.url).hostname === "race.netkeiba.com") {
      const prefixes = new Set([...doc.querySelectorAll('a[href^="?race_id="]')]
        .map((a) => (a.getAttribute("href").match(/^\?race_id=(\d{10})\d{2}$/) || [])[1]).filter(Boolean));
      if (prefixes.size) {
        ids = [...prefixes].flatMap((p) => Array.from({ length: 12 }, (_, i) => `${p}${String(i + 1).padStart(2, "0")}`));
        groupDates = new Map([...prefixes].map((p) => [p, meta.race_date]));
      }
    }
    if (ids.length > 1 && window.opener
      && confirm(`この日の${groupDates ? `${groupDates.size}場・` : ""}${ids.length}レースをまとめて取り込めます。\nOK: まとめて取り込む(レースを選ぶ画面へ)\nキャンセル: このレースだけ取り込む`)) {
      nkHandleNarList({ url: data.url, race_ids: ids, v: data.v }, groupDates);
      return;
    }
    const record = nkParseResult(doc);
    if (!record) {
      alert("結果を読み取れませんでした(確定前のレースは読み取れません)。");
      return;
    }
    // 中央(race.netkeiba.com)の結果ページの調教師は略称(例「橋口」)のため送らない。
    // 送ると馬情報マスタの調教師(フルネーム)が略称で上書きされる(applyImportedTrainerNames)。
    if (new URL(data.url).hostname === "race.netkeiba.com") {
      record.race_results = record.race_results.map((r) => ({ ...r, trainer: null }));
    }
    nkFinishReceive(`結果を受け取りました: ${raceLabel}`);
    nkOpenResult(record);
  }
}

// ---------- JRA公式の出走馬一覧・結果ページ(2026-10-10) ----------
// 出走馬一覧(public/jra-entries-html.js)は出走馬一覧の取込API、結果(public/jra-result-html.js)は結果取込APIへ、
// 1開催日・1競馬場の全レースをまとめて送る(PDFインポート・ユーザースクリプトと同じAPI。サーバー側の変更は無い)。
let nkBatch = null; // { kind: "entries" | "result", records }

function nkHandleJraPage(doc) {
  let kind = null;
  let records = [];
  let errors = [];
  if (jraEntriesHtmlIsPage(doc)) {
    kind = "entries";
    ({ records, errors } = jraEntriesHtmlParsePage(doc));
  } else if (doc.querySelector(".race_result_unit")) {
    kind = "result";
    const parsed = jraResultHtmlParsePage(doc);
    records = parsed.records || [];
    errors = parsed.diagnostics?.errors || [];
  } else {
    alert("JRAの出走馬一覧(出馬表)またはレース結果のページではありません。");
    return;
  }
  if (!records.length) {
    alert(`ページからレースを読み取れませんでした。${errors.length ? "\n" + errors.join("\n") : ""}`);
    return;
  }
  const first = records[0];
  nkFinishReceive(`JRAの${kind === "entries" ? "出走馬一覧" : "レース結果"}を受け取りました: ${first.race_date} ${first.track}(${records.length}レース)`);
  showRaceDate(first.race_date);
  nkBatch = { kind, records };
  nkRenderBatch(errors);
}

function nkRenderBatch(errors) {
  const { kind, records } = nkBatch;
  const existingCount = records.filter((r) => nkFindRace(r)).length;
  document.getElementById("nk-batch-title").textContent = kind === "entries" ? "JRAの出走馬一覧を取り込む" : "JRAのレース結果を取り込む";
  document.getElementById("nk-batch-summary").textContent =
    `${records[0].race_date} ${records[0].track} ${records.length}レース(登録済み ${existingCount}・新規 ${records.length - existingCount})。` +
    (kind === "entries"
      ? "出走馬一覧PDFの取り込みと同じ扱いで、出走馬表を登録・更新します(馬名で突き合わせ、手で直した騎手等は取り込みの規則どおり)。"
      : "着順・払戻は取り込んだ内容で置き換え、全着順の記録も登録します(JRA結果の取り込みと同じ)。");
  const rows = records.map((r) => {
    const course = [r.course_type, r.distance ? `${r.distance}m` : ""].filter(Boolean).join("");
    const detail = kind === "entries"
      ? `${r.entries.length}頭 / 馬番${r.entries.some((e) => e.horse_number) ? "あり" : "なし(枠順確定前)"}`
      : `${r.race_results.length}頭 / 1〜3着 ${(r.finish_order || []).join("-") || "—"} / 払戻 ${Object.keys(r.payouts || {}).length}種`;
    return `<tr><td>${r.race_number}R</td><td>${escapeHtml(r.race_name || "")}</td><td>${escapeHtml(course)}</td><td>${escapeHtml(detail)}</td><td>${nkFindRace(r) ? "更新" : "新規"}</td></tr>`;
  }).join("");
  document.getElementById("nk-batch-preview").innerHTML = `
    ${errors.length ? `<p class="submit-message error">${errors.map((e) => escapeHtml(e)).join("<br>")}</p>` : ""}
    <div class="table-wrap"><table class="stats-table ub-preview-table">
      <thead><tr><th>R</th><th>レース名</th><th>コース</th><th>内容</th><th>状態</th></tr></thead><tbody>${rows}</tbody>
    </table></div>`;
  document.getElementById("nk-batch-message").hidden = true;
  document.getElementById("nk-batch-submit-btn").textContent = "登録する";
  document.getElementById("nk-batch-submit-btn").disabled = false;
  document.getElementById("nk-batch-modal").hidden = false;
}

const nkBatchModal = document.getElementById("nk-batch-modal");
// 地方の一括取り込み(2026-11-30)で読み込み中なら、netkeiba のタブに読むのをやめてもらう
function nkCloseBatchModal() {
  nkBatchModal.hidden = true;
  if (nkBatch?.kind?.startsWith("nar-")) nkNarCancel();
}
document.getElementById("nk-batch-cancel-btn")?.addEventListener("click", nkCloseBatchModal);
nkBatchModal?.addEventListener("click", (e) => { if (e.target === nkBatchModal) nkCloseBatchModal(); });
if (nkBatchModal) registerEscToClose(nkBatchModal, nkCloseBatchModal);

document.getElementById("nk-batch-submit-btn")?.addEventListener("click", async () => {
  if (!nkBatch) return;
  if (nkBatch.kind === "nar-select") { nkNarStartFetch(); return; }
  if (nkBatch.kind === "nar-confirm") { nkNarRegister(); return; }
  if (nkBatch.kind === "nar-fetching" || nkBatch.kind === "nar-done") return;
  const btn = document.getElementById("nk-batch-submit-btn");
  const msg = document.getElementById("nk-batch-message");
  btn.disabled = true;
  const isEntries = nkBatch.kind === "entries";
  const res = await authedFetch(isEntries ? "/api/races/entries-import" : "/api/races/results-import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // source: "jra" … JRA公式の取り込み(レース名・コース等を公式の値で上書きする。2026-10-16)
    body: JSON.stringify(isEntries ? { races: nkBatch.records, source: "jra" } : { races: nkBatch.records, mode: "overwrite", source: "jra" }),
  });
  const data = await res.json().catch(() => ({}));
  msg.hidden = false;
  if (!res.ok || data.ok === false) {
    btn.disabled = false;
    msg.className = "submit-message error";
    msg.textContent = data.error || "登録に失敗しました";
    return;
  }
  const results = data.results || [];
  const count = (st) => results.filter((r) => r.status === st).length;
  // unchanged(2026-10-16〜): 取り込んだ内容が今のデータと同じで、何も書き換えなかったレース(失敗ではない)
  const failed = results.filter((r) => !["created", "updated", "unchanged", "skipped"].includes(r.status));
  msg.className = failed.length ? "submit-message error" : "submit-message success";
  msg.textContent = `新規 ${count("created")}件・更新 ${count("updated")}件${count("unchanged") ? `・変更なし ${count("unchanged")}件` : ""}${failed.length ? `・失敗 ${failed.length}件(${failed.map((r) => r.key || "").join(" / ")})` : ""}で登録しました。`;
  await loadRaces();
  showRaceDate(nkBatch.records[0].race_date);
  if (!isEntries) nkPruneDataAudit(results.filter((r) => ["created", "updated", "unchanged"].includes(r.status)).map((r) => r.id));
  // 計算待ちに積まれた総合推奨馬の比率は、夜間(GitHub Actions)に総当たりで計算する(2026-10-18。以前はここで裏で計算していたが、
  // 総当たりは重く管理者の画面が重くなるためやめた。docs/design/screens.md「比率の選び方の見直し」)
});

function nkFindRace(meta) {
  return races.find((r) => r.race_date === meta.race_date && r.track === meta.track && Number(r.race_number) === meta.race_number) || null;
}

// ---------- 馬柱(5走) ----------
// 出走馬表モーダルを開いてから、貼り付け取り込みと同じ確認画面(startUmabashiraPreview)を出す。
// レース名・コース・距離は入力欄が空のときだけページの値で埋める。
async function nkOpenShutuba(meta, horses) {
  showRaceDate(meta.race_date);
  const existing = nkFindRace(meta);
  if (existing) {
    const res = await authedFetch(`/api/races/${encodeURIComponent(existing.id)}`);
    if (!res.ok) { alert("レース情報の取得に失敗しました"); return; }
    openEntriesModal(await res.json());
  } else {
    openEntriesModal(null, { race_date: meta.race_date, track: meta.track, race_number: String(meta.race_number) });
  }
  const fillIfEmpty = (id, value) => {
    const el = document.getElementById(id);
    if (el && !el.value && value !== null && value !== undefined) el.value = String(value);
  };
  fillIfEmpty("r-race-name", meta.race_name);
  fillIfEmpty("r-course-type", meta.course_type);
  fillIfEmpty("r-distance", meta.distance);
  document.getElementById("paste-area").hidden = false;
  startUmabashiraPreview(horses);
}

// ---------- 結果 ----------
const NK_BET_LABELS = { tan: "単勝", fuku: "複勝", wakuren: "枠連", umaren: "馬連", wide: "ワイド", umatan: "馬単", sanrenpuku: "3連複", sanrentan: "3連単" };
const NK_STATUS_LABELS = { scratched: "取消", excluded: "除外", stopped: "中止" };

function nkJockeyKey(name) {
  return String(name || "").replace(/^[☆▲△★◇]/, "").replace(/[　\s]+/g, "");
}

// 騎手名の扱い: ①騎手名エイリアスに登録済みなら正しい名前 ②登録済みのレースの出走馬表で同じ馬の騎手が
// この名前(略称)で始まる・含むならその騎手 ③既知の騎手名と同じなら そのまま ④それ以外は「未登録」として
// エイリアス登録の欄を出す(候補は既知の騎手名のうちこの名前を含むもの。騎乗数の多い順)。
function nkJockeyInfo(r) {
  const raw = r.jockey || "";
  const key = nkJockeyKey(raw);
  if (!key) return { raw, resolved: null, source: null, candidates: [] };
  const alias = nkJockeyAliasMap.get(key);
  if (alias) return { raw, resolved: alias, source: "alias", candidates: [] };
  const existingEntry = (nkResultExisting?.entries || []).find((e) => nkNameKey(e.horse_name) === nkNameKey(r.horse_name));
  const ej = existingEntry?.jockey ? nkJockeyKey(existingEntry.jockey) : "";
  if (ej && ej !== key && ej.includes(key)) return { raw, resolved: existingEntry.jockey, source: "entry", candidates: [] };
  if (ej && ej === key) return { raw, resolved: null, source: "known", candidates: [] };
  const known = nkKnownJockeys || [];
  if (known.some((j) => nkJockeyKey(j.name) === key)) return { raw, resolved: null, source: "known", candidates: [] };
  const candidates = known.filter((j) => nkJockeyKey(j.name).includes(key)).slice(0, 5).map((j) => j.name);
  return { raw, resolved: null, source: null, candidates };
}

function nkNameKey(name) {
  return String(name || "").normalize("NFKC").replace(/[　\s]+/g, "");
}

async function nkOpenResult(record) {
  nkResultRecord = record;
  showRaceDate(record.race_date);
  const existing = nkFindRace(record);
  nkResultExisting = null;
  if (existing) {
    const res = await authedFetch(`/api/races/${encodeURIComponent(existing.id)}`);
    if (res.ok) nkResultExisting = await res.json();
  }
  nkJockeyAliasMap = await loadJockeyAliasMapForPaste(); // races-entries-modal.js
  // 既知の騎手名の一覧(候補用)は、エイリアス・出走馬表の騎手で決まらない名前があるときだけ取る
  // (2026-10-08。一覧は全レースの騎乗から作るため、レースを直した直後は集計用キャッシュの作り直しが起きる)
  const unresolved = record.race_results.some((h) => {
    const j = nkJockeyInfo(h);
    return j.raw && !j.resolved && j.source !== "known";
  });
  if (unresolved && nkKnownJockeys === null) {
    try {
      const res = await authedFetch("/api/data-search/jockeys");
      nkKnownJockeys = res.ok ? (await res.json()).jockeys || [] : [];
    } catch { nkKnownJockeys = []; }
  }
  document.getElementById("nk-result-message").hidden = true;
  document.getElementById("nk-result-submit-btn").disabled = false;
  nkRenderResult();
  nkResultModal.hidden = false;
}

function nkRenderResult() {
  const r = nkResultRecord;
  const course = [r.course_type, r.distance ? `${r.distance}m` : ""].filter(Boolean).join("");
  document.getElementById("nk-result-race").innerHTML = `
    <b>${escapeHtml(`${r.race_date} ${r.track}${r.race_number}R ${r.race_name || ""}`)}</b>
    ${escapeHtml([course, r.track_condition, r.weather].filter(Boolean).join(" / "))}<br>
    ${nkResultExisting
      ? "登録済みのレースを更新します(着順・払戻は取り込んだ内容で置き換え、全着順の記録も更新します)。"
      : "未登録のレースのため、新しく登録します。"}`;

  const rows = r.race_results
    .slice()
    .sort((a, b) => (a.finish_position ?? 99) - (b.finish_position ?? 99) || a.horse_number - b.horse_number)
    .map((h) => {
      const j = nkJockeyInfo(h);
      const jockeyCell = j.resolved
        ? `${escapeHtml(j.resolved)}<br><small>(${escapeHtml(j.raw)}${j.source === "entry" ? "。出走馬表の騎手" : ""})</small>`
        : j.source === "known" || !j.raw
          ? escapeHtml(j.raw || "—")
          : `${escapeHtml(j.raw)}${ubAliasFormHtml("jockey", j.raw, j.candidates)}`;
      return `<tr>
        <td>${escapeHtml(h.finish_position ? String(h.finish_position) : NK_STATUS_LABELS[h.status] || "—")}</td>
        <td>${h.horse_number}</td>
        <td>${escapeHtml(h.horse_name || "—")}</td>
        <td>${jockeyCell}</td>
        <td>${escapeHtml(h.time_text || "—")}</td>
        <td>${h.win_popularity ?? "—"}</td>
      </tr>`;
    })
    .join("");
  const payoutText = r.race_cancelled
    // レースの取りやめ(2026-10-23。docs/design/payout-refund.md「レースの取りやめ」)
    ? "<b>このレースは取りやめ(競走取り止め)です。</b>払戻は「取りやめ」として保存し、購入済みの馬券はすべて返還(払戻=購入額)にします。着順・各馬の結果は登録しません。"
    : Object.entries(r.payouts || {})
      .filter(([, list]) => Array.isArray(list))
      .map(([type, list]) => `${NK_BET_LABELS[type] || type} ${list.map((p) => `${p.combo.join("-")}: ${p.rate.toLocaleString()}円`).join(" / ")}`)
      .join("<br>");
  const unregistered = r.race_results.filter((h) => {
    const j = nkJockeyInfo(h);
    return j.raw && !j.resolved && j.source !== "known";
  }).length;

  document.getElementById("nk-result-preview").innerHTML = `
    ${unregistered ? `<p class="picker-hint"><b>${unregistered}頭の騎手名が未登録です(略称の可能性があります)。</b>正しい騎手名でエイリアス登録してから反映すると、騎手成績が分かれません。登録しなくても反映できます(その名前のまま保存されます)。</p>` : ""}
    <div class="table-wrap">
      <table class="stats-table ub-preview-table">
        <thead><tr><th>着順</th><th>馬番</th><th>馬名</th><th>騎手</th><th>タイム</th><th>人気</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="picker-hint">${payoutText || "払戻を読み取れませんでした"}</p>`;

  const previewEl = document.getElementById("nk-result-preview");
  previewEl.querySelectorAll(".ub-alias-btn").forEach((btn) => {
    btn.addEventListener("click", () => nkRegisterJockeyAlias(btn.closest(".ub-alias-form")));
  });
  // 候補が1つに決まる略称のまとめて登録(2026-10-08。races-entries-modal.js の registerUniqueAliases)
  const bulkHtml = ubBulkAliasButtonHtml(previewEl);
  if (bulkHtml) {
    previewEl.insertAdjacentHTML("afterbegin", `<p>${bulkHtml}</p>`);
    previewEl.querySelector(".ub-bulk-alias-btn").addEventListener("click", async () => {
      if (await registerUniqueAliases(previewEl)) {
        nkJockeyAliasMap = await loadJockeyAliasMapForPaste();
        nkRenderResult();
      }
    });
  }
}

async function nkRegisterJockeyAlias(formEl) {
  const abbr = formEl.dataset.abbr;
  const canonical = formEl.querySelector(".ub-alias-input").value.trim();
  if (!canonical) { alert("正しい騎手名を入力してください"); return; }
  const res = await authedFetch("/api/admin/jockey-aliases", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ alias_display: abbr, canonical_name: canonical }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { alert(data.error || "エイリアスの登録に失敗しました"); return; }
  invalidateJockeyAliasMapForPaste(); // races-entries-modal.js
  nkJockeyAliasMap = await loadJockeyAliasMapForPaste();
  nkRenderResult();
}

// 送るレコード: 騎手名は確認画面と同じ扱い(エイリアス・出走馬表の騎手)で置き換える。
// エイリアスはサーバー側の取込でもかかるが、出走馬表の騎手での置き換えはここでしかできないため。
function nkResultPayload() {
  const r = nkResultRecord;
  const jockeyByNumber = new Map(r.race_results.map((h) => {
    const j = nkJockeyInfo(h);
    return [h.horse_number, j.resolved || h.jockey || null];
  }));
  return {
    ...r,
    entries: r.entries.map((e) => ({ ...e, jockey: jockeyByNumber.get(e.horse_number) ?? e.jockey })),
    race_results: r.race_results.map((h) => ({ ...h, jockey: jockeyByNumber.get(h.horse_number) ?? h.jockey })),
  };
}

document.getElementById("nk-result-cancel-btn")?.addEventListener("click", () => { nkResultModal.hidden = true; });
nkResultModal?.addEventListener("click", (e) => { if (e.target === nkResultModal) nkResultModal.hidden = true; });
if (nkResultModal) registerEscToClose(nkResultModal, () => { nkResultModal.hidden = true; });

document.getElementById("nk-result-submit-btn")?.addEventListener("click", async () => {
  const btn = document.getElementById("nk-result-submit-btn");
  const msg = document.getElementById("nk-result-message");
  btn.disabled = true;
  const res = await authedFetch("/api/races/results-import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ races: [nkResultPayload()], mode: "overwrite" }),
  });
  const data = await res.json().catch(() => ({}));
  msg.hidden = false;
  if (!res.ok || data.ok === false) {
    btn.disabled = false;
    msg.className = "submit-message error";
    msg.textContent = data.error || "反映に失敗しました";
    return;
  }
  const st = (data.results || [])[0]?.status;
  msg.className = "submit-message success";
  msg.textContent = st === "created" ? "新しいレースとして登録しました。" : "結果を反映しました。";
  await loadRaces();
  showRaceDate(nkResultRecord.race_date);
  nkPruneDataAudit((data.results || []).map((r) => r.id));
});

// ---------- 地方の一括取り込み(2026-11-30) ----------
// netkeiba 地方のレース一覧などでブックマークレットを押すと、ページの中の race_id が届く("nk-list")。
// 開催日・競馬場ごとに並べて、種類(馬柱5走/結果)とレースを選ばせ、netkeiba のタブ(opener)へ読むページを頼む("nk-fetch")。
// netkeiba のタブが1.5秒おきに1ページずつ読んで返す("nk-fetched" … 最後に "nk-fetch-done")。読み取りは1レースずつの取り込みと同じ関数。
// 登録は競馬場ごと: 結果 → results-import、馬柱 → entries-import + レースごとに paste-import(apply)。サーバー側の変更は無い。
// 仕様は docs/design/netkeiba-bookmarklet.md「地方の一括取り込み」。
// 2026-12-07〜 中央(race.netkeiba.com)も同じ流れで取り込む(「中央の一括取り込み」)。違いは nkNar.jra で分ける:
// race_id に日付が無い(開催日は一覧ページの URL の kaisai_date。登録は読んだページの日付)・結果の調教師は送らない・騎手の略称を直してから送る
const NAR_ORIGIN = "https://nar.netkeiba.com";
const JRA_NK_ORIGIN = "https://race.netkeiba.com";
// 中央の race_id(年4桁+競馬場コード2桁+回2桁+日目2桁+R 2桁)の競馬場コード → 名前
const JRA_TRACK_BY_CODE = {
  1: "札幌", 2: "函館", 3: "福島", 4: "新潟", 5: "東京", 6: "中山", 7: "中京", 8: "京都", 9: "阪神", 10: "小倉",
};
// race_id(年4桁+競馬場コード2桁+月日4桁+R 2桁)の競馬場コード → 名前(表示と既存レースの突き合わせ用。登録にはページの名前を使う)
const NAR_TRACK_BY_CODE = {
  30: "門別", 35: "盛岡", 36: "水沢", 42: "浦和", 43: "船橋", 44: "大井", 45: "川崎", 46: "金沢",
  47: "笠松", 48: "名古屋", 50: "園田", 51: "姫路", 54: "高知", 55: "佐賀", 65: "帯広",
};
const NAR_KIND_LABELS = { umabashira: "馬柱(5走)", result: "結果" };
const NAR_STALL_MS = 30000; // この間 netkeiba のタブから何も届かなければ案内を出す
// 2026-12-21〜 ブックマークレットが v:2 を知らせてきたら(drive)、こちらが1ページずつ頼み("nk-fetch1")、届いたら1.5秒おいて次を頼む。
// netkeiba のタブは裏に回っていてタイマーを Chrome に遅らされ、数レースごとに止まっていたため、間隔は表に出ているこちらのタブで取る
const NAR_INTERVAL_MS = 1500;

let nkNar = null; // { infos, kind, fetchKind, pending: Map<url, info>, parsed: [], total, stallTimer, origin, jra, drive, queue, nextTimer }

// 中央: 開催日は race_id に無いので、一覧ページの URL の kaisai_date(無ければ null。登録済みの判定ができないだけ)
function nkJraIdInfo(id, listDate) {
  const m = String(id).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const track = JRA_TRACK_BY_CODE[Number(m[2])];
  const race_number = Number(m[5]);
  if (!track || race_number < 1 || race_number > 12) return null;
  const kai = Number(m[3]);
  const day = Number(m[4]);
  return {
    id,
    race_date: listDate,
    code: m[2],
    track,
    race_number,
    group: `${m[1]}${m[2]}${m[3]}${m[4]}`,
    label: `${listDate || m[1] + "年"} ${track} ${kai}回${day}日目`,
  };
}

function nkNarIdInfo(id) {
  const m = String(id).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const month = Number(m[3]);
  const day = Number(m[4]);
  const race_number = Number(m[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || race_number < 1) return null;
  return {
    id,
    race_date: `${m[1]}-${m[3]}-${m[4]}`,
    code: m[2],
    track: NAR_TRACK_BY_CODE[Number(m[2])] || `コード${m[2]}`,
    race_number,
    group: `${m[1]}-${m[3]}-${m[4]}|${m[2]}`,
    label: `${m[1]}-${m[3]}-${m[4]} ${NAR_TRACK_BY_CODE[Number(m[2])] || `コード${m[2]}`}`,
  };
}

// groupDates: 中央の「年・競馬場・回・日目」(race_id の先頭10桁) → 開催日(結果ページからまとめて来たとき。無ければ null)
function nkHandleNarList(data, groupDates = null) {
  let url = null;
  try { url = new URL(data.url); } catch { /* 下で案内 */ }
  const jra = url?.origin === JRA_NK_ORIGIN;
  const dm = (url?.searchParams.get("kaisai_date") || "").match(/^(\d{4})(\d{2})(\d{2})$/);
  const listDate = dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : null;
  const infos = (Array.isArray(data.race_ids) ? data.race_ids : []).map((id) => jra ? nkJraIdInfo(id, listDate || groupDates?.get(String(id).slice(0, 10)) || null) : nkNarIdInfo(id)).filter(Boolean)
    .sort((a, b) => a.group.localeCompare(b.group) || a.race_number - b.race_number);
  if (!infos.length) {
    alert("ページからレースを読み取れませんでした。netkeibaのレース一覧のページで押してください。");
    return;
  }
  if (!window.opener) {
    alert("netkeibaのタブとのやり取りが切れているため、まとめての取り込みはできません。netkeibaのタブでもう一度ブックマークを押してください。");
    return;
  }
  nkFinishReceive(`netkeiba${jra ? "中央" : "地方"}の${groupDates ? "結果ページ" : "レース一覧"}からレースを受け取りました(${infos.length}レース)`);
  window.addEventListener("message", nkOnNarFetchMessage);
  nkNar = { infos, kind: "result", fetchKind: "result", pending: new Map(), parsed: [], total: 0, stallTimer: null,
    origin: jra ? JRA_NK_ORIGIN : NAR_ORIGIN, jra, drive: Number(data.v) >= 2, queue: [], nextTimer: null };
  if (infos[0].race_date) showRaceDate(infos[0].race_date);
  nkRenderNarSelect();
}

function nkNarFindRace(info) {
  if (!info.race_date) return null;
  return nkFindRace({ race_date: info.race_date, track: info.track, race_number: info.race_number });
}

// 「結果」の欄に出す不足の短い名前(データ点検と同じ項目。functions/api/_lib/data-audit.js の AUDIT_CHECKS。2026-12-16)
const NK_AUDIT_SHORT = {
  no_full_result: "全着順", no_payout: "払戻", no_finish: "着順", missing_jockey: "騎手", missing_time: "タイム",
  missing_corner: "通過順", missing_last3f: "上がり", missing_popularity: "人気", missing_body: "馬体重",
  missing_course: "芝ダ・距離", missing_condition: "馬場", missing_weather: "天候", missing_odds: "単勝オッズ",
};

// 登録済みのレースの不足を、データ点検と同じ規則でその場で調べる(POST /api/admin/data-audit/races)。
// 結果は nkNar.audits(Map: race id → 点検コードの配列)に控え、種類を選び直して描き直しても使い回す
async function nkLoadNarAudits() {
  if (!nkNar || nkNar.audits || nkNar.auditLoading) return;
  const ids = [...new Set(nkNar.infos.map((info) => nkNarFindRace(info)?.id).filter((id) => id != null).map(Number))];
  if (!ids.length) { nkNar.audits = new Map(); return; }
  nkNar.auditLoading = true;
  const target = nkNar;
  try {
    const audits = new Map();
    for (let i = 0; i < ids.length; i += 120) { // API は1回 120 件まで
      const res = await authedFetch("/api/admin/data-audit/races", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ race_ids: ids.slice(i, i + 120) }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      for (const [id, codes] of Object.entries(d.audits || {})) audits.set(Number(id), Array.isArray(codes) ? codes : []);
    }
    target.audits = audits;
  } catch (e) {
    console.warn("不足の確認に失敗:", e);
    target.audits = null;
    target.auditFailed = true;
  } finally {
    target.auditLoading = false;
  }
  // まだ同じ選ぶ画面を開いているときだけ描き直す(チェックは描き直しで初期値に戻る)
  if (nkNar === target && nkBatch?.kind === "nar-select") nkRenderNarSelect();
}

// 「結果」の欄の表示と、結果を選んだときのチェックの初期値(OK 以外は最初からチェック)
function nkNarResultCell(race) {
  if (!race) return { html: "—", ok: false };
  // レースの取りやめ(一覧の印 has_payout_rates = 2)は取り直すものが無い(チェックを外す)
  if (Number(race.has_payout_rates) === 2) return { html: "取りやめ", ok: true };
  const codes = nkNar.audits?.get(Number(race.id));
  if (!codes) {
    // 確認中・確認に失敗: 今までどおり着順の有無だけで出す
    const hasResult = !!race.has_finish_order;
    const note = nkNar.auditLoading ? "(確認中…)" : nkNar.auditFailed ? "(不足の確認に失敗)" : "";
    return { html: `${hasResult ? "結果あり" : "結果なし"}<span class="nk-audit-note">${note}</span>`, ok: hasResult };
  }
  if (!codes.length) return { html: '<span class="nk-audit-ok">結果OK</span>', ok: true };
  if (codes.includes("no_result")) return { html: "結果なし", ok: false };
  const names = codes.map((c) => NK_AUDIT_SHORT[c]).filter(Boolean);
  return { html: `<span class="nk-audit-ng">再取込</span>(${escapeHtml(names.join("・"))})`, ok: false };
}

// 選ぶ画面。結果を選んだときは、結果に不足の無いレース(結果OK)は最初からチェックを外す
function nkRenderNarSelect() {
  nkLoadNarAudits();
  nkBatch = { kind: "nar-select" };
  const kind = nkNar.kind;
  const groups = new Map();
  for (const info of nkNar.infos) {
    const key = info.group;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(info);
  }
  document.getElementById("nk-batch-title").textContent = `netkeiba${nkNar.jra ? "中央" : "地方"}のレースをまとめて取り込む`;
  nkNarSetSummary("種類とレースを選んで「取得する」を押すと、netkeibaのタブが選んだレースのページを1.5秒おきに読みます(読み終わるまでnetkeibaのタブは閉じないでください)。読み終わったら確認画面を出します。");
  const kindRadios = Object.entries(NAR_KIND_LABELS).map(([k, label]) =>
    `<label class="ub-choice"><input type="radio" name="nk-nar-kind" value="${k}" ${k === kind ? "checked" : ""}> ${label}</label>`).join(" ");
  const groupHtml = [...groups.entries()].map(([key, list]) => {
    const rows = list.map((info) => {
      const race = nkNarFindRace(info);
      const cell = nkNarResultCell(race);
      const checked = kind === "result" ? !cell.ok : true;
      return `<tr>
        <td><input type="checkbox" class="nk-nar-race" data-id="${escapeAttr(info.id)}" data-group="${escapeAttr(key)}" ${checked ? "checked" : ""}></td>
        <td>${info.race_number}R</td>
        <td>${escapeHtml(race?.race_name || "")}</td>
        <td>${race ? "登録済み" : info.race_date ? "新規" : "—"}</td>
        <td>${cell.html}</td>
      </tr>`;
    }).join("");
    return `<h3><label><input type="checkbox" class="nk-nar-group" data-group="${escapeAttr(key)}"> ${escapeHtml(list[0].label)}(${list.length}レース)</label></h3>
      <div class="table-wrap"><table class="stats-table ub-preview-table">
        <thead><tr><th></th><th>R</th><th>レース名</th><th>状態</th><th>結果</th></tr></thead><tbody>${rows}</tbody>
      </table></div>`;
  }).join("");
  const preview = document.getElementById("nk-batch-preview");
  preview.innerHTML = `<p>${kindRadios}</p>${groupHtml}`;
  const racesOf = (group) => [...preview.querySelectorAll(".nk-nar-race")].filter((b) => b.dataset.group === group);
  const syncGroups = () => {
    preview.querySelectorAll(".nk-nar-group").forEach((g) => {
      const boxes = racesOf(g.dataset.group);
      g.checked = boxes.length > 0 && boxes.every((b) => b.checked);
      g.indeterminate = !g.checked && boxes.some((b) => b.checked);
    });
  };
  preview.querySelectorAll('input[name="nk-nar-kind"]').forEach((r) => r.addEventListener("change", () => {
    nkNar.kind = r.value;
    nkRenderNarSelect();
  }));
  preview.querySelectorAll(".nk-nar-group").forEach((g) => g.addEventListener("change", () => {
    racesOf(g.dataset.group).forEach((b) => { b.checked = g.checked; });
    syncGroups();
  }));
  preview.querySelectorAll(".nk-nar-race").forEach((b) => b.addEventListener("change", syncGroups));
  syncGroups();
  document.getElementById("nk-batch-message").hidden = true;
  const btn = document.getElementById("nk-batch-submit-btn");
  btn.textContent = "取得する";
  btn.disabled = false;
  nkBatchModal.hidden = false;
}

function nkNarSetSummary(text) {
  document.getElementById("nk-batch-summary").textContent = text;
}

function nkNarStartFetch() {
  const ids = [...document.querySelectorAll(".nk-nar-race:checked")].map((b) => b.dataset.id);
  if (!ids.length) { alert("レースを選んでください。"); return; }
  if (!window.opener || window.opener.closed) {
    alert("netkeibaのタブが閉じられています。netkeibaのタブでもう一度ブックマークを押してください。");
    return;
  }
  const page = nkNar.kind === "result" ? "result" : "shutuba_past";
  const byId = new Map(nkNar.infos.map((i) => [i.id, i]));
  nkNar.pending = new Map();
  for (const id of ids) {
    const url = new URL(`/race/${page}.html?race_id=${id}`, nkNar.origin).href;
    nkNar.pending.set(url, byId.get(id));
  }
  nkNar.parsed = [];
  nkNar.total = ids.length;
  nkNar.fetchKind = nkNar.kind;
  nkBatch = { kind: "nar-fetching" };
  document.getElementById("nk-batch-submit-btn").disabled = true;
  document.getElementById("nk-batch-preview").innerHTML = "";
  nkNarSetSummary(`${NAR_KIND_LABELS[nkNar.fetchKind]}を読み込んでいます… 0/${ids.length}(1.5秒おき。netkeibaのタブは閉じないでください)`);
  nkNarArmStall();
  if (nkNar.drive) {
    nkNar.queue = [...nkNar.pending.keys()];
    nkNarRequestNext();
    return;
  }
  try {
    window.opener.postMessage({ type: "nk-fetch", urls: [...nkNar.pending.keys()] }, nkNar.origin);
  } catch {
    alert("netkeibaのタブへ頼めませんでした。netkeibaのタブでもう一度ブックマークを押してください。");
  }
}

// 次の1ページを netkeiba のタブへ頼む(drive のとき)。残りが無ければ確認画面へ
function nkNarRequestNext() {
  if (!nkNar || nkBatch?.kind !== "nar-fetching") return;
  const url = nkNar.queue.shift();
  if (!url) { nkNarFinishFetch(); return; }
  try {
    window.opener.postMessage({ type: "nk-fetch1", url }, nkNar.origin);
  } catch {
    alert("netkeibaのタブへ頼めませんでした。netkeibaのタブでもう一度ブックマークを押してください。");
  }
}

// 読み終わった(届かなかったレースは「届きませんでした」にする)
function nkNarFinishFetch() {
  clearTimeout(nkNar.stallTimer);
  clearTimeout(nkNar.nextTimer);
  for (const info of nkNar.pending.values()) nkNar.parsed.push({ info, error: "netkeibaのタブから届きませんでした" });
  nkNar.pending = new Map();
  nkNar.queue = [];
  // 騎手名を確かめられなくても確認画面は出す(略称のまま。未登録の数は出ない)
  if (nkNar.jra) nkJraPrepare().catch(() => {}).then(nkRenderNarConfirm);
  else nkRenderNarConfirm();
}

function nkNarArmStall() {
  if (!nkNar) return;
  clearTimeout(nkNar.stallTimer);
  nkNar.stallTimer = setTimeout(() => {
    const msg = document.getElementById("nk-batch-message");
    msg.hidden = false;
    msg.className = "submit-message error";
    msg.textContent = nkNar.drive
      ? "netkeibaのタブから応答がありません。netkeibaのタブを閉じていないか確かめ、一度netkeibaのタブを表に出してからこちらへ戻ってください。"
      : "netkeibaのタブから応答がありません。netkeibaのタブを閉じていないか確かめてください。数レースごとに止まる場合は、管理画面からブックマークを登録し直してください(2026-12-21以降のもの。netkeibaのタブが裏で待たされて止まるのを直しました)。";
  }, NAR_STALL_MS);
}

function nkNarCancel() {
  if (!nkNar) return;
  clearTimeout(nkNar.stallTimer);
  clearTimeout(nkNar.nextTimer);
  nkNar.queue = [];
  if (nkBatch?.kind === "nar-fetching" && !nkNar.drive) {
    try { window.opener?.postMessage({ type: "nk-fetch-cancel" }, nkNar.origin); } catch { /* 無視 */ }
  }
  nkNar.pending = new Map();
  nkBatch = null;
}

function nkOnNarFetchMessage(e) {
  if (!nkNar || e.origin !== nkNar.origin || e.source !== window.opener) return;
  const data = e.data;
  if (nkBatch?.kind !== "nar-fetching" || !data) return;
  if (data.type === "nk-fetched") {
    const info = nkNar.pending.get(data.url);
    if (!info) return;
    nkNar.pending.delete(data.url);
    nkNar.parsed.push(nkNarParse(info, data));
    nkNarSetSummary(`${NAR_KIND_LABELS[nkNar.fetchKind]}を読み込んでいます… ${nkNar.parsed.length}/${nkNar.total}(1.5秒おき。netkeibaのタブは閉じないでください)`);
    document.getElementById("nk-batch-message").hidden = true;
    nkNarArmStall();
    if (nkNar.drive) {
      clearTimeout(nkNar.nextTimer);
      if (nkNar.queue.length) nkNar.nextTimer = setTimeout(nkNarRequestNext, NAR_INTERVAL_MS);
      else nkNarFinishFetch();
    }
  } else if (data.type === "nk-fetch-done" && !nkNar.drive) {
    nkNarFinishFetch();
  }
}

// 1ページ分を読み取る。{ info, meta, horses } / { info, meta, record } / { info, error }
function nkNarParse(info, data) {
  if (data.error) return { info, error: `読み込めませんでした(${data.error})` };
  if (typeof data.html !== "string") return { info, error: "ページの中身がありません" };
  const doc = new DOMParser().parseFromString(data.html, "text/html"); // スクリプトは実行されない
  const meta = nkParseRaceMeta(doc);
  if (!meta) return { info, error: "レースの開催日・R を読み取れませんでした" };
  // 中央は race_id に日付が無いので、R と競馬場だけ確かめる(登録はページの日付)
  if (meta.race_number !== info.race_number || (nkNar.jra ? meta.track !== info.track : meta.race_date !== info.race_date)) {
    return { info, error: `別のレースのページでした(${meta.race_date} ${meta.track}${meta.race_number}R)` };
  }
  if (nkNar.fetchKind === "umabashira") {
    const horses = nkParseShutubaPast(doc);
    if (!horses.length) return { info, meta, error: "馬柱を読み取れませんでした(枠順確定前、またはページの作りが違う)" };
    return { info, meta, horses };
  }
  const record = nkParseResult(doc);
  if (!record) return { info, meta, error: "結果がまだありません(確定前)" };
  return { info, meta, record };
}

// 中央: 騎手の略称を直す(送る前。docs/design/netkeiba-bookmarklet.md「中央の一括取り込み」)。
// ①エイリアス ②登録済みの出走馬表の同じ馬の騎手がこの略称を含む ③既知の騎手名と同じ ④既知の騎手名でこの略称を含むのが1人だけ
// ⑤どれでもない → 略称のまま(unresolved)。既知の騎手名が要るのにまだ読んでいなければ null
function nkJraResolveJockey(raw, existingJockey) {
  const key = nkJockeyKey(raw);
  if (!key) return { name: null, unresolved: false };
  const alias = nkJockeyAliasMap.get(key);
  if (alias) return { name: alias, unresolved: false };
  const ej = existingJockey ? nkJockeyKey(existingJockey) : "";
  if (ej && ej.includes(key)) return { name: ej === key ? raw : existingJockey, unresolved: false };
  if (nkKnownJockeys === null) return null;
  if (nkKnownJockeys.some((j) => nkJockeyKey(j.name) === key)) return { name: raw, unresolved: false };
  const candidates = nkKnownJockeys.filter((j) => nkJockeyKey(j.name).includes(key));
  if (candidates.length === 1) return { name: candidates[0].name, unresolved: false };
  return { name: raw, unresolved: true };
}

// 中央: 読み終わった後、確認画面の前に、登録済みのレースの出走馬表を読み(1場で最大12回。主キーで1行)、騎手の略称を直す。
// 結果は調教師を送らない(略称のため)。馬柱は、出走馬表にすでに騎手が入っている馬の騎手は送らない(jraJockey = null)
async function nkJraPrepare() {
  const ok = nkNar.parsed.filter((x) => !x.error);
  const isResult = nkNar.fetchKind === "result";
  nkNarSetSummary("騎手名を確かめています…");
  nkJockeyAliasMap = await loadJockeyAliasMapForPaste(); // races-entries-modal.js
  for (const x of ok) {
    const race = nkFindRace(x.meta);
    x.existing = null;
    if (!race) continue;
    try {
      const res = await authedFetch(`/api/races/${encodeURIComponent(race.id)}`);
      if (res.ok) x.existing = await res.json();
    } catch { /* 読めなければ②を使わない */ }
  }
  const rowsOf = (x) => (isResult ? x.record.race_results : x.horses);
  const rawOf = (h) => (isResult ? h.jockey : h.jockey_abbr) || "";
  const existingJockeyOf = (x, h) =>
    (x.existing?.entries || []).find((e) => nkNameKey(e.horse_name) === nkNameKey(h.horse_name))?.jockey || null;
  const needKnown = ok.some((x) => rowsOf(x).some((h) => nkJraResolveJockey(rawOf(h), existingJockeyOf(x, h)) === null));
  if (needKnown && nkKnownJockeys === null) {
    try {
      const res = await authedFetch("/api/data-search/jockeys");
      nkKnownJockeys = res.ok ? (await res.json()).jockeys || [] : [];
    } catch { nkKnownJockeys = []; }
  }
  for (const x of ok) {
    x.unresolvedJockeys = 0;
    if (isResult) {
      const byNumber = new Map();
      for (const h of x.record.race_results) {
        const j = nkJraResolveJockey(rawOf(h), existingJockeyOf(x, h)) || { name: h.jockey || null, unresolved: true };
        if (j.unresolved) x.unresolvedJockeys++;
        byNumber.set(h.horse_number, j.name);
      }
      x.record = {
        ...x.record,
        entries: (x.record.entries || []).map((e) => ({ ...e, jockey: byNumber.get(e.horse_number) ?? e.jockey })),
        race_results: x.record.race_results.map((h) => ({ ...h, jockey: byNumber.get(h.horse_number) ?? h.jockey, trainer: null })),
      };
    } else {
      for (const h of x.horses) {
        if (existingJockeyOf(x, h)) { h.jraJockey = null; continue; }
        const j = nkJraResolveJockey(rawOf(h), null) || { name: h.jockey_abbr || null, unresolved: true };
        if (j.unresolved) x.unresolvedJockeys++;
        h.jraJockey = j.name;
      }
    }
  }
}

function nkNarSorted() {
  return nkNar.parsed.slice().sort((a, b) => a.info.group.localeCompare(b.info.group) || a.info.race_number - b.info.race_number);
}

function nkRenderNarConfirm() {
  nkBatch = { kind: "nar-confirm" };
  const isResult = nkNar.fetchKind === "result";
  const items = nkNarSorted();
  const ok = items.filter((x) => !x.error);
  const existingCount = ok.filter((x) => nkFindRace(x.meta)).length;
  const unresolved = ok.reduce((n, x) => n + (x.unresolvedJockeys || 0), 0);
  document.getElementById("nk-batch-title").textContent = `netkeiba${nkNar.jra ? "中央" : "地方"}の${NAR_KIND_LABELS[nkNar.fetchKind]}を取り込む`;
  nkNarSetSummary(
    `${ok.length}レースを読み取りました(登録済み ${existingCount}・新規 ${ok.length - existingCount})` +
    `${items.length - ok.length ? `。読み取れなかった ${items.length - ok.length}レースは送りません(1レースずつ取り込んでください)` : ""}。` +
    (isResult
      ? "着順・払戻は取り込んだ内容で置き換え、全着順の記録も登録します(1レースずつの取り込みと同じ)。"
      : nkNar.jra
        ? "出走馬表は出走馬一覧の取り込みと同じ扱いで登録・更新し(すでに騎手が入っている馬の騎手は上書きしません)、血統・調教師等は馬情報へ反映します(保存済みの血統と食い違う馬は保存済みのまま)。"
        : "出走馬表は出走馬一覧の取り込みと同じ扱いで登録・更新し(騎手は取り込んだ値で上書き)、血統・調教師等は馬情報へ反映します(保存済みの血統と食い違う馬は保存済みのまま)。") +
    (unresolved ? `騎手名が未登録の略称 ${unresolved}頭は略称のまま登録します(直したいレースは1レースずつ取り込んでエイリアス登録してください)。` : ""));
  const rows = items.map((x) => {
    const m = x.meta || {};
    const course = [m.course_type, m.distance ? `${m.distance}m` : ""].filter(Boolean).join("");
    let detail;
    if (x.error) detail = x.error;
    else if (isResult) detail = `${x.record.race_results.length}頭 / 1〜3着 ${(x.record.finish_order || []).join("-") || "—"} / 払戻 ${Object.keys(x.record.payouts || {}).length}種`;
    else detail = `${x.horses.length}頭`;
    if (!x.error && x.unresolvedJockeys) detail += ` / 未登録の略称 ${x.unresolvedJockeys}頭`;
    const state = x.error ? "送らない" : nkFindRace(x.meta) ? "更新" : "新規";
    const rowClass = x.error ? ' class="ub-status-conflict"' : "";
    return `<tr${rowClass}><td>${escapeHtml(`${(m.race_date || x.info.race_date || "").slice(5)} ${m.track || x.info.track}`)}</td><td>${x.info.race_number}R</td><td>${escapeHtml(m.race_name || "")}</td><td>${escapeHtml(course)}</td><td>${escapeHtml(detail)}</td><td>${state}</td></tr>`;
  }).join("");
  document.getElementById("nk-batch-preview").innerHTML = `
    <div class="table-wrap"><table class="stats-table ub-preview-table">
      <thead><tr><th>開催</th><th>R</th><th>レース名</th><th>コース</th><th>内容</th><th>状態</th></tr></thead><tbody>${rows}</tbody>
    </table></div>`;
  document.getElementById("nk-batch-message").hidden = true;
  const btn = document.getElementById("nk-batch-submit-btn");
  btn.textContent = "登録する";
  btn.disabled = ok.length === 0;
  nkBatchModal.hidden = false;
}

// 競馬場ごとにまとめる(1回に送るのは1開催日・1競馬場。JRA の一括と同じ規模)
function nkNarGroups(items) {
  const groups = new Map();
  for (const x of items) {
    const key = `${x.meta.race_date}|${x.meta.track}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(x);
  }
  return [...groups.values()];
}

function nkNarEntriesRecord(x) {
  const m = x.meta;
  return {
    race_date: m.race_date,
    track: m.track,
    race_number: m.race_number,
    race_name: m.race_name,
    course_type: m.course_type,
    distance: m.distance,
    course_direction: m.course_direction,
    weight_type: m.weight_type,
    class_flags: m.class_flags,
    prize_1st: m.prize_1st ?? null, // 1着の本賞金(万円。2026-12-15)
    post_time: m.post_time,
    entries: x.horses.map((h) => ({
      waku_number: h.waku_number,
      horse_number: h.horse_number,
      horse_name: h.horse_name,
      // 地方はおおむねフルネーム(エイリアスはサーバー側でかかる)。中央は nkJraPrepare で直した名前(すでに騎手が入っている馬は null = 上書きしない)
      jockey: nkNar.jra ? h.jraJockey ?? null : h.jockey_abbr || null,
      sex_age: h.sex_age,
      weight_carried: h.weight_carried,
    })),
  };
}

// 結果を取り込んだレースをその場で点検し、管理画面のデータ点検の一覧から直ったものを外す(2026-12-18。POST /api/admin/data-audit/races。
// 結果は使わない・失敗しても何もしない)。保存済みの1行を書き換えるので、120件ずつ順に送る(並べて送ると互いに上書きする)
async function nkPruneDataAudit(ids) {
  const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  for (let i = 0; i < list.length; i += 120) {
    try {
      await authedFetch("/api/admin/data-audit/races", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ race_ids: list.slice(i, i + 120) }),
      });
    } catch { /* 次の点検で直る */ }
  }
}

async function nkNarPost(url, body) {
  try {
    const res = await authedFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) return { error: data.error || `HTTP ${res.status}` };
    return { data };
  } catch (err) {
    return { error: String(err?.message || err) };
  }
}

async function nkNarRegister() {
  const isResult = nkNar.fetchKind === "result";
  const ok = nkNarSorted().filter((x) => !x.error);
  if (!ok.length) return;
  nkBatch = { kind: "nar-done" };
  const btn = document.getElementById("nk-batch-submit-btn");
  const msg = document.getElementById("nk-batch-message");
  btn.disabled = true;
  msg.hidden = false;
  msg.className = "submit-message";
  msg.textContent = "登録しています…";

  const counts = { created: 0, updated: 0, unchanged: 0 };
  const failed = [];
  const importedIds = new Set(); // 結果を登録したレース(データ点検の一覧から直ったものを外す。2026-12-18)
  for (const group of nkNarGroups(ok)) {
    const label = `${group[0].meta.race_date} ${group[0].meta.track}`;
    const { data, error } = isResult
      ? await nkNarPost("/api/races/results-import", { races: group.map((x) => x.record), mode: "overwrite" })
      : await nkNarPost("/api/races/entries-import", { races: group.map(nkNarEntriesRecord) });
    if (error) { failed.push(`${label}: ${error}`); continue; }
    for (const r of data.results || []) {
      if (isResult && r.id != null && r.status in counts) importedIds.add(Number(r.id));
      if (r.status in counts) counts[r.status]++;
      else if (r.status !== "skipped") failed.push(r.key || label);
    }
  }

  // 馬柱: 馬情報(血統・調教師・毛色・所属)をレースごとに反映(1回あたり最大18頭。paste-import の上限)
  const horseCounts = { new: 0, fill: 0, conflict: 0 };
  if (!isResult) {
    let done = 0;
    for (const x of ok) {
      msg.textContent = `出走馬表を登録しました。馬情報を反映しています… ${done}/${ok.length}`;
      const horses = x.horses.map((p) => ({
        horse_name: p.horse_name, sire: p.sire, dam: p.dam, dam_sire: p.dam_sire,
        trainer_abbr: p.trainer_abbr, affiliation: p.affiliation, coat_color: p.coat_color,
      }));
      const { data, error } = await nkNarPost("/api/admin/horses/paste-import", { action: "apply", horses });
      done++;
      if (error) { failed.push(`${x.meta.track}${x.meta.race_number}R の馬情報: ${error}`); continue; }
      for (const h of data.horses || []) if (h.status in horseCounts) horseCounts[h.status]++;
    }
  }

  msg.className = failed.length ? "submit-message error" : "submit-message success";
  msg.textContent =
    `新規 ${counts.created}件・更新 ${counts.updated}件${counts.unchanged ? `・変更なし ${counts.unchanged}件` : ""}で登録しました。` +
    (isResult ? "" : `馬情報は 新規 ${horseCounts.new}頭・空欄を埋めた ${horseCounts.fill}頭${horseCounts.conflict ? `・血統が食い違うため保存済みのまま ${horseCounts.conflict}頭` : ""}。`) +
    (failed.length ? `失敗 ${failed.length}件(${failed.join(" / ")})` : "");
  await loadRaces();
  showRaceDate(ok[0].meta.race_date);
  nkPruneDataAudit([...importedIds]);
}
