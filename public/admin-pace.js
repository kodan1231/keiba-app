// 管理画面(admin.html)の重賞管理・総合推奨馬の比率・自動計算(重賞・予想タブ)(2026-12-23 リファクタリングで admin.js から分けた。中身は以前のまま)。
// 従来のスクリプト(<script src>)なので、関数・変数は admin.js 等と同じ一番外側で共有する。admin.js より先に読み込む

// ---------- 重賞管理(2026-09-19追加) ----------
// 集計画面(stats.html)の「総合成績」「レース別」タブの「重賞のみ」フィルタで使う
// 重賞(G1/G2/G3)レース名マスタの一覧表示・手入力での追加/編集/削除、および
// JRA公式「N年 重賞レース一覧」ページ(PDF)からの一括インポート。
// 詳細はdocs/design/graded-races.md参照。horse_aliases管理と同じ構図。

async function loadGradedRaces() {
  const table = document.getElementById("graded-races-table");
  if (!table) return;
  const res = await authedFetch("/api/admin/graded-races");
  if (!res.ok) { table.innerHTML = "<tr><td>読み込みに失敗しました</td></tr>"; setCollapsibleCount("graded-races-table", null); return; }
  const data = await res.json();
  const items = data.items || [];
  setCollapsibleCount("graded-races-table", items.length);
  if (!items.length) {
    table.innerHTML = "<tr><td>登録済みの重賞はありません</td></tr>";
    return;
  }
  table.innerHTML = `
    <thead><tr><th>レース名</th><th>グレード</th><th>障害</th><th>開催月日</th><th>参考情報</th><th></th></tr></thead>
    <tbody>
      ${items.map((g) => {
        const ref = [g.track, g.course_type, g.distance ? `${g.distance}m` : null, g.age_condition]
          .filter(Boolean).join(" / ");
        return `
        <tr data-id="${g.id}">
          <td>${escapeHtml(g.name)}</td>
          <td>${escapeHtml(g.grade)}</td>
          <td>${g.is_jump ? "○" : "—"}</td>
          <td>${escapeHtml(g.schedule_md || "—")}</td>
          <td>${escapeHtml(ref || "—")}</td>
          <td>
            <div class="row-actions">
              <button type="button" class="ghost-btn graded-race-edit-btn">編集</button>
              <button type="button" class="icon-btn delete graded-race-delete-btn" title="削除">×</button>
            </div>
          </td>
        </tr>`;
      }).join("")}
    </tbody>
  `;
  table.querySelectorAll(".graded-race-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.closest("tr")?.dataset.id;
      const item = items.find((g) => String(g.id) === id);
      if (item) prefillGradedRaceForm(item);
    });
  });
  table.querySelectorAll(".graded-race-delete-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.closest("tr")?.dataset.id;
      if (!id) return;
      if (!confirm("この重賞マスタを削除しますか？")) return;
      const res2 = await authedFetch(`/api/admin/graded-races/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res2.ok) {
        const data2 = await res2.json().catch(() => ({}));
        alert(data2.error || "削除に失敗しました。");
        return;
      }
      await loadGradedRaces();
    });
  });
}

// 過去10年の登録状況(2026-11-13追加。docs/design/graded-races.md「登録状況」)。
// 折りたたみを開いたときに読む(開くたびに読み直す。1回あたり約250行の読み取り)。
let gradedCoverageData = null;

async function loadGradedCoverage() {
  const table = document.getElementById("graded-coverage-table");
  if (!table) return;
  table.innerHTML = "<tr><td>読み込み中…</td></tr>";
  const res = await authedFetch("/api/admin/graded-races/coverage");
  if (!res.ok) { table.innerHTML = "<tr><td>読み込みに失敗しました</td></tr>"; setCollapsibleCount("graded-coverage-table", null); return; }
  gradedCoverageData = await res.json();
  renderGradedCoverage();
}

function renderGradedCoverage() {
  const table = document.getElementById("graded-coverage-table");
  const data = gradedCoverageData;
  if (!table || !data) return;
  const missingOnly = document.getElementById("graded-coverage-missing-only")?.checked;
  const sort = document.getElementById("graded-coverage-sort")?.value || "schedule";
  let items = (data.items || []).slice();
  const allCount = items.length;
  const completeCount = items.filter((g) => g.missing === 0).length;
  if (missingOnly) items = items.filter((g) => g.missing > 0);
  const bySchedule = (a, b) =>
    (a.schedule_md == null) - (b.schedule_md == null) ||
    String(a.schedule_md || "").localeCompare(String(b.schedule_md || "")) ||
    String(a.name).localeCompare(String(b.name), "ja");
  items.sort((a, b) =>
    sort === "missing-desc" ? b.missing - a.missing || bySchedule(a, b)
      : sort === "missing-asc" ? a.missing - b.missing || bySchedule(a, b)
      : bySchedule(a, b));
  const countEl = document.querySelector('.admin-collapsible-count[data-count-for="graded-coverage-table"]');
  if (countEl) countEl.textContent = `(10年そろい ${completeCount}/${allCount}件)`;
  if (!items.length) { table.innerHTML = "<tr><td>該当する重賞はありません</td></tr>"; return; }
  const years = data.years || [];
  const mark = (s) => (s === "result" ? "●" : s === "entries" ? "△" : s === "excluded" ? "—" : "");
  table.innerHTML = `
    <thead><tr><th>レース名</th><th>G</th><th>開催</th><th>登録</th>${years.map((y) => `<th>${y}</th>`).join("")}</tr></thead>
    <tbody>
      ${items.map((g) => `
        <tr data-id="${g.id}">
          <td>${escapeHtml(g.name)}${g.is_jump ? " <span class=\"ticket-sub\">障</span>" : ""}</td>
          <td>${escapeHtml(g.grade)}</td>
          <td>${escapeHtml(g.schedule_md || "—")}</td>
          <td>${g.registered}/${g.target}</td>
          ${years.map((y) => {
            const s = g.years?.[y] || null;
            // 今年より前の空欄・対象外は押して切り替えられる(2026-11-17)
            const toggle = y !== data.current_year && (s === null || s === "excluded");
            const cls = s === "result" ? "is-result" : s === "entries" ? "is-entries" : s === "excluded" ? "is-excluded" : (y === data.current_year ? "" : "is-missing");
            return `<td class="graded-coverage-cell ${cls}${toggle ? " is-toggle" : ""}"${toggle ? ` data-year="${y}" title="${s === "excluded" ? "未登録に戻す" : "対象外(未開催・新設前)にする"}"` : ""}>${mark(s)}</td>`;
          }).join("")}
        </tr>`).join("")}
    </tbody>
  `;
  table.querySelectorAll(".graded-coverage-cell.is-toggle").forEach((td) => {
    td.addEventListener("click", () => toggleGradedExcludedYear(Number(td.closest("tr").dataset.id), Number(td.dataset.year)));
  });
}

// 対象外の年の切り替え(2026-11-17。新設の重賞の新設前の年・未開催の年〈みやこS の2018年等〉)。
// 空欄を押したとき、それより前の年も全部空欄なら、まとめて対象外にするか聞く(新設の重賞向け)
async function toggleGradedExcludedYear(id, year) {
  const data = gradedCoverageData;
  const g = (data?.items || []).find((x) => x.id === id);
  if (!g) return;
  const excludedNow = new Set((data.years || []).filter((y) => g.years[y] === "excluded"));
  if (excludedNow.has(year)) {
    excludedNow.delete(year);
  } else {
    const older = (data.years || []).filter((y) => y < year);
    const olderBlank = older.filter((y) => g.years[y] === null);
    excludedNow.add(year);
    if (olderBlank.length && olderBlank.length === older.filter((y) => g.years[y] !== "excluded").length &&
        confirm(`${g.name}: ${year}年より前の未登録の年(${Math.min(...olderBlank)}〜${Math.max(...olderBlank)}年)もまとめて対象外にしますか？\n(キャンセルで ${year}年だけ)`)) {
      for (const y of olderBlank) excludedNow.add(y);
    }
  }
  const res = await authedFetch("/api/admin/graded-races/coverage", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, years: [...excludedNow] }),
  });
  if (!res.ok) { const d = await res.json().catch(() => ({})); alert(d.error || "保存に失敗しました。"); return; }
  await loadGradedCoverage();
}

function setupGradedCoverage() {
  const details = document.getElementById("graded-coverage-details");
  if (!details) return;
  details.addEventListener("toggle", () => { if (details.open) loadGradedCoverage(); });
  document.getElementById("graded-coverage-missing-only")?.addEventListener("change", renderGradedCoverage);
  document.getElementById("graded-coverage-sort")?.addEventListener("change", renderGradedCoverage);
}

// 編集中の行。手入力フォームに無い参考情報(競馬場・コース・距離・年齢条件)を
// PUT時にそのまま送り返して保持するために使う(PUTは全項目を上書きするため、
// 送らないとPDFインポートで入った参考情報が消える。2026-10-02に開催月日の項目を
// 追加した際にあわせて修正)。
let editingGradedRace = null;

function prefillGradedRaceForm(item) {
  editingGradedRace = item;
  document.getElementById("graded-race-id").value = item.id;
  document.getElementById("graded-race-schedule").value = item.schedule_md || "";
  document.getElementById("graded-race-name").value = item.name;
  document.getElementById("graded-race-grade").value = item.grade;
  document.getElementById("graded-race-jump").checked = !!item.is_jump;
  const cancelBtn = document.getElementById("graded-race-cancel-btn");
  const submitBtn = document.getElementById("graded-race-submit-btn");
  if (cancelBtn) cancelBtn.hidden = false;
  if (submitBtn) submitBtn.textContent = "更新";
  document.getElementById("graded-race-name").scrollIntoView({ behavior: "smooth", block: "center" });
}

function resetGradedRaceForm() {
  editingGradedRace = null;
  document.getElementById("graded-race-id").value = "";
  document.getElementById("graded-race-schedule").value = "";
  document.getElementById("graded-race-name").value = "";
  document.getElementById("graded-race-grade").value = "G1";
  document.getElementById("graded-race-jump").checked = false;
  const cancelBtn = document.getElementById("graded-race-cancel-btn");
  const submitBtn = document.getElementById("graded-race-submit-btn");
  if (cancelBtn) cancelBtn.hidden = true;
  if (submitBtn) submitBtn.textContent = "登録";
}

function setupGradedRaceForm() {
  const form = document.getElementById("graded-race-form");
  const messageEl = document.getElementById("graded-race-form-message");
  const cancelBtn = document.getElementById("graded-race-cancel-btn");
  if (!form) return;

  cancelBtn?.addEventListener("click", () => resetGradedRaceForm());

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("graded-race-id").value;
    const name = document.getElementById("graded-race-name").value.trim();
    const grade = document.getElementById("graded-race-grade").value;
    const is_jump = document.getElementById("graded-race-jump").checked;
    const schedule_md = document.getElementById("graded-race-schedule").value.trim();
    if (!name) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    messageEl.hidden = true;

    const ref = id && editingGradedRace ? {
      track: editingGradedRace.track,
      course_type: editingGradedRace.course_type,
      distance: editingGradedRace.distance,
      age_condition: editingGradedRace.age_condition,
    } : {};
    const body = JSON.stringify({ name, grade, is_jump, schedule_md, ...ref });
    const res = id
      ? await authedFetch(`/api/admin/graded-races/${encodeURIComponent(id)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body })
      : await authedFetch("/api/admin/graded-races", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    const data = await res.json().catch(() => ({}));

    messageEl.hidden = false;
    if (res.ok) {
      messageEl.className = "submit-message success";
      messageEl.textContent = id ? `「${name}」を更新しました。` : `「${name}」(${grade})を登録しました。`;
      resetGradedRaceForm();
      await loadGradedRaces();
    } else {
      messageEl.className = "submit-message error";
      messageEl.textContent = data.error || "登録に失敗しました。";
    }
    submitBtn.disabled = false;
  });
}

