// 管理画面「重賞管理」タブ(〜2026-12-28 は「競馬場」タブ): 海外の成績(2026-12-28 ユーザー要望・仕様確認済み。docs/design/overseas-runs.md。
// サーバーは functions/api/admin/overseas-runs.js、本体は functions/api/_lib/overseas-runs.js)。
// 馬ごとに海外の1走を手で入れる。入れた走は国内のレースと同じく総合推奨馬・予想人気・仮想着順・馬柱の材料になる(補正タイムには使わない)。
const overseasState = { runs: [], tracks: [], grades: ["G1+", "G1", "G2", "G3", "L", "OP"], horse: "", editing: null };

async function loadOverseasAdmin() {
  const box = document.getElementById("overseas-admin");
  if (!box) return;
  if (!box.dataset.ready) renderOverseasForm();
  await refreshOverseasRuns();
}

async function refreshOverseasRuns() {
  const list = document.getElementById("overseas-list");
  if (!list) return;
  list.innerHTML = '<p class="ticket-sub">読み込み中…</p>';
  try {
    const q = overseasState.horse ? `?horse=${encodeURIComponent(overseasState.horse)}` : "";
    const res = await authedFetch(`/api/admin/overseas-runs${q}`);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    overseasState.runs = d.runs || [];
    overseasState.tracks = d.tracks || [];
    if (Array.isArray(d.grades) && d.grades.length) overseasState.grades = d.grades;
  } catch (e) {
    list.innerHTML = `<p class="error-text">読み込めませんでした: ${escapeHtml(e.message)}</p>`;
    return;
  }
  const dl = document.getElementById("overseas-track-list");
  if (dl) dl.innerHTML = overseasState.tracks.map((t) => `<option value="${escapeAttr(t)}"></option>`).join("");
  renderOverseasList();
}

const OV_FIELDS = [
  // [name, label, type, required, attrs]
  ["horse_name", "馬名", "text", true, 'list="overseas-horse-list" autocomplete="off"'],
  ["race_date", "日付", "date", true, ""],
  ["track", "競馬場(国)", "text", true, 'list="overseas-track-list" placeholder="メイダン（UAE）" autocomplete="off"'],
  ["race_name", "レース名", "text", true, 'placeholder="ドバイワールドカップ"'],
  ["grade", "格", "select-grade", true, ""],
  ["course_type", "芝ダ", "select-ct", true, ""],
  ["distance", "距離(m)", "number", true, 'min="800" max="5000" step="100"'],
  ["field_size", "頭数", "number", true, 'min="1" max="40"'],
  ["finish_position", "着順", "number", true, 'min="1" max="40"'],
  ["track_condition", "馬場", "select-cond", false, ""],
  ["win_popularity", "人気", "number", false, 'min="1" max="40"'],
  ["horse_number", "馬番", "number", false, 'min="1" max="40"'],
  ["jockey", "騎手", "text", false, ""],
  ["weight_carried", "斤量", "number", false, 'min="40" max="75" step="0.5"'],
  ["sex_age", "性齢", "text", false, 'placeholder="牡4"'],
  ["time_text", "タイム", "text", false, 'placeholder="2:01.5"'],
  ["win_time_text", "勝ちタイム", "text", false, 'placeholder="負けた走だけ"'],
  ["margin", "着差", "text", false, 'placeholder="クビ"'],
  ["final_furlong_time", "上り3F", "number", false, 'min="20" max="60" step="0.1"'],
  ["corner_positions", "通過順", "text", false, 'placeholder="3-3-2-1"'],
];

