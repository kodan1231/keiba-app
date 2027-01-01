// 管理画面(admin.html)のゲスト閲覧・おすすめの買い目の一覧・予想人気の検証・データ点検(2026-12-23 リファクタリングで admin.js から分けた。中身は以前のまま)。
// 従来のスクリプト(<script src>)なので、関数・変数は admin.js 等と同じ一番外側で共有する。admin.js より先に読み込む

// ---------- ゲスト閲覧(2026-10-14。docs/design/guest.md。API: /api/admin/guest) ----------
function guestMsg(text, ok) {
  const el = document.getElementById("guest-message");
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.className = `submit-message ${ok ? "success" : "error"}`;
}

async function guestRequest(method, body, okText) {
  const res = await authedFetch("/api/admin/guest", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { guestMsg(data.error || "失敗しました", false); return false; }
  guestMsg(okText, true);
  await loadGuestAdmin();
  return true;
}

async function loadGuestAdmin() {
  const box = document.getElementById("guest-settings");
  const table = document.getElementById("guest-devices-table");
  const ipTable = document.getElementById("guest-ips-table");
  if (!box || !table || !ipTable) return;
  // 2026-10-16: 既定では名前(ニックネーム)のある端末だけ。「名前なしも表示」で ?all=1
  const allCheck = document.getElementById("guest-devices-all");
  if (allCheck && !allCheck.dataset.bound) {
    allCheck.dataset.bound = "1";
    allCheck.addEventListener("change", () => loadGuestAdmin());
  }
  const res = await authedFetch(`/api/admin/guest${allCheck?.checked ? "?all=1" : ""}`);
  if (!res.ok) { box.innerHTML = `<p class="ticket-sub">読み込みに失敗しました</p>`; return; }
  const data = await res.json();
  const s = data.settings || {};
  // 2026-10-14: 合言葉を廃止し、データ検索用アプリ(keiba-search)の今週のレースのURLを出す(docs/design/app-split.md)
  const url = `${APP_URLS.search}/guest`;
  box.innerHTML = `
    <p><label><input type="checkbox" id="guest-enabled" ${s.enabled ? "checked" : ""} /> ゲスト閲覧を公開する</label></p>
    ${s.enabled && url ? `
      <p class="guest-url" id="guest-url">${escapeHtml(url)}</p>
      <div class="row-actions">
        <button type="button" class="ghost-btn" id="guest-copy-btn">URLをコピー</button>
      </div>` : `<p class="ticket-sub">公開すると、データ検索用アプリ(今週のレース・データ検索)を誰でも見られるようになります。止めている間は「公開を停止しています」と出ます。</p>`}
    <p class="ticket-sub">今見られるレース: ${escapeHtml(formatDateMdW(data.window.from))} 〜 ${escapeHtml(formatDateMdW(data.window.to))} の中央のレース</p>`;
  document.getElementById("guest-enabled").addEventListener("change", (e) => {
    guestRequest("PUT", { enabled: e.target.checked }, e.target.checked ? "公開しました" : "公開を止めました");
  });
  document.getElementById("guest-copy-btn")?.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(url); guestMsg("コピーしました", true); } catch { guestMsg("コピーできませんでした。URLを選択してコピーしてください", false); }
  });
  // 「URLを作り直す」は合言葉の廃止(2026-10-14)で外した(端末の止め方はブロック)

  const devices = data.devices || [];
  const unnamedEl = document.getElementById("guest-unnamed-count");
  if (unnamedEl) unnamedEl.textContent = `(名前なし ${Number(data.unnamed_count || 0)}台)`;
  table.innerHTML = devices.length ? `
    <thead><tr><th>名前</th><th>最終アクセス</th><th>回数</th><th>IP</th><th>ブラウザ</th><th>初回</th><th>メモ</th><th></th></tr></thead>
    <tbody>${devices.map((d) => `
      <tr data-device="${escapeAttr(d.device_id)}" data-ip="${escapeAttr(d.ip || "")}" class="${d.blocked ? "guest-device-blocked" : ""}">
        <td>${d.nickname ? escapeHtml(d.nickname) : `<span class="ticket-sub">(名前なし)</span>`}</td>
        <td>${escapeHtml(formatDateTime(d.last_seen))}</td>
        <td>${Number(d.hits || 0)}</td>
        <td>${escapeHtml(d.ip || "")}</td>
        <td title="${escapeAttr(d.user_agent || "")}"><small>${escapeHtml(guestUaLabel(d.user_agent))}</small></td>
        <td><small>${escapeHtml(formatDateTime(d.first_seen))}</small></td>
        <td><input type="text" class="guest-note-input" value="${escapeAttr(d.note || "")}" placeholder="誰の端末か等" style="width:9em" /></td>
        <td><div class="row-actions">
          <button type="button" class="ghost-btn guest-block-btn">${d.blocked ? "解除" : "ブロック"}</button>
          ${d.ip ? `<button type="button" class="ghost-btn guest-block-ip-btn">IPをブロック</button>` : ""}
        </div></td>
      </tr>`).join("")}
    </tbody>` : `<tr><td>${allCheck?.checked ? "まだアクセスはありません" : "名前を登録した端末はまだありません"}</td></tr>`;
  const rowOf = (el) => el.closest("tr");
  table.querySelectorAll(".guest-block-btn").forEach((btn) => btn.addEventListener("click", () => {
    const tr = rowOf(btn);
    const block = !tr.classList.contains("guest-device-blocked");
    guestRequest("POST", { action: block ? "block_device" : "unblock_device", device_id: tr.dataset.device }, block ? "ブロックしました(反映まで最大1分)" : "解除しました(反映まで最大1分)");
  }));
  table.querySelectorAll(".guest-block-ip-btn").forEach((btn) => btn.addEventListener("click", () => {
    const tr = rowOf(btn);
    if (!confirm(`IP ${tr.dataset.ip} をブロックしますか?(同じIPの他の端末も使えなくなります)`)) return;
    guestRequest("POST", { action: "block_ip", ip: tr.dataset.ip }, "IPをブロックしました(反映まで最大1分)");
  }));
  table.querySelectorAll(".guest-note-input").forEach((input) => input.addEventListener("change", () => {
    guestRequest("POST", { action: "note_device", device_id: rowOf(input).dataset.device, note: input.value }, "メモを保存しました");
  }));

  const ips = data.ip_blocks || [];
  ipTable.innerHTML = ips.length ? `
    <thead><tr><th>IP</th><th>ブロックした日時</th><th></th></tr></thead>
    <tbody>${ips.map((x) => `
      <tr data-ip="${escapeAttr(x.ip)}"><td>${escapeHtml(x.ip)}</td><td><small>${escapeHtml(formatDateTime(x.created_at))}</small></td>
        <td><button type="button" class="ghost-btn guest-unblock-ip-btn">解除</button></td></tr>`).join("")}
    </tbody>` : `<tr><td>ブロックしたIPはありません</td></tr>`;
  ipTable.querySelectorAll(".guest-unblock-ip-btn").forEach((btn) => btn.addEventListener("click", () => {
    guestRequest("POST", { action: "unblock_ip", ip: rowOf(btn).dataset.ip }, "IPのブロックを解除しました(反映まで最大1分)");
  }));
}