// JRA公式「N年 重賞レース一覧」ページ(PDF)を選択すると、その場でクライアント側解析
// (public/jra-graded-races-pdf.js)して検出件数をプレビュー表示し、確認ボタンを押したら
// POST /api/admin/graded-races/import へまとめて送信する(結果PDFインポート等と同じ
// 「解析→プレビュー→確定登録」の2段階フロー)。
function setupGradedRacesImport() {
  const fileInput = document.getElementById("graded-races-pdf-file");
  const statusEl = document.getElementById("graded-races-import-status");
  const previewEl = document.getElementById("graded-races-import-preview");
  if (!fileInput) return;

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    previewEl.innerHTML = "";
    statusEl.textContent = "解析中…";
    fileInput.disabled = true;

    try {
      const extracted = await jraGradedRacesExtractPdfPages(file);
      const parsed = jraGradedRacesParseExtractedPages(extracted.pages);

      // 実機未検証のパーサーのため、成否にかかわらず抽出結果を確認できる診断パネルを
      // 常に出す(jra-result-pdf.js等の他インポート機能と同じ考え方)。
      const diagHtml = `
        <details style="margin-top:10px">
          <summary>解析診断情報(重賞一覧PDFパーサー ${escapeHtml(JRA_GRADED_RACES_PARSER_VERSION)})</summary>
          <div class="picker-hint">
            ページ数: ${parsed.diagnostics.pages}<br>
            抽出行数: ${parsed.diagnostics.rows}<br>
            検出したレース行数: ${parsed.diagnostics.raceRows}
          </div>
          <details style="margin-top:6px"><summary>抽出した生テキスト</summary>
            <pre style="white-space:pre-wrap;font-size:11px;max-height:400px;overflow:auto">${escapeHtml(parsed.diagnostics.rawText)}</pre>
          </details>
        </details>
      `;

      if (parsed.diagnostics.errors.length) {
        statusEl.textContent = "";
        previewEl.innerHTML = `<p class="submit-message error">${parsed.diagnostics.errors.map(escapeHtml).join("<br>")}</p>${diagHtml}`;
        return;
      }

      statusEl.textContent = `${parsed.records.length}件のレースを検出しました。内容を確認して登録してください。`;
      previewEl.innerHTML = `
        <div class="table-wrap"><table class="stats-table">
          <thead><tr><th>開催</th><th>レース名</th><th>グレード</th><th>競馬場</th><th>コース</th></tr></thead>
          <tbody>
            ${parsed.records.map((r) => `
              <tr>
                <td>${escapeHtml(r.schedule_md || "")}</td>
                <td>${escapeHtml(r.name)}</td>
                <td>${r.is_jump ? "J・" : ""}${escapeHtml(r.grade)}</td>
                <td>${escapeHtml(r.track || "")}</td>
                <td>${escapeHtml(formatCourseText(r.course_type, r.distance) || "")}</td>
              </tr>`).join("")}
          </tbody>
        </table></div>
        <button type="button" class="stamp-btn" id="graded-races-import-confirm-btn">この内容で一括登録する(${parsed.records.length}件)</button>
        <p id="graded-races-import-message" class="submit-message" hidden></p>
        ${diagHtml}
      `;

      document.getElementById("graded-races-import-confirm-btn")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        const msgEl = document.getElementById("graded-races-import-message");
        btn.disabled = true;
        const res = await authedFetch("/api/admin/graded-races/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ races: parsed.records }),
        });
        const data = await res.json().catch(() => ({}));
        msgEl.hidden = false;
        if (res.ok) {
          const created = (data.results || []).filter((r) => r.status === "created").length;
          const updated = (data.results || []).filter((r) => r.status === "updated").length;
          const invalid = (data.results || []).filter((r) => r.status === "invalid").length;
          msgEl.className = "submit-message success";
          msgEl.textContent = `登録が完了しました(新規${created}件・更新${updated}件${invalid ? `・スキップ${invalid}件` : ""})。`;
          await loadGradedRaces();
        } else {
          msgEl.className = "submit-message error";
          msgEl.textContent = data.error || "登録に失敗しました。";
          btn.disabled = false;
        }
      });
    } catch (e) {
      statusEl.textContent = "";
      previewEl.innerHTML = `<p class="submit-message error">解析に失敗しました: ${escapeHtml(e && e.message ? e.message : String(e))}</p>`;
    } finally {
      fileInput.disabled = false;
      fileInput.value = "";
    }
  });
}

// ---------- 総合推奨馬の比率(2026-10-13追加) ----------
// 予想登録画面「展開・時計」タブの総合推奨馬で使う、展開・馬番・騎手の比率(%)。全ユーザー共通。
// API: GET/PUT/DELETE /api/admin/pace-weights、POST /api/admin/pace-weights/auto。仕様は docs/design/screens.md「総合推奨馬」。
// 2026-10-14: 性齢・馬体重・同コースを追加
const PACE_W_KEYS = [["w_pace", "展開"], ["w_number", "馬番"], ["w_jockey", "騎手"], ["w_time", "補正タイム"],
  ["w_sexage", "性齢"], ["w_weight", "馬体重"], ["w_course", "同コース"], ["w_week", "週目"]]; // 週目は2026-10-15追加