function renderOverseasForm() {
  const box = document.getElementById("overseas-admin");
  box.dataset.ready = "1";
  const input = ([name, label, type, req, attrs]) => {
    const star = req ? '<span class="overseas-req">*</span>' : "";
    let control;
    if (type === "select-grade") control = `<select data-ov="${name}">${overseasState.grades.map((g) => `<option value="${g}">${g === "G1+" ? "G1+(国内G1より上)" : g}</option>`).join("")}</select>`;
    else if (type === "select-ct") control = `<select data-ov="${name}"><option value="芝">芝</option><option value="ダート">ダート</option></select>`;
    else if (type === "select-cond") control = `<select data-ov="${name}"><option value="">-</option><option>良</option><option>稍重</option><option>重</option><option>不良</option></select>`;
    else control = `<input type="${type}" data-ov="${name}" ${attrs}>`;
    return `<label class="overseas-field overseas-field-${name}"><span>${escapeHtml(label)}${star}</span>${control}</label>`;
  };
  box.innerHTML = `
    <div class="overseas-search">
      <label>馬名で絞る <input type="search" id="overseas-horse-filter" placeholder="空欄なら全部" autocomplete="off"></label>
      <button type="button" class="ghost-btn" id="overseas-filter-btn">表示</button>
    </div>
    <div id="overseas-list"></div>
    <h3 class="stats-subheading" id="overseas-form-title">海外の1走を入れる</h3>
    <div class="overseas-form">${OV_FIELDS.map(input).join("")}</div>
    <p class="ticket-sub"><span class="overseas-req">*</span> は必須。同じ日・同じ競馬場・同じレース名なら、ほかの馬と同じレースにまとめます。空欄の項目は国内でデータが欠けた走と同じ扱いです。</p>
    <div class="overseas-actions">
      <button type="button" class="stamp-btn" id="overseas-save-btn">保存</button>
      <button type="button" class="ghost-btn" id="overseas-cancel-btn" hidden>直すのをやめる</button>
    </div>
    <p id="overseas-message" class="submit-message" aria-live="polite"></p>
    <datalist id="overseas-track-list"></datalist>
    <datalist id="overseas-horse-list"></datalist>`;
  const filter = box.querySelector("#overseas-horse-filter");
  const apply = () => { overseasState.horse = filter.value.trim(); refreshOverseasRuns(); };
  box.querySelector("#overseas-filter-btn").addEventListener("click", apply);
  filter.addEventListener("keydown", (e) => { if (e.key === "Enter") apply(); });
  box.querySelector("#overseas-save-btn").addEventListener("click", saveOverseasRunFromForm);
  box.querySelector("#overseas-cancel-btn").addEventListener("click", () => setOverseasEditing(null));
  // 海外の重賞の一覧(2026-12-29。admin-grades.js の ovsListGradeOf)に当たるレースなら、格を一覧の格にする(保存のときもサーバーが一覧の格を使う)
  const pickListGrade = () => {
    if (typeof ovsListGradeOf !== "function") return;
    const v = (n) => box.querySelector(`[data-ov="${n}"]`)?.value || "";
    const g = ovsListGradeOf({ race_name: v("race_name"), track: v("track"), race_date: v("race_date") });
    if (g) box.querySelector('[data-ov="grade"]').value = g;
  };
  for (const n of ["race_name", "track", "race_date"]) box.querySelector(`[data-ov="${n}"]`)?.addEventListener("change", pickListGrade);
}

function ovGradeOf(r) {
  return r.grade || "";
}