// ブラウザの表示を短くする(端末の見分け用)
function guestUaLabel(ua) {
  const s = String(ua || "");
  const os = /iPhone|iPad/.test(s) ? "iOS" : /Android/.test(s) ? "Android" : /Windows/.test(s) ? "Windows" : /Mac OS/.test(s) ? "Mac" : "";
  const br = /Edg\//.test(s) ? "Edge" : /CriOS|Chrome\//.test(s) ? "Chrome" : /Firefox|FxiOS/.test(s) ? "Firefox" : /Safari\//.test(s) ? "Safari" : "";
  return [os, br].filter(Boolean).join(" ") || s.slice(0, 30);
}

function setupGuestIpForm() {
  document.getElementById("guest-ip-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("guest-ip-input");
    const ip = input.value.trim();
    if (!ip) return;
    guestRequest("POST", { action: "block_ip", ip }, "IPをブロックしました(反映まで最大1分)").then((ok) => { if (ok) input.value = ""; });
  });
}

// ---------- おすすめの買い目の一覧(2026-12-23。docs/design/screens.md「おすすめの買い目」) ----------
// 夜間の計算(今すぐ計算でも)が作った表(GET /api/admin/bet-advice。1行)を、中央・地方ごとに 硬・無印・荒 × 自信度 高・中・低 の表で出す。
// 各組の9種類の買い目の回収率・的中率・点数は開いて見る
async function loadBetAdviceList() {
  const el = document.getElementById("bet-advice-list");
  if (!el) return;
  let table = null, actualUsers = [];
  try {
    const res = await authedFetch("/api/admin/bet-advice");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    table = data.table;
    actualUsers = Array.isArray(data.actual_users) ? data.actual_users : [];
  } catch {
    el.innerHTML = `<p class="error-text">読み込めませんでした</p>`;
    return;
  }
  if (!table) {
    el.innerHTML = `<p class="ticket-sub">まだありません(夜間の計算・今すぐ計算で作られます)。それまでは中央「単勝 ◎+3連単 ◎1着→仮想上位4頭」・地方「単勝 ◎+馬単 ◎→指数上位3頭」を、過去の成績なしで出します。</p>`;
    return;
  }
  const mod = await import("./bet-advice.js");
  const TEXT = mod.ADVICE_BET_TEXT;
  const sigLabel = (s) => (s ? s : "無印");
  const confLabel = (c) => (c ? c : "中");
  const areaHtml = (area, label) => {
    const isGraded = area === "graded";
    const rows = [];
    for (const s of mod.ADVICE_SIGS) for (const c of mod.ADVICE_CONFS) {
      const cell = table[area]?.[`${s}|${c}`];
      const wide = mod.adviceWideOf(cell);
      // 実際の購入の回収率と「推」「非推奨」(2026-12-29〜。管理画面のオンオフの代わり)。中央の重賞は中央の組で数える
      const act = mod.adviceActualOf(table.actual, isGraded ? "jra" : area, s, c);
      const markTd = `<td class="bet-advice-mark">${act ? `${act.status === "push" ? `<span class="race-signal-badge race-signal-advice">推</span> ` : act.status === "ng" ? `<span class="bet-advice-pass">非推奨</span> ` : ""}${act.ret}%<br><span class="ticket-sub">${act.n}R・的中 ${act.hit}%${isGraded ? "・中央の組" : ""}${act.few ? "・レースが少ない" : ""}</span>` : `<span class="ticket-sub">購入なし</span>`}</td>`;
      // 予算の配分(2026-12-29。cell.share)を頭に出す
      const shares = mod.adviceSharesOf(cell, cell?.bets?.length || 0);
      const betText = (b, i) => `${shares.length > 1 ? `<span class="ticket-sub">${Math.round(shares[i] * 10)}割</span> ` : ""}${escapeHtml(mod.adviceBetText(b[0], wide) || b[0])} <span class="ticket-sub">${b[1] == null ? "—" : `${b[1]}%`}・約${Math.max(1, Math.round(b[2]))}点</span>`;
      if (!cell) { rows.push(`<tr>${markTd}<td>${sigLabel(s)}</td><td>${confLabel(c)}</td><td>0</td><td colspan="4" class="ticket-sub">レースなし</td></tr>`); continue; }
      const all = Object.entries(cell.all || {}).sort((x, y) => y[1][0] - x[1][0])
        .map(([k, [ret, hit, pts, trim]]) => `<tr><td>${escapeHtml(mod.adviceBetText(k, wide) || TEXT[k] || k)}</td><td>${ret}%</td><td>${hit}%</td><td>${pts}</td>${isGraded ? `<td>${trim ?? "—"}${trim != null ? "%" : ""}</td>` : ""}</tr>`).join("");
      rows.push(`<tr>${markTd}<td>${sigLabel(s)}</td><td>${confLabel(c)}</td><td>${cell.n}</td>
        <td>${cell.bets[0] ? betText(cell.bets[0], 0) : "—"}</td><td>${cell.bets[1] ? betText(cell.bets[1], 1) : "—"}</td>
        <td>${cell.plan ? `${cell.plan.ret}%・的中 ${cell.plan.hit}%${cell.plan.x3 != null ? `・3倍以上 ${cell.plan.x3}%` : ""}<br><span class="ticket-sub">前半 ${cell.plan.a}%・後半 ${cell.plan.b}%</span>` : "—"}</td>
        <td>${cell.skip ? escapeHtml(cell.skip) : ""}${all ? `<details><summary>${Object.keys(cell.all || {}).length}種類</summary><table class="stats-table bet-advice-all"><thead><tr><th>買い目</th><th>回収率</th><th>的中率</th><th>点数</th>${isGraded ? `<th title="大きい払戻の上位2件を除いた回収率。重賞の表はこの値の高い順に選ぶ">上位2件を除く</th>` : ""}</tr></thead><tbody>${all}</tbody></table></details>` : ""}</td></tr>`);
    }
    return `<h3 class="pace-w-list-title">${label}</h3><div class="table-wrap"><table class="stats-table bet-advice-table">
      <thead><tr><th title="選んだ利用者の実際の購入の回収率。地方は90%以上が「推」(馬券購入画面のレース一覧にも)、80%未満は「非推奨」">実際の購入</th><th>目印</th><th>自信度</th><th>レース</th><th>買い目1</th><th>買い目2</th><th title="おすすめどおりに買ったときの過去の回収率・的中率・予算の3倍以上戻った率と、前半・後半の回収率">配分での成績</th><th>案内・内訳</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  };
  el.innerHTML = `<p class="ticket-sub">計算 ${escapeHtml(String(table.computed_at || "").slice(0, 16).replace("T", " "))}・${table.races}レース。
    中央・地方は、どの組も同じ買い目(2026-12-31〜。中央は「単勝 ◎ 7割+3連単 ◎1着→仮想上位4頭 3割」、地方は「単勝 ◎ 7割+馬単 ◎→指数上位3頭 3割」)。中央の重賞だけは仮想1位を軸に、1つか2つの買い目と予算の配分を、過去のレースを日付で前半・後半に分けた回収率の小さい方+的中率×${mod.ADVICE_HIT_WEIGHT}で選ぶ。似た過去のレースが${mod.ADVICE_MIN_RACES}件未満は「過去のレースが少ない」。
    ${table.check?.new?.ret != null ? `<br>確かめ(日付の後半 ${table.check.races}レースで買ったとき): 前の選び方(仮想1位を軸に、前半で組ごとに選ぶ) 回収率 ${table.check.old.ret}%・的中率 ${table.check.old.hit}% / 今の買い目(◎が軸) 回収率 ${table.check.new.ret}%・的中率 ${table.check.new.hit}%${table.check.axis?.pick != null ? `<br>軸だけの比べ(同じ期間の単勝。${table.check.axis.races}レース): 仮想1位 回収率 ${table.check.axis.v}% / ◎ 回収率 ${table.check.axis.pick}%` : ""}<br>式を作るのに同じレースの結果も使っているので、どれも実際より高めに出ます(特に仮想着順を使う前の選び方)` : ""}</p>
    <p class="ticket-sub">「推」「非推奨」は、下の利用者(おすすめの買い目どおりに買っている利用者)の実際の購入を組ごとに数えた回収率で決めます(2026-12-29〜)。
      地方は${mod.ADVICE_PUSH_RET}%以上が「推」(馬券購入画面のレース一覧・予想登録画面)、中央・地方とも${mod.ADVICE_NG_RET}%未満は「非推奨」(予想登録画面で強く出す)、その間と${mod.ADVICE_ACTUAL_MIN_RACES}レース未満の組は無印。
      夜間の計算(ランキングと同じ回)で数え直します${table.actual?.computed_at ? `(最後に数えた日時 ${escapeHtml(String(table.actual.computed_at).slice(0, 16).replace("T", " "))}・${Number(table.actual.races) || 0}レース)` : "(まだ数えていません)"}。</p>
    <p class="ticket-sub">中央の「推」は、1日1競馬場で、仮想1〜4位のうち2頭以上が3着以内に来る見込みの高い順に最大2レース(見込み80%以上・非推奨の組は除く。2027-01-01〜)。買い目は「${escapeHtml(mod.adviceBetText(mod.ADVICE_PUSH_KIND))}」。${table.push?.check?.kind === mod.ADVICE_PUSH_KIND ? `この買い目での同じ選び方の過去の成績: ${table.push.check.races}レース(1日1競馬場 ${(table.push.check.races / Math.max(1, table.push.check.days)).toFixed(1)})・的中 ${table.push.check.hit}%・回収率 ${table.push.check.ret}%` : "過去の成績は次の夜間の計算で作ります"}</p>
    <p class="ticket-sub">数える利用者(名前を「,」で区切る): <input type="text" class="bet-advice-actual-users" value="${escapeAttr(actualUsers.join(","))}" size="30"> <button type="button" class="ghost-btn bet-advice-actual-save">保存</button> <span class="bet-advice-mark-msg"></span></p>
    ${areaHtml("jra", "中央")}${table.graded ? areaHtml("graded", `中央の重賞(G1〜G3。${Number(table.graded_races) || 0}レース。中央にも含む。${mod.ADVICE_MIN_RACES}件未満の組は中央の表を使う。相手は仮想2〜6位、選ぶ順は大きい払戻の上位2件を除いた回収率)`) : ""}${areaHtml("nar", "地方")}`;
  const msg = el.querySelector(".bet-advice-mark-msg");
  const saveBtn = el.querySelector(".bet-advice-actual-save");
  saveBtn?.addEventListener("click", async () => {
    const names = String(el.querySelector(".bet-advice-actual-users")?.value || "").split(/[,、\s]+/).map((s) => s.trim()).filter(Boolean);
    saveBtn.disabled = true;
    try {
      const res = await authedFetch("/api/admin/bet-advice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actual_users: names }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (msg) msg.textContent = `保存しました(${(data.actual_users || []).join("・") || "なし"})。次の夜間の計算か、「ユーザー」タブのランキングの「今すぐ数え直す」で数え直します`;
    } catch (e) {
      if (msg) msg.textContent = `保存できませんでした(${e.message})`;
    } finally {
      saveBtn.disabled = false;
    }
  });
}

// ---------- 予想人気の検証(2026-12-07。docs/design/screens.md「予想人気の検証」) ----------
// 夜間の計算が数えた結果(GET /api/admin/popularity-review。1行)を出すだけ。ずれの傾向の表と、大きくずれた馬の一覧(理由つき)
async function loadPopularityReview() {
  const el = document.getElementById("popularity-review");
  if (!el) return;
  let review = null;
  try {
    const res = await authedFetch("/api/admin/popularity-review");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    review = (await res.json()).review;
  } catch {
    el.innerHTML = `<p class="error-text">読み込めませんでした</p>`;
    return;
  }
  if (!review) {
    el.innerHTML = `<p class="ticket-sub">まだありません(夜間の計算で作られます)。</p>`;
    return;
  }
  const pct = (v) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
  const num = (v, d = 2) => (v == null ? "—" : Number(v).toFixed(d));
  const oddsText = (v) => (v == null ? "—" : v < 10 ? Number(v).toFixed(1) : String(Math.round(v)));
  const biasText = (b) => (b == null ? "—" : Math.abs(b) < 0.05 ? "±0" : b > 0 ? `+${b.toFixed(2)}(実際の方が人気)` : `${b.toFixed(2)}(実際の方が不人気)`);
  const s = review.summary || {};
  const head = `<p class="ticket-sub">${escapeHtml(review.from)}〜${escapeHtml(review.to)}・${review.races}レース・${review.horses}頭。予想1位が実際の1番人気 ${pct(s.top1)}・3番人気以内 ${pct(s.top1in3)}。
    確定オッズのあるレース ${s.odds_races || 0}(netkeiba で取り込んだレースだけ)。計算 ${escapeHtml(String(review.computed_at || "").slice(0, 16).replace("T", " "))}<br>
    重賞の Rt の補正: ${s.rt_on ? `使っている(${s.rt_races}レースで学んだ)` : `まだ使っていない(前走に Rt がある重賞 ${s.rt_races ?? 0} / ${s.rt_min ?? 100}レース。PC 版で重賞の結果を取り込むと増える)`}<br>
    予想は今の式で、そのレースより前のデータから予想し直したもの(式を作ったレースに含まれるため、実際より少し良く出ます)。
    「ずれ」は 予想人気−実際の人気(+ は実際の方が人気になった)。</p>`;
  const groups = `<div class="table-wrap"><table class="stats-table popularity-review-table">
    <thead><tr><th>分類</th><th>頭数</th><th>人気の平均のずれ(絶対値)</th><th>ずれの向き(平均)</th><th>オッズ 予想÷確定(中央値)</th><th>0.5〜2倍に入った</th></tr></thead>
    <tbody>${(review.groups || []).filter((g) => g.n > 0).map((g) => `<tr><td>${escapeHtml(g.label)}</td><td>${g.n}</td><td>${num(g.mae)}</td><td>${escapeHtml(biasText(g.bias))}</td>
      <td>${g.odds_n ? `${num(g.odds_ratio)}倍(${g.odds_n}頭)` : "—"}</td><td>${g.odds_n ? pct(g.odds_within) : "—"}</td></tr>`).join("")}</tbody></table></div>`;
  const misses = (review.misses || []).map((m) => {
    const under = m.pred > m.pop; // 実際の方が人気 = 予想が低すぎた
    const reasons = (m.reasons || []).map((r) => `${escapeHtml(r.label)}(${escapeHtml(r.fact)})`).join("、");
    const why = reasons ? `式は ${reasons} で${under ? "低く" : "高く"}見た。残りは材料外(調教・新聞の印・当日の気配など)` : "式の材料では説明できない(材料外)";
    return `<tr><td>${escapeHtml(m.date)}</td><td>${escapeHtml(m.track)}${m.no ? `${m.no}R` : ""} ${escapeHtml(m.race_name || "")}</td>
      <td>${m.hn ?? ""} ${escapeHtml(m.name)}</td><td>${m.pred}人 → <strong>${m.pop}人</strong></td>
      <td>${oddsText(m.pred_odds)} → ${m.odds ? `<strong>${oddsText(m.odds)}</strong>` : "—"}</td><td>${m.fin ? `${m.fin}着` : ""}</td><td>${why}</td></tr>`;
  }).join("");
  el.innerHTML = `${head}<h3 class="pace-w-list-title">ずれの傾向</h3>${groups}
    <details><summary>大きくずれた馬(予想と実際の人気が4つ以上違う。${(review.misses || []).length}頭)</summary>
      <div class="table-wrap"><table class="stats-table popularity-review-table">
        <thead><tr><th>日付</th><th>レース</th><th>馬</th><th>人気 予想→実際</th><th>オッズ 予想→確定</th><th>着</th><th>理由(式の材料の範囲)</th></tr></thead>
        <tbody>${misses}</tbody></table></div></details>`;
}

// ---------- データ点検(2026-12-12。docs/design/data-audit.md) ----------
// 夜間の計算が数えた不足(GET /api/admin/data-audit)を表にし、選んだ点検の開催(日付×競馬場)ごとに netkeiba のレース一覧へのリンクを出す。
// 払戻が未確定の購入は「払戻を計算し直す」(POST /api/admin/data-audit/recompute)
const AUDIT_NAR_CODES = {
  門別: "30", 盛岡: "35", 水沢: "36", 浦和: "42", 船橋: "43", 大井: "44", 川崎: "45", 金沢: "46",
  笠松: "47", 名古屋: "48", 園田: "50", 姫路: "51", 高知: "54", 佐賀: "55", 帯広: "65",
};
function auditNetkeibaUrl(date, track, local) {
  const d = String(date || "").replace(/-/g, "");
  if (!local) return "https://race.netkeiba.com/top/race_list.html?kaisai_date=" + d;
  const code = AUDIT_NAR_CODES[String(track || "").replace(/[（(].*$/, "").trim()];
  return "https://nar.netkeiba.com/top/race_list.html?kaisai_date=" + d + (code ? "&kaisai_id=" + d.slice(0, 4) + code + d.slice(4) : "");
}
let dataAuditState = null; // { checks, audit, selected, region }
async function loadDataAudit() {
  const box = document.getElementById("data-audit");
  if (!box) return;
  const res = await authedFetch("/api/admin/data-audit");
  if (!res.ok) { box.innerHTML = '<p class="ticket-sub">読み込みに失敗しました</p>'; return; }
  const data = await res.json();
  dataAuditState = { checks: data.checks || [], audit: data.audit || null, selected: dataAuditState?.selected || null, region: dataAuditState?.region || "all" };
  renderDataAudit();
}
function dataAuditPartOf(code) {
  const a = dataAuditState?.audit;
  return code === "pending_payout" ? a?.tickets : a?.races;
}
function renderDataAudit() {
  const box = document.getElementById("data-audit");
  if (!box || !dataAuditState) return;
  const { checks, audit } = dataAuditState;
  if (!audit || (!audit.races && !audit.tickets)) {
    box.innerHTML = '<p class="ticket-sub">まだ数えていません(夜間の計算で数えます)。 <button type="button" class="ghost-btn" id="data-audit-refresh">点検し直す</button> <span id="data-audit-progress" class="data-audit-progress" aria-live="polite"></span></p>';
    box.querySelector("#data-audit-refresh")?.addEventListener("click", refreshDataAudit);
    return;
  }
  const when = (p) => (p?.computed_at ? formatDateTime(p.computed_at) : "未計算");
  const rows = checks.map((c) => {
    const n = dataAuditPartOf(c.code)?.counts?.[c.code];
    const sel = dataAuditState.selected === c.code;
    const cell = (v) => (n ? (v || 0).toLocaleString() : "-");
    return "<tr" + (sel ? ' style="font-weight:bold"' : "") + ">"
      + "<td>" + escapeHtml(c.label) + "</td>"
      + '<td style="text-align:right">' + cell(n?.races) + "</td>"
      + '<td style="text-align:right">' + cell(n?.jra) + "</td>"
      + '<td style="text-align:right">' + cell(n?.local) + "</td>"
      + '<td style="text-align:right">' + cell(n?.kaisai) + "</td>"
      + "<td>" + (n ? '<button type="button" class="ghost-btn data-audit-show" data-code="' + c.code + '">' + (sel ? "閉じる" : "一覧") + "</button>" : "")
      + (n && c.fix === "recompute" ? ' <button type="button" class="ghost-btn" id="data-audit-recompute">払戻を計算し直す</button>' : "")
      + "</td></tr>";
  }).join("");
  let detail = "";
  const code = dataAuditState.selected;
  if (code) {
    const part = dataAuditPartOf(code);
    const n = part?.counts?.[code];
    const region = dataAuditState.region;
    const list = (part?.lists?.[code] || []).filter((g) => region === "all" || (region === "local" ? g[2] : !g[2]));
    const label = checks.find((c) => c.code === code)?.label || code;
    const items = list.map(([date, track, local, rs]) =>
      "<tr><td>" + formatDateMdW(date) + "<span class=\"ticket-sub\"> " + escapeHtml(String(date).slice(0, 4)) + "</span></td>"
      + "<td>" + escapeHtml(track) + (local ? '<span class="ticket-sub">(地方)</span>' : "") + "</td>"
      + "<td>" + rs.map((r) => r + "R").join(" ") + "</td>"
      + '<td><a class="ghost-btn" href="' + auditNetkeibaUrl(date, track, local) + '" target="_blank" rel="noopener">netkeiba</a></td></tr>').join("");
    const more = n?.kaisai > (part?.lists?.[code] || []).length ? '<p class="ticket-sub">開催 ' + n.kaisai.toLocaleString() + " 件のうち、新しい " + (part.lists[code] || []).length + " 件だけ出しています(取り直すと次の夜間の計算で減ります)。</p>" : "";
    const opt = (v, t) => '<option value="' + v + '"' + (region === v ? " selected" : "") + ">" + t + "</option>";
    detail = '<h3 class="pace-w-list-title">' + escapeHtml(label) + "</h3>"
      + '<p><label>表示 <select id="data-audit-region">' + opt("all", "すべて") + opt("jra", "中央") + opt("local", "地方") + "</select></label></p>"
      + more
      + '<div class="table-wrap"><table class="stats-table"><thead><tr><th>日付</th><th>競馬場</th><th>R</th><th></th></tr></thead><tbody>'
      + (items || '<tr><td colspan="4">該当なし</td></tr>') + "</tbody></table></div>";
  }
  box.innerHTML = '<p class="ticket-sub">レースの点検: ' + when(audit.races) + " / 購入の点検: " + when(audit.tickets)
    + ' <button type="button" class="ghost-btn" id="data-audit-refresh">点検し直す</button> <span id="data-audit-progress" class="data-audit-progress" aria-live="polite"></span></p>'
    + '<div class="table-wrap"><table class="stats-table"><thead><tr><th>点検</th><th>レース</th><th>中央</th><th>地方</th><th>開催</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>"
    + detail;
  box.querySelectorAll(".data-audit-show").forEach((btn) => btn.addEventListener("click", () => {
    dataAuditState.selected = dataAuditState.selected === btn.dataset.code ? null : btn.dataset.code;
    renderDataAudit();
  }));
  box.querySelector("#data-audit-region")?.addEventListener("change", (e) => { dataAuditState.region = e.target.value; renderDataAudit(); });
  box.querySelector("#data-audit-recompute")?.addEventListener("click", recomputeAuditPayouts);
  box.querySelector("#data-audit-refresh")?.addEventListener("click", refreshDataAudit);
}
// 「点検し直す」(2026-12-14): 夜間の計算(GitHub Actions の scripts/pace-nightly.mjs)を force_audit=true で手動実行し、
// レースと購入の点検を今すぐ数え直す。D1 の読み取りは夜間の 2a と同じ約27万行(1日の上限は500万行)。終わったら読み直す
async function refreshDataAudit() {
  const btn = document.getElementById("data-audit-refresh");
  // 進み具合・結果は「点検し直す」の横に出す(2026-12-16 ユーザー要望。下のメッセージ欄ではスクロールするまで気づかなかった)。
  // 一覧を読み直すと欄が作り直されるので、毎回探し直す
  const say = (t) => {
    const el = document.getElementById("data-audit-progress");
    if (el) { el.textContent = t; return; }
    const msg = document.getElementById("data-audit-message");
    if (msg) { msg.hidden = false; msg.textContent = t; }
  };
  // 2026-12-17〜 前回の点検で不足のあったレースだけを調べ直す(全件は毎朝 7:47。12/16 は全件読みを約11回押して D1 の読み取り上限を超えた)
  if (!confirm("前回の点検で不足のあったレースだけを調べ直します(新しく不足が出たレースは毎朝 7:47 の点検で見つけます)。よろしいですか?")) return;
  if (btn) btn.disabled = true;
  const prev = (dataAuditState?.audit?.races?.computed_at || "") + "|" + (dataAuditState?.audit?.tickets?.computed_at || "");
  try {
    const g = await runPaceViaGithub({ job: "audit" }, (text, s) => say(dataAuditProgressText(text, s)), { progress: "audit" });
    if (g.via === "error") { say("頼めませんでした: " + g.message); return; }
    if (g.via === "fallback") { say("GitHub で計算できませんでした: " + g.reason); return; }
    await loadDataAudit();
    const now = (dataAuditState?.audit?.races?.computed_at || "") + "|" + (dataAuditState?.audit?.tickets?.computed_at || "");
    say(now !== prev ? "点検を数え直しました。" : "数え直せませんでした(" + (g.conclusion || "保存されていません") + ")。" + (g.url ? "記録: " + g.url : ""));
  } catch (e) {
    say("数え直せませんでした: " + e.message);
  } finally {
    const b = document.getElementById("data-audit-refresh");
    if (b) b.disabled = false;
  }
}
// 「点検し直す」の待っている間の表示(2026-12-16 ユーザー要望。docs/design/data-audit.md「点検だけの回」)。
// 夜間の計算が知らせる途中経過(段・読み進めた量)と、経過時間・前回の所要時間から見積もった残りを出す
function dataAuditProgressText(text, s) {
  const mmss = (ms) => { const t = Math.max(0, Math.round(ms / 1000)); return t >= 60 ? `${Math.floor(t / 60)}分${t % 60}秒` : `${t}秒`; };
  const p = s?.progress;
  const mine = p && s?.run?.id != null && String(p.run_id) === String(s.run.id);
  // 前回の所要時間は「点検し直す」(不足のあったレースだけ)の分を使う(2026-12-17。毎朝の全件の回とは長さが違う)
  const lastMs = p?.last_ms_by?.flagged ?? null;
  if (!s?.started || !mine) {
    // GitHub の準備中・前の計算の順番待ち・点検が動き出す前
    const base = String(text || "").replace(/(計算待ち 残り[^・)]*件・?)/, "").replace(/GitHub で計算中…/, "GitHub で点検の準備中…");
    return `${base}${lastMs ? `(前回は全部で約${mmss(lastMs)})` : ""}`;
  }
  const elapsed = Date.now() - Date.parse(p.started_at);
  const pct = p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : null;
  const remain = lastMs ? lastMs - elapsed : null;
  return `点検中 ${p.stage}/${p.stages}: ${p.label}${pct != null ? ` ${pct}%` : ""}(経過 ${mmss(elapsed)}`
    + `${remain != null ? (remain > 0 ? `・残り約${mmss(remain)}` : "・もうすぐ終わります") : ""})`;
}

async function recomputeAuditPayouts() {
  const msg = document.getElementById("data-audit-message");
  const btn = document.getElementById("data-audit-recompute");
  if (btn) btn.disabled = true;
  try {
    const res = await authedFetch("/api/admin/data-audit/recompute", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
    if (msg) { msg.hidden = false; msg.textContent = data.races + "レースの購入の払戻を計算し直しました。"; }
    await loadDataAudit();
  } catch (e) {
    if (msg) { msg.hidden = false; msg.textContent = "計算し直せませんでした: " + e.message; }
    if (btn) btn.disabled = false;
  }
}