// ペース予想ごとの比率(2026-10-14追加)。"" は全ペース共通
const PACE_W_TYPES = [["high", "ハイ"], ["middle", "ミドル"], ["slow", "スロー"]];

// 評価点(2026-10-14追加。docs/design/screens.md「評価点(初距離・初競馬場・継続騎乗)」): [キー, 名前, 符号]
// 前年掲示板・前年1着(2026-10-14追加)は重賞で前年の同じ重賞を2〜5着・1着の馬の「同コース」の点に足す
// 初距離・初競馬場(タイムの点から引いていた)は 2026-11-04 にやめた(いつも0。入力欄も出さない)
const PACE_ADJ_KEYS = [["same_jockey", "継続騎乗", "+"],
  ["prev_board", "前年掲示板", "+"], ["prev_win", "前年1着", "+"], ["layoff", "間隔", "−"], ["jra_jockey", "中央騎手", "+"], ["home_jockey", "地元騎手", "+"]];
// 中央騎手・地元騎手(2026-11-03追加)は地方のレースで中央所属の騎手・その競馬場に一番多く乗る騎手が乗る馬の「騎手」の点に足す
// 間隔(2026-10-15追加)は前走から6か月以上空いた馬の総合点から引く。全レース共通なので「評価点の既定値」だけに出す
const PACE_ADJ_GLOBAL = ["layoff"];
const PACE_ADJ_ROW_KEYS = PACE_ADJ_KEYS.filter(([k]) => !PACE_ADJ_GLOBAL.includes(k));
// 評価点の入力欄は開閉できる(2026-10-15 ユーザー要望)。開いている欄のキー(保存後の読み直しでも開いたままにする)
const paceAdjOpen = new Set();
let paceAdjustDefault = { same_jockey: 5, prev_board: 5, prev_win: 10, layoff: 5, jra_jockey: 10, home_jockey: 5 }; // 設定の既定値(loadPaceWeights で入れ直す)
let paceAdjustAuto = null; // 最後に自動で計算した結果(設定の adjust_auto。loadPaceWeights で入れ直す。2026-11-05)

function paceAdjustText(a) {
  return PACE_ADJ_KEYS.filter(([k]) => a[k] != null).map(([k, label, sign]) => `${label}${sign}${a[k]}`).join("・");
}

// 評価点の入力1行。a: その重賞・コースの評価点(無ければ null)。空欄は薄く出す既定値を使う。openKey: 開閉の状態を覚えるキー
// 閉じているときは見出しに今の値(無ければ「既定値」)を出す(2026-10-15)
function paceAdjustLineHtml(a, openKey) {
  const src = a ? (a.source === "auto" ? "自動" : "手動") : "";
  const rowText = (x) => PACE_ADJ_ROW_KEYS.filter(([k]) => x[k] != null).map(([k, label, sign]) => `${label}${sign}${x[k]}`).join("・");
  return `<details class="pace-w-kind pace-adj-line pace-adj-fold" data-open-key="${escapeAttr(openKey)}" ${paceAdjOpen.has(openKey) ? "open" : ""}>
    <summary><span class="pace-w-admin-title">評価点(展開・タイム・騎手・同コースの点に足し引き)</span>
      <small class="pace-w-line-source">${a ? `${escapeHtml(rowText(a))}(${src})` : "既定値"}</small></summary>
    <div class="pace-w-line">
      ${PACE_ADJ_ROW_KEYS.map(([k, label, sign]) => `<label class="pace-w-input">${label}${sign}<input type="number" min="0" max="50" step="1" data-akey="${k}" value="${a?.[k] ?? ""}" placeholder="${paceAdjustDefault[k]}">点</label>`).join("")}
      <small class="pace-w-line-source">${src}</small>
      <button type="button" class="ghost-btn pace-adj-save">保存</button>
      ${a ? `<button type="button" class="icon-btn delete pace-adj-clear" title="この評価点を消す(既定値を使う。次の計算で自動の値が入る)">×</button>` : ""}
    </div></details>`;
}

// 評価点の成績の表示(並びの一致〈2026-10-14〜〉があればそれ、古い結果は軸の3着以内の数)
function paceAdjustStatText(best, base) {
  const p = (v) => `${(v * 100).toFixed(1)}%`;
  if (best?.agree != null && base?.agree != null) return `並びの一致 ${p(best.agree)}(既定値なら ${p(base.agree)})`;
  return `軸3着以内${best?.show}回(既定値なら${base?.show}回)`;
}

// 最後に「評価点の既定値」を自動で計算した結果(設定の adjust_auto)の1行
function paceAdjustAutoText(a) {
  if (!a) return "まだ自動で計算していません";
  return `最後の自動計算: ${formatDateTime(a.computed_at)} ${a.races}レース → ${paceAdjustText(a.values)}。${paceAdjustStatText(a.best, a.base)}`;
}

function paceAdjustReadInputs(container) {
  const out = {};
  for (const input of container.querySelectorAll("input[data-akey]")) out[input.dataset.akey] = Number(input.value === "" ? input.placeholder : input.value);
  return out;
}

function paceWeightsMsg(text, ok) {
  const el = document.getElementById("pace-weights-message");
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || "";
  el.className = `submit-message ${ok ? "success" : "error"}`;
}

function paceWeightsInputsHtml(w, placeholder) {
  return PACE_W_KEYS.map(([k, label]) =>
    `<label class="pace-w-input">${label}<input type="number" min="0" max="100" step="1" data-wkey="${k}" value="${w ? w[k] : ""}" placeholder="${placeholder ? placeholder[k] : ""}">%</label>`
  ).join("");
}

function paceWeightsReadInputs(container) {
  const out = {};
  // 空欄は薄く表示している標準の比率(placeholder)を使う
  for (const input of container.querySelectorAll("input[data-wkey]")) out[input.dataset.wkey] = Number(input.value === "" ? input.placeholder : input.value);
  return out;
}

function paceAutoSummaryText(detail) {
  if (!detail) return "";
  const s = detail.summary;
  if (detail.method === "backtest" && detail.best) {
    // 軸指数・相手指数(2026-10-14): 軸が3着以内・1着の年数 / 軸+相手に1着馬が入った年数
    const ta = (b) => `軸3着以内${b.show}・1着${b.win}`;
    const tp = (b) => (b ? `相手に1着馬${b.win}` : "");
    const pt = detail.partner || {};
    const paces = PACE_W_TYPES.filter(([p]) => detail.by_pace?.[p])
      .map(([p, label]) => `${label}${detail.by_pace[p].races}レース: ${ta(detail.by_pace[p].best)}・${tp(pt.by_pace?.[p]?.best)}`).join(" / ");
    // 評価点(2026-10-14): 選んだ値と、既定の評価点のときとの軸の成績の比較
    const adj = detail.adjust ? `。評価点 ${paceAdjustText(detail.adjust)}(${paceAdjustStatText(detail.adjust.best, detail.adjust.base)})` : "";
    // 騎手の点の格の割合(2026-12-05)
    const mix = detail.jockey_mix != null ? `。騎手の格${Math.round(detail.jockey_mix * 100)}%` : "";
    return `${detail.races}レース分 ${ta(detail.best)}・${tp(pt.best)}回(均等なら ${ta(detail.equal)}・${tp(pt.equal)})${paces ? `。${paces}` : ""}${adj}${mix}`;
  }
  if (!s) return "";
  const pct = (v) => `${Math.round((v || 0) * 100)}%`;
  return `${detail.races}年分 ` + PACE_W_KEYS.map(([k, label]) => {
    const f = k.replace("w_", "");
    return `${label}${pct(s[f]?.hit_rate)}(偶然${pct(s[f]?.chance_rate)})`;
  }).join(" ");
}