function renderOverseasList() {
  const list = document.getElementById("overseas-list");
  if (!list) return;
  const runs = overseasState.runs;
  const hl = document.getElementById("overseas-horse-list");
  if (hl) hl.innerHTML = [...new Set(runs.map((r) => r.horse_name))].map((n) => `<option value="${escapeAttr(n)}"></option>`).join("");
  if (!runs.length) {
    list.innerHTML = `<p class="ticket-sub">${overseasState.horse ? `「${escapeHtml(overseasState.horse)}」の海外の成績はまだありません。` : "まだ入れた海外の成績はありません。"}</p>`;
    return;
  }
  list.innerHTML = `<div class="table-wrap"><table class="stats-table overseas-table">
    <thead><tr><th>日付</th><th>馬名</th><th>競馬場</th><th>レース</th><th>コース</th><th>着順</th><th>人気</th><th>騎手</th><th>タイム</th><th></th></tr></thead>
    <tbody>${runs.map((r) => `<tr data-ov-id="${r.id}">
      <td>${escapeHtml(r.race_date || "")}</td>
      <td>${escapeHtml(r.horse_name || "")}</td>
      <td>${escapeHtml(r.track || "")}</td>
      <td>${escapeHtml(r.race_name || "")} <small class="ticket-sub">${escapeHtml(ovGradeOf(r))}</small></td>
      <td>${escapeHtml(r.course_type || "")}${r.distance || ""}${r.track_condition ? ` ${escapeHtml(r.track_condition)}` : ""}</td>
      <td>${r.finish_position ?? "-"}/${r.field_size ?? "-"}頭</td>
      <td>${r.win_popularity ?? "-"}</td>
      <td>${escapeHtml(r.jockey || "")}</td>
      <td>${escapeHtml(r.time_text || "")}</td>
      <td><button type="button" class="ghost-btn overseas-edit-btn">直す</button> <button type="button" class="ghost-btn overseas-del-btn">消す</button></td>
    </tr>`).join("")}</tbody></table></div>`;
  list.querySelectorAll(".overseas-edit-btn").forEach((b) => b.addEventListener("click", () => {
    const id = Number(b.closest("tr").dataset.ovId);
    setOverseasEditing(overseasState.runs.find((r) => Number(r.id) === id) || null);
  }));
  list.querySelectorAll(".overseas-del-btn").forEach((b) => b.addEventListener("click", () => deleteOverseasRunById(Number(b.closest("tr").dataset.ovId))));
}

function setOverseasEditing(run) {
  overseasState.editing = run ? Number(run.id) : null;
  const box = document.getElementById("overseas-admin");
  box.querySelector("#overseas-form-title").textContent = run ? `直す: ${run.horse_name} ${run.race_date} ${run.race_name}` : "海外の1走を入れる";
  box.querySelector("#overseas-cancel-btn").hidden = !run;
  for (const [name] of OV_FIELDS) {
    const el = box.querySelector(`[data-ov="${name}"]`);
    if (!el) continue;
    const v = run ? run[name] : null;
    if (el.tagName === "SELECT") el.value = v ?? (name === "grade" ? "G1" : name === "course_type" ? "芝" : "");
    else el.value = v ?? "";
  }
  if (run) box.querySelector("#overseas-form-title").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function saveOverseasRunFromForm() {
  const box = document.getElementById("overseas-admin");
  const msg = box.querySelector("#overseas-message");
  const payload = {};
  for (const [name] of OV_FIELDS) payload[name] = box.querySelector(`[data-ov="${name}"]`)?.value ?? "";
  if (overseasState.editing) payload.id = overseasState.editing;
  const btn = box.querySelector("#overseas-save-btn");
  btn.disabled = true;
  msg.textContent = "保存中…";
  try {
    const res = await authedFetch("/api/admin/overseas-runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    msg.textContent = `${payload.horse_name} の ${payload.race_date} ${payload.race_name} を保存しました${d.list_grade ? `(格は海外の重賞の一覧の ${d.grade})` : ""}(予想登録画面には数分で反映)。`;
    // 同じ馬の続きを入れやすいよう、馬名だけ残して欄を空にする
    const keepHorse = payload.horse_name;
    setOverseasEditing(null);
    box.querySelector('[data-ov="horse_name"]').value = keepHorse;
    await refreshOverseasRuns();
  } catch (e) {
    msg.textContent = `保存できませんでした: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

async function deleteOverseasRunById(id) {
  const run = overseasState.runs.find((r) => Number(r.id) === id);
  if (!run || !confirm(`${run.horse_name} の ${run.race_date} ${run.race_name} を消しますか?`)) return;
  const msg = document.getElementById("overseas-message");
  try {
    const res = await authedFetch(`/api/admin/overseas-runs?id=${id}`, { method: "DELETE" });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    if (msg) msg.textContent = `${run.horse_name} の ${run.race_date} ${run.race_name} を消しました。`;
    if (overseasState.editing === id) setOverseasEditing(null);
    await refreshOverseasRuns();
  } catch (e) {
    if (msg) msg.textContent = `消せませんでした: ${e.message}`;
  }
}