// 全ペース共通+ハイ・ミドル・スローの4段の入力(2026-10-14)。w: その重賞(または標準)の比率の行(無ければ null)、
// fallback: 未設定のときに薄く出す比率(重賞は標準、標準は既定値)。kind: "axis"(軸指数)/ "partner"(相手指数。w.partner を使う)
function paceWeightsLinesHtml(w, fallback, kind = "axis") {
  // 相手指数(2026-10-14): w.partner = { common, by_pace }。未設定なら軸指数の比率を薄く出す(使われるのは軸指数のため)
  const kindRow = kind === "partner"
    ? (w?.partner ? { ...(w.partner.common || {}), source: w.partner.common ? w.partner.common.source || "manual" : "none", by_pace: w.partner.by_pace || {} } : null)
    : w;
  const hasCommon = kindRow && kindRow.source !== "none";
  const sourceText = (s) => (s === "auto" ? "自動" : s === "manual" ? "手動" : "");
  const line = (pace, label, val, placeholder, source, clearable) => `
    <div class="pace-w-line" data-pace="${pace}">
      <span class="pace-w-line-label">${label}</span>
      ${paceWeightsInputsHtml(val, placeholder)}
      <small class="pace-w-line-source">${sourceText(source)}</small>
      <button type="button" class="ghost-btn pace-w-line-save">保存</button>
      ${clearable ? `<button type="button" class="icon-btn delete pace-w-line-clear" title="この比率を消す">×</button>` : ""}
    </div>`;
  const common = hasCommon ? kindRow : null;
  const commonFallback = kind === "partner" && w && w.source !== "none" ? w : fallback;
  return `<div class="pace-w-kind" data-kind="${kind}"><span class="pace-w-admin-title">${kind === "partner" ? "相手指数" : "軸指数"}</span>`
    + line("", "共通", common, commonFallback, common?.source, kind === "partner" && Boolean(common))
    + PACE_W_TYPES.map(([p, label]) => {
      const e = kindRow?.by_pace?.[p] || null;
      return line(p, label, e, common || commonFallback, e?.source, Boolean(e));
    }).join("")
    + `</div>`;
}

// 4段の入力の「保存」「×」(container の中の [data-id] が重賞のID。標準は0)
function setupPaceWeightsLines(container) {
  const kindOf = (btn) => btn.closest("[data-kind]")?.dataset.kind || "axis"; // 軸指数 / 相手指数(2026-10-14)
  // 保存先: コースの一覧は data-course-key、重賞・標準は data-id(2026-10-14)
  const targetOf = (btn) => {
    const ck = btn.closest("[data-course-key]")?.dataset.courseKey;
    return ck ? { course_key: ck } : { graded_race_id: Number(btn.closest("[data-id]").dataset.id) };
  };
  const targetQuery = (t) => (t.course_key ? `course_key=${encodeURIComponent(t.course_key)}` : `graded_race_id=${encodeURIComponent(t.graded_race_id)}`);
  container.querySelectorAll(".pace-w-line-save").forEach((btn) => btn.addEventListener("click", () => {
    const line = btn.closest(".pace-w-line");
    paceWeightsRequest("/api/admin/pace-weights", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...targetOf(btn), pace_type: line.dataset.pace, kind: kindOf(btn), ...paceWeightsReadInputs(line) }),
    }, "保存しました");
  }));
  // 評価点の欄の開閉を覚える(2026-10-15)
  container.querySelectorAll("details.pace-adj-fold").forEach((d) => d.addEventListener("toggle", () => {
    if (d.open) paceAdjOpen.add(d.dataset.openKey);
    else paceAdjOpen.delete(d.dataset.openKey);
  }));
  // 評価点(2026-10-14)
  container.querySelectorAll(".pace-adj-save").forEach((btn) => btn.addEventListener("click", () => {
    paceWeightsRequest("/api/admin/pace-weights", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...targetOf(btn), kind: "adjust", ...paceAdjustReadInputs(btn.closest(".pace-adj-line")) }),
    }, "評価点を保存しました");
  }));
  container.querySelectorAll(".pace-adj-clear").forEach((btn) => btn.addEventListener("click", () => {
    paceWeightsRequest(`/api/admin/pace-weights?${targetQuery(targetOf(btn))}&kind=adjust`, { method: "DELETE" }, "評価点を消しました");
  }));
  container.querySelectorAll(".pace-w-line-clear").forEach((btn) => btn.addEventListener("click", () => {
    const line = btn.closest(".pace-w-line");
    paceWeightsRequest(`/api/admin/pace-weights?${targetQuery(targetOf(btn))}&pace_type=${encodeURIComponent(line.dataset.pace)}&kind=${kindOf(btn)}`,
      { method: "DELETE" }, "消しました");
  }));
}

async function paceWeightsRequest(url, init, okText) {
  const res = await authedFetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    paceWeightsMsg(data.error || "保存に失敗しました", false);
    return null;
  }
  paceWeightsMsg(okText, true);
  await loadPaceWeights();
  return data;
}

async function loadPaceWeights() {
  const list = document.getElementById("pace-weights-list");
  const defBox = document.getElementById("pace-weights-default");
  if (!list || !defBox) return;
  const res = await authedFetch("/api/admin/pace-weights");
  if (!res.ok) { list.innerHTML = `<p class="ticket-sub">読み込みに失敗しました</p>`; return; }
  const data = await res.json();
  const std = data.default && data.default.source !== "none" ? data.default : data.builtin;
  defBox.dataset.id = "0";
  // データの無い馬の点(偏差値。2026-10-14追加。API: PUT /api/admin/pace-weights/settings)
  const missing = data.score_settings?.missing_score ?? 40;
  // 補正タイムの斤量の補正(1kgあたりの秒数。2026-10-15追加)
  const secPerKg = data.score_settings?.weight_sec_per_kg ?? 0.1;
  // 評価点の既定値(2026-10-14追加): 重賞・コースの評価点(自動・手動)が無いときに使う
  paceAdjustDefault = { ...paceAdjustDefault, ...(data.score_settings?.adjust || {}) };
  paceAdjustAuto = data.score_settings?.adjust_auto || null;
  defBox.innerHTML = `
    <div class="pace-w-line">
      <span class="pace-w-admin-title">データ無しの点(偏差値)</span>
      <label class="pace-w-input"><input type="number" min="0" max="100" step="1" id="pace-missing-score" value="${missing}">点</label>
      <button type="button" class="ghost-btn" id="pace-missing-score-save">保存</button>
    </div>
    <div class="pace-w-line">
      <span class="pace-w-admin-title" title="補正タイムに、今回とその走の斤量の差 × この秒数を足します(重くなれば遅く)。総合推奨馬と補正タイム順位の両方">斤量の補正(1kgあたり)</span>
      <label class="pace-w-input"><input type="number" min="0" max="1" step="0.01" id="pace-sec-per-kg" value="${secPerKg}">秒</label>
      <button type="button" class="ghost-btn" id="pace-sec-per-kg-save">保存</button>
    </div>
    <!-- 同じ馬の組から出す距離の換算の比(2026-10-16。夜間に自動で計算し直す。ここでは状態の確認と今すぐ計算) -->
    <div class="pace-w-line">
      <span class="pace-w-admin-title" title="同じ競馬場で距離が200m以内の2つの距離を走った同じ馬の組から、距離の換算の比を出します(20組以上ある組み合わせだけ使う)。結果を取り込んだ日の夜に自動で計算し直します">距離の換算の比(同じ馬の組)</span>
      <small class="pace-w-line-source" id="distance-ratios-info">読み込み中…</small>
      <button type="button" class="ghost-btn" id="distance-ratios-run" title="約15万行を読みます。1〜2分かかります">今すぐ計算</button>
    </div>
    <details class="pace-adj-fold" data-open-key="default" ${paceAdjOpen.has("default") ? "open" : ""}>
    <summary><span class="pace-w-admin-title">評価点の既定値</span> <small class="pace-w-line-source">${escapeHtml(paceAdjustText(paceAdjustDefault))}</small></summary>
    <div class="pace-w-line" id="pace-adjust-default">
      ${PACE_ADJ_KEYS.map(([k, label, sign]) => `<label class="pace-w-input">${label}${sign}<input type="number" min="0" max="50" step="1" data-akey="${k}" value="${paceAdjustDefault[k]}">点</label>`).join("")}
      <button type="button" class="ghost-btn" id="pace-adjust-default-save">保存</button>
      <button type="button" class="ghost-btn" id="pace-adjust-default-auto" title="全コースの直近1年(最大600レース)から評価点と標準の比率を選び、そのまま保存します">自動で計算</button>
    </div>
    <p class="ticket-sub" id="pace-adjust-auto-info">${escapeHtml(paceAdjustAutoText(data.score_settings?.adjust_auto))}</p>
    <p class="ticket-sub">間隔は全レース共通(前走から6か月以上空いた馬の軸指数・相手指数から引く)。重賞・コースごとの評価点には出ません</p>
    </details>
    <!-- 標準の比率は最初は閉じる(2026-10-16 ユーザー要望。常に出ているとスクロールが増えるため)。開閉は評価点の欄と同じく覚える -->
    <details class="pace-adj-fold" data-open-key="std-weights" ${paceAdjOpen.has("std-weights") ? "open" : ""}>
    <summary><span class="pace-w-admin-title">標準の比率${data.default ? "" : "(未設定のため既定値)"}</span></summary>
    <p class="ticket-sub">重賞・コースの比率が無いレースで使います。評価点の既定値の「自動で計算」で一緒に計算して保存します(5%刻み・全要素5%以上)。手で保存するときも0%は保存できません</p>
    ${paceWeightsLinesHtml(data.default, data.builtin)}
    ${paceWeightsLinesHtml(data.default, data.builtin, "partner")}
    </details>`;
  document.getElementById("pace-missing-score-save").addEventListener("click", () => {
    paceWeightsRequest("/api/admin/pace-weights/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ missing_score: Number(document.getElementById("pace-missing-score").value) }),
    }, "データ無しの点を保存しました(保存済みの比率は、次の計算からこの点で採点します)");
  });
  document.getElementById("pace-sec-per-kg-save").addEventListener("click", () => {
    paceWeightsRequest("/api/admin/pace-weights/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ weight_sec_per_kg: Number(document.getElementById("pace-sec-per-kg").value) }),
    }, "斤量の補正を保存しました(推奨馬・補正タイム順位に2分以内に反映。保存済みの比率は次の計算からこの値で採点します)");
  });
  // 距離の換算の比(2026-10-16): 状態を出し、「今すぐ計算」で計算し直す
  const drInfo = document.getElementById("distance-ratios-info");
  const drText = (s) => (s.computed_at
    ? `最後の計算 ${formatDateTime(s.computed_at)}・${s.usable}/${s.count}組み合わせで使用${s.running ? "(計算中)" : s.stale ? "(新しい結果あり。今夜計算し直します)"
      : s.next_after ? `(新しい結果あり。${formatDateTime(s.next_after)}以降の夜に計算し直します。夜間は毎晩1回)` : ""}`
    : s.running ? "計算中です" : "まだ計算していません(今夜計算します)");
  authedFetch("/api/admin/distance-ratios").then((r) => (r.ok ? r.json() : null)).then((s) => { if (drInfo) drInfo.textContent = s ? drText(s) : "読み込みに失敗しました"; })
    .catch(() => { if (drInfo) drInfo.textContent = "読み込みに失敗しました"; });
  document.getElementById("distance-ratios-run").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const before = drInfo.textContent;
    // 確認の前に使用量を取りに行く間(数秒かかることがある)も、押したことが分かるようにする(2026-10-28)
    btn.disabled = true;
    drInfo.textContent = "今日の D1 の使用量を確認しています…";
    let ok = false;
    try {
      ok = await confirmHeavyOperation("同じ馬の組から距離の換算の比を計算し直します(結果の表を一通り読むので約15万行を読みます。1〜2分かかります)。実行しますか？");
    } catch (err) {
      drInfo.textContent = `計算を始められませんでした: ${err.message}`;
      btn.disabled = false;
      return;
    }
    if (!ok) {
      drInfo.textContent = heavyConfirmSuppressed() ? HEAVY_CONFIRM_SUPPRESSED_TEXT : before;
      btn.disabled = false;
      return;
    }
    drInfo.textContent = "計算中…";
    // 1歩ずつ(約2,000走ずつ)終わるまで呼ぶ(1回のサーバーの処理を無料枠のCPU時間に収めるため。夜間の定時実行と同じ処理)
    try {
      for (let guard = 0; guard < 500; guard++) {
        const r = await authedFetch("/api/admin/distance-ratios", { method: "POST" });
        const s = await r.json().catch(() => ({}));
        if (!r.ok) { drInfo.textContent = s.error || "計算できませんでした"; break; }
        if (s.did === "done") {
          drInfo.textContent = `今計算しました: ${s.usable}/${s.count}組み合わせで使用(${s.read}走を読みました。推奨馬・補正タイム順位に10分以内に反映)`;
          break;
        }
        drInfo.textContent = `計算中…(${Number(s.read || 0).toLocaleString()}走)`;
      }
    } catch {
      drInfo.textContent = "計算できませんでした(続きは今夜の定時実行で進みます)";
    }
    btn.disabled = false;
  });
  document.getElementById("pace-adjust-default-auto").addEventListener("click", (e) => paceAdjustDefaultAuto(e.currentTarget));
  document.getElementById("pace-adjust-default-save").addEventListener("click", () => {
    paceWeightsRequest("/api/admin/pace-weights/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ adjust: paceAdjustReadInputs(document.getElementById("pace-adjust-default")) }),
    }, "評価点の既定値を保存しました(評価点の無い重賞・コースの推奨馬に2分以内に反映されます)");
  });
  setupPaceWeightsLines(defBox);

  paceWeightsList = { items: data.items || [], std };
  renderPaceWeightsList();
  courseWeightsList = { courses: data.courses || [], std };
  renderCourseWeightsList();
  loadPaceQueue();
}

// 評価点の既定値を自動で出す(2026-10-14。docs/design/screens.md「評価点の既定値の自動計算」): 全コースの直近1年から最大600レースを
// 採点し(採点の kind=all。2026-11-05〜 GitHub Actions の Node で。下の paceAdjustDefaultAuto 参照)、比率と同じ計算(public/pace-search.js)で評価点を選ぶ。選んだ値をそのまま既定値として保存し、
// 計算の結果(日時・レース数・成績)も設定の adjust_auto に保存して入力欄の下に出す(2026-10-14 ユーザー要望。以前は入力欄に入れるだけで、
// 保存し忘れや一覧の読み直しで消えていた)。前年の同レース(重賞だけの項目)はこの計算では選べないので、今の値のまま。
// D1: 1回の計算全体で約16万行を読む(1日の上限の約3%)。
// 「自動で計算」ボタンのすぐ下の行(#pace-adjust-auto-info)に進み具合・結果・エラーを出す(2026-10-14 ユーザー要望。
// 以前は「総合推奨馬の比率」の欄の下のメッセージに出していて気づけなかった)。ok: true=成功 / false=失敗 / null=途中
function paceAdjustAutoMsg(text, ok) {
  const el = document.getElementById("pace-adjust-auto-info");
  if (!el) return;
  el.textContent = text;
  el.className = ok === true ? "submit-message success" : ok === false ? "submit-message error" : "ticket-sub";
  el.hidden = false;
}

async function paceAdjustDefaultAuto(btn) {
  // 確認の前に使用量を取りに行く間も、押したことが分かるようにする(2026-10-28)
  btn.disabled = true;
  const infoEl = document.getElementById("pace-adjust-auto-info");
  const before = infoEl ? { text: infoEl.textContent, cls: infoEl.className, hidden: infoEl.hidden } : null;
  paceAdjustAutoMsg("今日の D1 の使用量を確認しています…", null);
  let ok = false;
  try {
    ok = await confirmHeavyOperation("全コースの直近1年(最大600レース)を採点して、評価点の既定値と標準の比率を計算し、そのまま保存します(手で保存した標準の比率も置き換えます。約12万行を読みます。GitHub で計算し、数分かかります。計算待ちがあれば一緒に計算します)。実行しますか？");
  } catch (e) {
    paceAdjustAutoMsg(`計算を始められませんでした: ${e.message}`, false);
    btn.disabled = false;
    return;
  }
  if (!ok) {
    if (heavyConfirmSuppressed()) paceAdjustAutoMsg(HEAVY_CONFIRM_SUPPRESSED_TEXT, false);
    else if (infoEl && before) Object.assign(infoEl, { textContent: before.text, className: before.cls, hidden: before.hidden }); // キャンセルは元の表示に戻す
    btn.disabled = false;
    return;
  }
  const label = btn.textContent;
  // 2026-11-05〜 計算は GitHub Actions(scripts/pace-nightly.mjs の ADJUST_DEFAULT)に頼む。以前はこのブラウザから Cloudflare の採点の API
  // (kind=all)を呼んでいたが、CPU 時間の上限を続けて超えて止められ、計算できなくなった(11/5 15時台に43回)。
  // 保存の内容(評価点の既定値の4つ・adjust_auto・標準の比率)は以前と同じで、GitHub 側が保存する
  try {
    const prevComputedAt = paceAdjustAuto?.computed_at || null;
    const g = await runPaceViaGithub({ job: "adjust_default" }, (text) => {
      const t = text.replace(/計算待ち 残り[^・)]*件・?/, "");
      btn.textContent = t;
      paceAdjustAutoMsg(`${t} 全コースを採点して評価点の既定値と標準の比率を保存します(数分かかります)`, null);
    });
    if (g.via === "error") { paceAdjustAutoMsg(`計算を頼めませんでした: ${g.message}`, false); return; }
    if (g.via === "fallback") { paceAdjustAutoMsg(`GitHub で計算できませんでした: ${g.reason}`, false); return; }
    await loadPaceWeights();
    const a = paceAdjustAuto;
    if (g.ok && a?.computed_at && a.computed_at !== prevComputedAt) {
      paceAdjustAutoMsg(`${a.races}レースで計算して保存しました: ${paceAdjustText(a.values || {})}(${paceAdjustStatText(a.best, a.base)})。標準の比率も保存しました`, true);
    } else {
      paceAdjustAutoMsg(`GitHub の計算が失敗しました(${g.conclusion || "保存されていません"})。${g.url ? `記録: ${g.url}` : ""}`, false);
    }
  } catch (e) {
    paceAdjustAutoMsg(`計算できませんでした: ${e.message}`, false);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

// ---- 自動計算: 計算待ち(2026-10-14。API: GET/DELETE /api/admin/pace-queue)----
// 「計算待ちを今すぐ計算」は夜間(GitHub Actions の scripts/pace-nightly.mjs。2026-10-18〜)と同じ規則で、このブラウザで処理する(pace-runner.js の runPaceQueueInBrowser)。
let paceQueueItems = [];

function paceQueueLabel(it) {
  if (it.kind === "course") {
    const [track, ct, dist] = String(it.key).split("|");
    return `${track} ${ct}${dist}m`;
  }
  const g = (paceWeightsList?.items || []).find((x) => String(x.graded_race_id) === String(it.key));
  return g ? `${g.name}(重賞)` : `重賞 ${it.key}`;
}

async function loadPaceQueue() {
  const summary = document.getElementById("pace-queue-summary");
  const listEl = document.getElementById("pace-queue-list");
  if (!summary || !listEl) return;
  const res = await authedFetch("/api/admin/pace-queue");
  if (!res.ok) { summary.textContent = "読み込みに失敗しました"; return; }
  paceQueueItems = (await res.json()).items || [];
  summary.textContent = paceQueueItems.length ? `${paceQueueItems.length}件` : "ありません";
  listEl.textContent = paceQueueItems.map(paceQueueLabel).join(" / ");
  watchPaceGithub();
}

// 管理画面を開いた・読み込み直したときに、GitHub で計算中か(定時実行・手動実行)を確かめる(2026-10-25。docs/design/screens.md「今すぐ計算を GitHub Actions で」)。
// 計算中なら計算待ちの欄に出し、終わるまで「今すぐ計算」を断る(paceComputeBlocked)。終わったら一覧を読み直す。
// きっかけ: 10-25 12:33 の手動実行の途中で画面が読み込み直され、計算中と分からずにもう一度押し、最後の1件をブラウザで二重に計算した
let paceGithubWatching = false;
let paceOwnRun = false; // この画面で「今すぐ計算」を動かしている間(その間は見に行かない)
async function watchPaceGithub() {
  if (paceGithubWatching || paceOwnRun) return;
  const check = async () => {
    try {
      const r = await authedFetch("/api/admin/pace-dispatch");
      return r.ok ? await r.json() : null;
    } catch { return null; }
  };
  let s = await check();
  if (!s?.running || paceOwnRun) return;
  paceGithubWatching = true;
  const btn = document.getElementById("pace-queue-run-btn");
  const summary = document.getElementById("pace-queue-summary");
  const label = btn?.textContent;
  if (btn) btn.disabled = true;
  try {
    const t0 = Date.now();
    while (s?.running && Date.now() - t0 < 30 * 60 * 1000) {
      if (summary) summary.textContent = `GitHub で計算中…(残り${s.remaining}件)`;
      if (btn) btn.textContent = "GitHub で計算中…";
      await new Promise((r) => setTimeout(r, 5000));
      s = await check();
    }
  } finally {
    paceGithubWatching = false;
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
  await loadPaceWeights(); // 計算待ちも読み直す
}

// GitHub で計算中(この画面以外で始めた計算)なら断る。戻り値: 断ったか
function paceComputeBlocked() {
  if (!paceGithubWatching) return false;
  paceWeightsMsg("GitHub で計算中です。終わってからもう一度押してください(終わると一覧が読み直されます)", false);
  return true;
}

// 2026-10-25: まず GitHub Actions に頼む(pace-runner.js の runPaceViaGithub)。頼めない・1分たっても動き出さない・GitHub 側で失敗して
// 計算待ちが残ったときは、今までどおりこのブラウザで計算する(Cloudflare の CPU の上限で止められることがある。止められた分はやり直す)
async function runPaceQueue(btn) {
  if (paceComputeBlocked()) return;
  if (!paceQueueItems.length) { paceWeightsMsg("計算待ちはありません", true); return; }
  const label = btn.textContent;
  btn.disabled = true;
  paceOwnRun = true;
  try {
    const g = await runPaceViaGithub(null, (text) => { btn.textContent = text; });
    if (g.via === "error") { paceWeightsMsg(`計算を頼めませんでした: ${g.message}`, false); return; }
    if (g.via === "github" && (g.ok || !g.remaining)) {
      paceWeightsMsg(g.ok ? `GitHub で計算待ちを計算しました(残り${g.remaining}件)` : `GitHub の計算が失敗しました(${g.conclusion})`, g.ok);
      return;
    }
    const why = g.via === "github" ? `GitHub の計算が失敗し、${g.remaining}件残ったため` : g.reason;
    // ブラウザでの計算は D1 の読み取りが多いので聞いてから(2026-11-27。pace-runner.js の paceConfirmBrowserFallback)
    if (!paceConfirmBrowserFallback(why)) { paceWeightsMsg(`${why}。計算待ちに残しました(夜間に計算します)`, false); return; }
    const r = await runPaceQueueInBrowser((text) => { btn.textContent = `${text}(ブラウザ)`; });
    if (r.busy) { paceWeightsMsg("別の計算が動いています。終わってからもう一度押してください", false); return; }
    paceWeightsMsg(`${why}、このブラウザで計算しました(計算${r.done}件・手で決めた比率のため省略${r.skipped}件${r.failed ? `・失敗${r.failed}件(計算待ちに残しました)` : ""})`, !r.failed);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
    paceOwnRun = false;
    await loadPaceWeights();
  }
}

function setupPaceCompute() {
  const trackSel = document.getElementById("course-compute-track");
  if (trackSel && !trackSel.options.length) {
    trackSel.innerHTML = TRACK_DISPLAY_ORDER.map((t) => `<option value="${escapeAttr(t)}">${escapeHtml(t)}</option>`).join("");
  }
  document.getElementById("pace-queue-run-btn")?.addEventListener("click", (e) => runPaceQueue(e.currentTarget));
  document.getElementById("course-compute-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const dist = Number(document.getElementById("course-compute-distance").value);
    if (!(dist > 0)) return;
    const key = `${trackSel.value}|${document.getElementById("course-compute-type").value}|${dist}`;
    paceComputeAdmin("course", key, document.getElementById("course-compute-btn"));
  });
}

// ---- 重賞ごとの比率の一覧(2026-10-14: 1重賞1行の要約+タップで入力を開く。最初は前後2週間の重賞だけ〈2026-10-29。以前は今月・来月〉) ----
let paceWeightsList = null; // { items, std }(GET /api/admin/pace-weights の結果。絞り込みの変更では読み直さない)
const paceWeightsOpen = new Set(); // 開いている重賞のID(保存後の読み直しでも開いたままにする)

function paceWeightsVisibleItems() {
  const q = (document.getElementById("pace-weights-search")?.value || "").normalize("NFKC").trim().toLowerCase();
  const all = document.getElementById("pace-weights-all")?.checked;
  const items = paceWeightsList?.items || [];
  if (q) return items.filter((g) => String(g.name || "").normalize("NFKC").toLowerCase().includes(q));
  if (all) return items;
  // 今日(日本時間)の前後2週間に開催の重賞(2026-10-29 ユーザー要望。以前は今月・来月)。開催月日(MM-DD)は年をまたぐので
  // 去年・今年・来年の同じ月日のうち今日にいちばん近い日で比べる。開催月日が無い重賞は出さない(検索・すべて表示で出る)
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const y = Number(today.slice(0, 4));
  const t0 = Date.parse(today);
  return items.filter((g) => {
    const md = String(g.schedule_md || "");
    if (!/^\d{2}-\d{2}$/.test(md)) return false;
    return [y - 1, y, y + 1].some((yy) => Math.abs(Date.parse(`${yy}-${md}`) - t0) <= PACE_WEIGHTS_NEAR_DAYS * 86400000);
  });
}
const PACE_WEIGHTS_NEAR_DAYS = 14;

// 一覧の要約の行に出す最終更新日時(2026-10-14。開かなくても分かるように。比率の値は開いた中で見る)
function paceUpdatedDateHtml(w) {
  const text = formatDateTime(w?.updated_at);
  return text ? ` <span class="pace-w-item-date">更新 ${escapeHtml(text)}</span>` : "";
}

function renderPaceWeightsList() {
  const list = document.getElementById("pace-weights-list");
  const count = document.getElementById("pace-weights-count");
  if (!list || !paceWeightsList) return;
  const { items, std } = paceWeightsList;
  const shown = paceWeightsVisibleItems();
  const filtered = document.getElementById("pace-weights-search")?.value.trim() || document.getElementById("pace-weights-all")?.checked;
  if (count) count.textContent = `${shown.length}件${filtered ? "" : "(前後2週間)"} / 全${items.length}件`;
  if (!shown.length) {
    list.innerHTML = `<p class="ticket-sub">該当する重賞はありません</p>`;
    return;
  }
  const sourceText = (w) => (!w ? "標準" : w.source === "auto" ? "自動" : w.source === "none" ? "ペースのみ手動" : "手動");
  list.innerHTML = shown.map((g) => {
    const w = g.weights;
    const paces = PACE_W_TYPES.filter(([p]) => w?.by_pace?.[p]).map(([, label]) => label).join("・");
    const id = Number(g.graded_race_id);
    return `
      <details class="pace-w-item" data-id="${id}" ${paceWeightsOpen.has(id) ? "open" : ""}>
        <summary class="pace-w-summary-row">
          <span class="pace-w-summary-text">
            <span class="pace-w-item-name">${escapeHtml(g.schedule_md || "—")} ${escapeHtml(g.name)} <small>${escapeHtml(g.is_jump ? "J・" + g.grade : g.grade)}</small></span>
            <span class="pace-w-item-sub">${escapeHtml(sourceText(w))}${paces ? `(ペース別: ${escapeHtml(paces)})` : ""}${paceUpdatedDateHtml(w)}</span>
          </span>
          <!-- 開かずに計算し直せるよう、閉じた行にもボタンを置く(2026-10-16 ユーザー要望。コースの一覧と同じ) -->
          <button type="button" class="ghost-btn pace-w-row-auto pace-w-summary-btn" title="この重賞の過去10年から比率を計算して保存します">今すぐ計算</button>
        </summary>
        <div class="pace-w-item-body">
          ${paceWeightsLinesHtml(w, std)}
          ${paceWeightsLinesHtml(w, std, "partner")}
          ${paceAdjustLineHtml(w?.adjust || null, `g${id}`)}
          ${w?.source === "auto" ? `<p class="ticket-sub">${escapeHtml(paceAutoSummaryText(w.detail))}</p>` : ""}
          <div class="row-actions">
            <button type="button" class="ghost-btn pace-w-row-auto">今すぐ計算(過去10年)</button>
            ${w ? `<button type="button" class="icon-btn delete pace-w-row-clear" title="この重賞の比率を消す(次に開いたときに自動で選び直す)">×</button>` : ""}
          </div>
        </div>
      </details>`;
  }).join("");
  list.querySelectorAll(".pace-w-item").forEach((d) => d.addEventListener("toggle", () => {
    const id = Number(d.dataset.id);
    if (d.open) paceWeightsOpen.add(id);
    else paceWeightsOpen.delete(id);
  }));
  setupPaceWeightsLines(list);
  const itemOf = (btn) => btn.closest(".pace-w-item");
  // 閉じた行(summary)のボタンも同じ処理。押しても行は開閉しない(summary の既定の動きを止める)
  list.querySelectorAll(".pace-w-row-auto").forEach((btn) => btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    paceComputeAdmin("graded", itemOf(btn).dataset.id, btn);
  }));
  list.querySelectorAll(".pace-w-row-clear").forEach((btn) => btn.addEventListener("click", () => {
    if (!confirm("この重賞の比率を消しますか?(コース・標準の比率を使うようになります。次に出馬表を取り込んだ夜に計算し直します)")) return;
    paceWeightsRequest(`/api/admin/pace-weights?graded_race_id=${encodeURIComponent(itemOf(btn).dataset.id)}`, { method: "DELETE" }, "消しました");
  }));
}

// 「今すぐ計算」(2026-10-14。docs/design/screens.md「比率の計算(夜間・今すぐ計算)」): サーバーから採点を数レースずつ受け取り、
// このブラウザで比率を選んで(public/pace-search.js。夜間の定時実行と同じ計算)保存する。kind: "graded" | "course"
// btn: 進み具合を出すボタン(無ければ出さない)、opts.reload: 保存後に一覧を読み直すか。戻り値: 保存できたか
//(採点できる過去のレースが無いときも true〈計算待ちから外してよい〉)
// 2026-10-25: まずその1件を計算待ちに入れて GitHub Actions に頼む(pace-runner.js の runPaceViaGithub。計算待ちに他の条件があれば一緒に計算される)。
// 頼めない・1分たっても動き出さない・GitHub 側で失敗したときは、今までどおりこのブラウザで計算し(paceComputeAdminInBrowser)、計算待ちから外す
async function paceComputeAdmin(kind, key, btn, { reload = true } = {}) {
  if (paceComputeBlocked()) return false;
  paceOwnRun = true;
  try {
    return await paceComputeAdminRun(kind, key, btn, { reload });
  } finally {
    paceOwnRun = false;
  }
}

async function paceComputeAdminRun(kind, key, btn, { reload }) {
  const label = btn?.textContent;
  if (btn) btn.disabled = true;
  let g;
  try {
    g = await runPaceViaGithub({ kind, key }, (text) => { if (btn) btn.textContent = text; });
  } catch (e) {
    g = { via: "fallback", reason: e.message };
  }
  if (btn) { btn.disabled = false; btn.textContent = label; }
  if (g.via === "error") { paceWeightsMsg(`計算を頼めませんでした: ${g.message}`, false); return false; }
  if (g.via === "github" && g.ok) {
    paceWeightsMsg(`GitHub で計算して保存しました(計算待ち 残り${g.remaining}件)`, true);
    if (reload) await loadPaceWeights();
    return true;
  }
  const why = g.via === "github" ? `GitHub の計算が失敗したため(${g.conclusion})` : g.reason;
  // ブラウザでの計算は D1 の読み取りが多いので聞いてから(2026-11-27)。断ったら計算待ちに残す(夜間に計算する)
  if (!paceConfirmBrowserFallback(why)) {
    paceWeightsMsg(`${why}。計算待ちに残しました(夜間に計算します)`, false);
    if (reload) await loadPaceWeights();
    return false;
  }
  paceWeightsMsg(`${why}、このブラウザで計算します`, true);
  const ok = await paceComputeAdminInBrowser(kind, key, btn, { reload: false });
  if (ok) {
    // GitHub に頼む前に入れた計算待ちを外す(残すと夜間にもう一度計算する)
    await authedFetch(`/api/admin/pace-queue?kind=${encodeURIComponent(kind)}&key=${encodeURIComponent(key)}`, { method: "DELETE" }).catch(() => {});
  }
  if (reload) await loadPaceWeights();
  return ok;
}

// このブラウザで計算する(2026-10-14〜。2026-10-25 から GitHub に頼めないときだけ)。サーバーから採点を数レースずつ受け取り(Cloudflare で採点。
// 1回の CPU 時間が無料枠の上限を超えると止められ、paceFetchBacktestChunk がレース数を減らしてやり直す)
async function paceComputeAdminInBrowser(kind, key, btn, { reload = true } = {}) {
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = "採点中…"; }
  let ok = false;
  try {
    const { collectAndChoose } = await import("./pace-search.js");
    const { result, info } = await collectAndChoose((offset) => paceFetchBacktestChunk(kind, key, offset),
      (done, total) => { if (btn) btn.textContent = `採点中…(${done}/${total})`; });
    if (result.error) {
      paceWeightsMsg(`${info?.label || key}: ${result.error}`, false);
      ok = true;
    } else {
      const d = result.detail;
      const res = await authedFetch("/api/admin/pace-weights/auto-result", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, key, result }),
      });
      ok = res.ok;
      paceWeightsMsg(ok
        ? `${info?.label || key}: 計算して保存しました(${d.races}レース: 軸の3着以内${d.best.show}・1着${d.best.win}回 / 軸+相手に1着馬${d.partner.best.win}回)`
        : `${info?.label || key}: 保存できませんでした`, ok);
      if (ok && reload) await loadPaceWeights();
    }
  } catch (e) {
    paceWeightsMsg(`計算できませんでした: ${e.message}`, false);
  }
  if (btn) { btn.disabled = false; btn.textContent = label; }
  return ok;
}

// ---- コースごとの比率の一覧(2026-10-14。計算・保存したコースだけ。重賞の一覧と同じ形) ----
let courseWeightsList = null; // { courses, std }
const courseWeightsOpen = new Set();
const courseTracksOpen = new Set(); // 開いている競馬場(2026-11-04。最初は全部閉じる)

// 競馬場の並び(2026-11-04 ユーザー要望): 中央(utils.js の TRACK_DISPLAY_ORDER と同じ)→ 南関東(同じ)→ その他地方は北東から南西へ
// (緯度・経度を北東→南西の線に置いた順。北からの順とは園田・姫路だけ逆)。
// この並びはこの一覧だけ(ほかの画面は utils.js の東からの並びのまま)。一覧に無い競馬場は末尾に名前順
const COURSE_TRACK_ORDER = [
  ...TRACK_DISPLAY_ORDER.slice(0, 14), // 中央10場・南関東4場
  "帯広", "門別", "盛岡", "水沢", "金沢", "笠松", "名古屋", "園田", "姫路", "高知", "佐賀",
];
const COURSE_TYPE_ORDER = ["芝", "ダート", "障害"];
function courseTrackIndex(track) {
  const i = COURSE_TRACK_ORDER.indexOf(track);
  return i >= 0 ? i : COURSE_TRACK_ORDER.length;
}
function compareCourses(a, b) {
  const ct = (t) => { const i = COURSE_TYPE_ORDER.indexOf(t); return i >= 0 ? i : COURSE_TYPE_ORDER.length; };
  return courseTrackIndex(a.track) - courseTrackIndex(b.track) || String(a.track).localeCompare(String(b.track), "ja")
    || ct(a.course_type) - ct(b.course_type) || Number(a.distance) - Number(b.distance);
}

function renderCourseWeightsList() {
  const list = document.getElementById("course-weights-list");
  const count = document.getElementById("course-weights-count");
  if (!list || !courseWeightsList) return;
  const { courses, std } = courseWeightsList;
  const q = (document.getElementById("course-weights-search")?.value || "").normalize("NFKC").replace(/\s/g, "").toLowerCase();
  const labelOf = (c) => `${c.track} ${c.course_type}${c.distance}m`;
  const shown = (q ? courses.filter((c) => labelOf(c).replace(/\s/g, "").toLowerCase().includes(q)) : courses).slice().sort(compareCourses);
  if (count) count.textContent = `${shown.length}件 / 全${courses.length}件`;
  if (!shown.length) {
    list.innerHTML = courses.length ? `<p class="ticket-sub">該当するコースはありません</p>` : ""; // 説明文は2026-10-14に外した
    return;
  }
  // 競馬場ごとにまとめて開閉する(2026-11-04 ユーザー要望)。検索中は当たった競馬場を開いて出す
  const groups = [];
  for (const c of shown) {
    const last = groups[groups.length - 1];
    if (last && last.track === c.track) last.items.push(c);
    else groups.push({ track: c.track, items: [c] });
  }
  list.innerHTML = groups.map((g) => `
    <details class="course-w-track" data-track="${escapeAttr(g.track)}" ${q || courseTracksOpen.has(g.track) ? "open" : ""}>
      <summary class="course-w-track-summary">${escapeHtml(g.track || "競馬場不明")} <span class="pace-w-item-sub">${g.items.length}コース</span></summary>
      ${g.items.map(courseWeightsItemHtml).join("")}
    </details>`).join("");
  list.querySelectorAll(".course-w-track").forEach((d) => d.addEventListener("toggle", () => {
    if (q) return; // 検索で開いたものは覚えない
    if (d.open) courseTracksOpen.add(d.dataset.track);
    else courseTracksOpen.delete(d.dataset.track);
  }));

  function courseWeightsItemHtml(c) {
    const w = c.weights;
    return `
      <details class="pace-w-item" data-course-key="${escapeAttr(c.course_key)}" ${courseWeightsOpen.has(c.course_key) ? "open" : ""}>
        <summary class="pace-w-summary-row">
          <span class="pace-w-summary-text">
            <span class="pace-w-item-name">${escapeHtml(labelOf(c))}</span>
            <span class="pace-w-item-sub">${escapeHtml(w?.source === "auto" ? "自動" : w?.source === "none" ? "ペースのみ手動" : "手動")}${paceUpdatedDateHtml(w)}</span>
          </span>
          <!-- 開かずに計算し直せるよう、閉じた行にもボタンを置く(2026-10-16 ユーザー要望) -->
          <button type="button" class="ghost-btn course-w-auto pace-w-summary-btn" title="このコースの直近2年から比率を計算して保存します">今すぐ計算</button>
        </summary>
        <div class="pace-w-item-body">
          ${paceWeightsLinesHtml(w, std)}
          ${paceWeightsLinesHtml(w, std, "partner")}
          ${paceAdjustLineHtml(w?.adjust || null, `c${c.course_key}`)}
          ${w?.detail?.method === "backtest" ? `<p class="ticket-sub">${escapeHtml(paceAutoSummaryText(w.detail))}</p>` : ""}
          <div class="row-actions">
            <button type="button" class="ghost-btn course-w-auto">今すぐ計算(直近2年)</button>
            <button type="button" class="icon-btn delete course-w-clear" title="このコースの比率を消す">×</button>
          </div>
        </div>
      </details>`;
  }
  list.querySelectorAll(".pace-w-item").forEach((d) => d.addEventListener("toggle", () => {
    if (d.open) courseWeightsOpen.add(d.dataset.courseKey);
    else courseWeightsOpen.delete(d.dataset.courseKey);
  }));
  setupPaceWeightsLines(list);
  const keyOf = (btn) => btn.closest(".pace-w-item").dataset.courseKey;
  // 閉じた行(summary)のボタンも同じ処理。押しても行は開閉しない(summary の既定の動きを止める)
  list.querySelectorAll(".course-w-auto").forEach((btn) => btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    paceComputeAdmin("course", keyOf(btn), btn);
  }));
  list.querySelectorAll(".course-w-clear").forEach((btn) => btn.addEventListener("click", () => {
    if (!confirm("このコースの比率を消しますか?(標準の比率を使うようになります)")) return;
    paceWeightsRequest(`/api/admin/pace-weights?course_key=${encodeURIComponent(keyOf(btn))}`, { method: "DELETE" }, "消しました");
  }));
}

function setupPaceWeightsFilter() {
  document.getElementById("pace-weights-search")?.addEventListener("input", renderPaceWeightsList);
  document.getElementById("pace-weights-all")?.addEventListener("change", renderPaceWeightsList);
  document.getElementById("course-weights-search")?.addEventListener("input", renderCourseWeightsList);
}

async function onReady() {
  const denied = document.getElementById("admin-denied-notice");
  const content = document.getElementById("admin-content");
  if (!window.currentUser || !window.currentUser.isAdmin) {
    if (denied) denied.hidden = false;
    if (content) content.hidden = true;
    return;
  }
  if (denied) denied.hidden = true;
  if (content) content.hidden = false;
  setupJockeyAliasForm();
  setupJockeyAliasNormalizeButton();
  setupHorseAliasForm();
  setupHorseAliasNormalizeButton();
  setupApiTokenButtons();
  setupNetkeibaBookmarklet();
  setupD1UsageButton();
  setupServiceGuardForm();
  setupGradedRaceForm();
  setupGradedRacesImport();
  setupGradedCoverage();
  setupTrainerAliasForm();
  setupPaceWeightsFilter();
  setupPaceCompute();
  setupGuestIpForm();
  setupAdminTabs();
}
