// 管理画面「重賞管理」タブ(2026-12-29 ユーザー要望「重賞管理の中で中央、地方、海外の重賞をすべてコントロールし、重賞の格付けも
// 中央、地方、海外でまとめてコントロールしたい」・仕様確認済み。docs/design/race-class.md「重賞の格付け」・docs/design/overseas-runs.md「海外の重賞の一覧」)。
// - 節「重賞管理」の 中央・地方・海外 の切り替え(中央は admin-pace.js の重賞管理、地方は admin-nar-grades.js、海外はこのファイル)
// - 節「重賞の格付け」: 中央・地方・海外の格の段を1つの表で(functions/api/admin/grade-levels.js)
// - 海外の重賞の一覧(functions/api/admin/overseas-graded-races.js)
const gradeLevelsState = { data: null };
const ovsGradedState = { rows: [], races: [], grades: ["G1+", "G1", "G2", "G3", "L", "OP"], tracks: [], editing: null };
const OVS_GRADE_LABEL = { "G1+": "G1+(国内G1より上)", G1: "G1", G2: "G2", G3: "G3", L: "リステッド", OP: "オープン" };

// ---- 中央・地方・海外の切り替え ----
function setupGradeSysTabs() {
  const btns = document.querySelectorAll("[data-grade-sys-btn]");
  if (!btns.length || btns[0].dataset.ready) return [];
  const show = (sys) => {
    btns.forEach((b) => {
      const on = b.dataset.gradeSysBtn === sys;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll("[data-grade-sys]").forEach((d) => { d.hidden = d.dataset.gradeSys !== sys; });
  };
  btns.forEach((b) => {
    b.dataset.ready = "1";
    b.addEventListener("click", () => show(b.dataset.gradeSysBtn));
  });
  return [];
}

// ---- 重賞の格付け(格の段の表) ----
async function loadGradeLevelsAdmin() {
  const box = document.getElementById("grade-levels-admin");
  if (!box) return;
  box.innerHTML = '<p class="ticket-sub">読み込み中…</p>';
  try {
    const res = await authedFetch("/api/admin/grade-levels");
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    gradeLevelsState.data = d;
  } catch (e) {
    box.innerHTML = `<p class="error-text">読み込めませんでした: ${escapeHtml(e.message)}</p>`;
    return;
  }
  renderGradeLevelsAdmin();
}

// 段 v を、今の中央の段・海外の G1+ と比べた言葉にする
function gradeLevelName(v) {
  const d = gradeLevelsState.data;
  if (!Number.isFinite(v) || !d) return "";
  const j = d.jra.levels;
  const names = [[d.ovs.levels["G1+"], "海外G1+"], [j.G1, "中央G1"], [j.G2, "中央G2"], [j.G3, "中央G3"], [j.L, "L"], [j.OP, "OP"], [3, "3勝"]]
    .filter(([l]) => Number.isFinite(l)).sort((a, b) => b[0] - a[0]);
  const exact = names.find(([l]) => Math.abs(v - l) < 0.05);
  if (exact) return exact[1];
  const lo = names.find(([l]) => l < v);
  const hi = [...names].reverse().find(([l]) => l > v);
  return hi && lo ? `${lo[1]}と${hi[1]}の間` : lo ? `${lo[1]}より上` : hi ? `${hi[1]}より下` : "";
}

function renderGradeLevelsAdmin() {
  const box = document.getElementById("grade-levels-admin");
  const d = gradeLevelsState.data;
  if (!box || !d) return;
  const fmt = (v) => (Number.isFinite(v) ? Number(v).toFixed(1) : "—");
  const rowsOf = (sys, title) => {
    const g = d[sys];
    return g.grades.map(([k, label], i) => {
      const m = g.manual?.[k];
      const used = g.levels?.[k];
      let src = "既定";
      let autoCells = '<td class="ticket-sub">—</td><td class="ticket-sub">—</td>';
      if (sys === "nar") {
        const a = g.auto?.auto?.[k] || {};
        if (!Number.isFinite(m) && a.n >= g.min_n && Number.isFinite(a.level)) src = "自動";
        autoCells = `<td>${fmt(a.level)}</td><td>${a.n || 0}頭${a.n && a.n < g.min_n ? ' <small class="ticket-sub">(少ない)</small>' : ""}</td>`;
      }
      if (Number.isFinite(m)) src = "手動";
      return `<tr data-gl-sys="${sys}" data-gl-grade="${escapeAttr(k)}"${i === 0 ? ' class="grade-levels-first"' : ""}>
        ${i === 0 ? `<th rowspan="${g.grades.length}" scope="rowgroup">${escapeHtml(title)}</th>` : ""}
        <td>${escapeHtml(label)}</td>
        <td>${fmt(g.defaults?.[k])}</td>
        ${autoCells}
        <td><input type="number" class="gl-manual" min="0" max="12" step="0.1" value="${Number.isFinite(m) ? m : ""}" placeholder="${sys === "nar" ? "自動" : "既定"}"></td>
        <td><b>${fmt(used)}</b> <small class="ticket-sub">${src}・${escapeHtml(gradeLevelName(used))}</small></td>
      </tr>`;
    }).join("");
  };
  const auto = d.nar.auto;
  const JRA_STEP_NAME = { 4: "OP", 5: "L", 6: "G3", 7: "G2", 8: "G1" };
  const jraText = Object.entries(auto?.jra || {}).sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([l, v]) => `${JRA_STEP_NAME[l] || l} ${Number(v.score).toFixed(3)}(${v.n}頭)`).join(" / ");
  box.innerHTML = `
    <p class="ticket-sub">予想人気・仮想着順の式で、各レースの格を<b>どのくらいの格として見るか</b>(クラスの段)を決めます。段は1違うと中央の G2 と G1 の差です。馬柱の昇級・降級の印は変えません。
      手動の欄に入れるとその段を使い、空欄なら既定(地方は自動)に戻ります。<br>
      ・中央: 既定は OP 4・L 5・G3 6・G2 7・G1 8。<b>中央を直すと、地方の自動・既定の段と海外の既定の段も、直した中央に合わせて動きます</b>(地方の自動の段は中央の重賞での成績から測るため)。<br>
      ・地方: 夜間の計算が「地方の重賞で3着以内だった馬が、次に180日以内に走った中央のダートのオープン以上で何着だったか」を中央の OP〜G1 と比べて自動で決めます(馬が${d.nar.min_n}頭に届かない格は既定)。
      ${auto?.computed_at ? `自動の計算: ${escapeHtml(String(auto.computed_at).slice(0, 16).replace("T", " "))}(${escapeHtml(auto.from || "")}〜${escapeHtml(auto.to || "")}の次走)。` : "自動の段はまだ計算していません。"}<br>
      ・海外: 既定は中央と同じ段、G1+ は中央の G1 の2段上。</p>
    <div class="table-wrap"><table class="stats-table grade-levels-table">
      <thead><tr><th></th><th>格</th><th>既定</th><th>自動の段</th><th>馬</th><th>手動</th><th>使う段</th></tr></thead>
      <tbody>${rowsOf("jra", "中央")}${rowsOf("nar", "地方")}${rowsOf("ovs", "海外")}</tbody></table></div>
    ${jraText ? `<p class="ticket-sub">地方の自動の段で比べた中央の次走の点(1着 1・最下位 0 の平均。中央の既定の物差しの段): ${escapeHtml(jraText)}</p>` : ""}
    <div class="overseas-actions"><button type="button" class="stamp-btn" id="grade-levels-save">格付けを保存</button></div>
    <p id="grade-levels-message" class="submit-message" aria-live="polite"></p>`;
  box.querySelector("#grade-levels-save").addEventListener("click", saveGradeLevelsFromForm);
}

async function saveGradeLevelsFromForm() {
  const body = { jra: {}, nar: {}, ovs: {} };
  document.querySelectorAll("#grade-levels-admin tr[data-gl-sys]").forEach((tr) => {
    body[tr.dataset.glSys][tr.dataset.glGrade] = tr.querySelector(".gl-manual").value.trim();
  });
  const msg = document.getElementById("grade-levels-message");
  msg.textContent = "保存中…";
  try {
    const res = await authedFetch("/api/admin/grade-levels", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    gradeLevelsState.data = d;
    renderGradeLevelsAdmin();
    document.getElementById("grade-levels-message").textContent = "保存しました。各レースの点数を次に計算するときから効きます(予想人気・仮想着順の式は次の夜間の計算・今すぐ計算で作り直します)。";
  } catch (e) {
    msg.textContent = `保存できませんでした: ${e.message}`;
  }
}

// ---- 海外の重賞の一覧 ----
async function loadOvsGradedAdmin() {
  const box = document.getElementById("ovs-graded-admin");
  if (!box) return;
  box.innerHTML = '<p class="ticket-sub">読み込み中…</p>';
  try {
    const res = await authedFetch("/api/admin/overseas-graded-races");
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    Object.assign(ovsGradedState, { rows: d.rows || [], races: d.races || [], tracks: d.tracks || [] });
    if (Array.isArray(d.grades) && d.grades.length) ovsGradedState.grades = d.grades;
  } catch (e) {
    box.innerHTML = `<p class="error-text">読み込めませんでした: ${escapeHtml(e.message)}</p>`;
    return;
  }
  renderOvsGradedAdmin();
}

// 一覧の格(サーバーの overseasListGradeOf と同じ当て方。海外の成績の入力欄で格を先に選ぶのに使う)
const ovsNameKey = (s) => String(s ?? "").normalize("NFKC").replace(/\s/g, "").replace(/^第\d+回/, "").replace(/競走$/, "");
const ovsTrackKey = (s) => String(s ?? "").normalize("NFKC").replace(/\s+/g, "").replace(/\(/g, "（").replace(/\)/g, "）");
function ovsListGradeOf(race) {
  const nk = ovsNameKey(race?.race_name);
  if (!nk) return null;
  const year = Number(String(race.race_date || "").slice(0, 4));
  const track = ovsTrackKey(race.track);
  for (const r of ovsGradedState.rows) {
    if (r.track && r.track !== track) continue;
    if (r.from != null && year < r.from) continue;
    if (r.to != null && year > r.to) continue;
    if (nk.includes(ovsNameKey(r.name))) return r.grade;
  }
  return null;
}

function renderOvsGradedAdmin() {
  const box = document.getElementById("ovs-graded-admin");
  if (!box) return;
  const st = ovsGradedState;
  const label = (g) => OVS_GRADE_LABEL[g] || g || "—";
  // 入れ済みの海外のレースで一覧に当たらないもの(名前ごとにまとめる)
  const unlisted = new Map();
  for (const r of st.races) {
    if (r.list_grade) continue;
    const k = `${r.track}|${r.race_name}`;
    if (!unlisted.has(k)) unlisted.set(k, { ...r, n: 0 });
    unlisted.get(k).n++;
  }
  box.innerHTML = `
    <p class="ticket-sub">海外のレースの格を、レース名ごとに決めます。「海外の成績」で1走を入れるとき、この一覧に当たればこの格を使います。
      一覧を保存すると、もう入れた海外のレースの格も一覧に合わせて直します。G1+(国内G1より上)にするレースもここで決めます。
      レース名は「含む」で当てます(「第N回」「競走」は無視)。競馬場が空欄ならどこでも、年が空欄なら全部の年です。格の段は下の「重賞の格付け」で決めます。</p>
    <div class="table-wrap"><table class="stats-table ovs-graded-table">
      <thead><tr><th>競馬場</th><th>レース名</th><th>格</th><th>何年から</th><th>何年まで</th><th>入れ済み</th><th></th></tr></thead>
      <tbody>${st.rows.map((r, i) => {
        const n = st.races.filter((x) => ovsListGradeOf(x) && ovsNameKey(x.race_name).includes(ovsNameKey(r.name)) && (!r.track || ovsTrackKey(x.track) === r.track)).length;
        return `<tr data-ovs-i="${i}">
          <td>${escapeHtml(r.track || "(どこでも)")}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(label(r.grade))}</td>
          <td>${r.from ?? ""}</td><td>${r.to ?? ""}</td><td>${n}レース</td>
          <td><button type="button" class="ghost-btn ovs-g-edit">直す</button> <button type="button" class="ghost-btn ovs-g-del">消す</button></td></tr>`;
      }).join("") || '<tr><td colspan="7" class="ticket-sub">まだありません</td></tr>'}</tbody></table></div>
    ${unlisted.size ? `<details class="admin-collapsible"><summary>一覧に無い入れ済みのレース <span class="admin-collapsible-count">${unlisted.size}件</span></summary>
      <p class="ticket-sub">「海外の成績」で入れたレースのうち、一覧に当たらないもの(入れたときの格を使っています)。「一覧に足す」で今の格のまま入力欄に写します。</p>
      <div class="table-wrap"><table class="stats-table"><thead><tr><th>競馬場</th><th>レース名</th><th>今の格</th><th>最後の日付</th><th></th></tr></thead>
      <tbody>${[...unlisted.values()].map((r) => `<tr data-ovs-track="${escapeAttr(r.track)}" data-ovs-name="${escapeAttr(r.race_name)}" data-ovs-grade="${escapeAttr(r.grade || "G1")}">
        <td>${escapeHtml(r.track)}</td><td>${escapeHtml(r.race_name)}${r.n > 1 ? ` <small class="ticket-sub">(${r.n}回)</small>` : ""}</td><td>${escapeHtml(label(r.grade))}</td><td>${escapeHtml(r.race_date || "")}</td>
        <td><button type="button" class="ghost-btn ovs-g-copy">一覧に足す</button></td></tr>`).join("")}</tbody></table></div></details>` : ""}
    <h3 class="stats-subheading" id="ovs-g-form-title">一覧に足す</h3>
    <div class="overseas-form">
      <label class="overseas-field"><span>競馬場(国)</span><input type="text" id="ovs-g-track" placeholder="空欄ならどこでも" list="ovs-g-track-list" autocomplete="off"></label>
      <label class="overseas-field"><span>レース名<span class="overseas-req">*</span></span><input type="text" id="ovs-g-name" placeholder="ドバイワールドカップ"></label>
      <label class="overseas-field"><span>格<span class="overseas-req">*</span></span><select id="ovs-g-grade">${st.grades.map((g) => `<option value="${escapeAttr(g)}">${escapeHtml(label(g))}</option>`).join("")}</select></label>
      <label class="overseas-field"><span>何年から</span><input type="number" id="ovs-g-from" min="1990" max="2100"></label>
      <label class="overseas-field"><span>何年まで</span><input type="number" id="ovs-g-to" min="1990" max="2100"></label>
    </div>
    <div class="overseas-actions">
      <button type="button" class="stamp-btn" id="ovs-g-save">一覧を保存</button>
      <button type="button" class="ghost-btn" id="ovs-g-cancel" hidden>直すのをやめる</button>
    </div>
    <p id="ovs-g-message" class="submit-message" aria-live="polite"></p>
    <datalist id="ovs-g-track-list">${st.tracks.map((t) => `<option value="${escapeAttr(t)}"></option>`).join("")}</datalist>`;
  box.querySelector("#ovs-g-save").addEventListener("click", saveOvsGradedFromForm);
  box.querySelector("#ovs-g-cancel").addEventListener("click", () => setOvsGradedEditing(null));
  box.querySelectorAll(".ovs-g-edit").forEach((b) => b.addEventListener("click", () => setOvsGradedEditing(Number(b.closest("tr").dataset.ovsI))));
  box.querySelectorAll(".ovs-g-del").forEach((b) => b.addEventListener("click", () => deleteOvsGradedRow(Number(b.closest("tr").dataset.ovsI))));
  box.querySelectorAll(".ovs-g-copy").forEach((b) => b.addEventListener("click", () => {
    const tr = b.closest("tr");
    setOvsGradedEditing(null);
    box.querySelector("#ovs-g-track").value = tr.dataset.ovsTrack || "";
    box.querySelector("#ovs-g-name").value = tr.dataset.ovsName || "";
    box.querySelector("#ovs-g-grade").value = tr.dataset.ovsGrade || "G1";
    box.querySelector("#ovs-g-form-title").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  setOvsGradedEditing(null);
}

function setOvsGradedEditing(i) {
  const box = document.getElementById("ovs-graded-admin");
  const r = Number.isInteger(i) ? ovsGradedState.rows[i] : null;
  ovsGradedState.editing = r ? i : null;
  box.querySelector("#ovs-g-form-title").textContent = r ? `直す: ${r.name}` : "一覧に足す";
  box.querySelector("#ovs-g-cancel").hidden = !r;
  box.querySelector("#ovs-g-track").value = r?.track || "";
  box.querySelector("#ovs-g-name").value = r?.name || "";
  box.querySelector("#ovs-g-grade").value = r?.grade || "G1";
  box.querySelector("#ovs-g-from").value = r?.from ?? "";
  box.querySelector("#ovs-g-to").value = r?.to ?? "";
  if (r) box.querySelector("#ovs-g-form-title").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function postOvsGradedRows(rows) {
  const msg = document.getElementById("ovs-g-message");
  if (msg) msg.textContent = "保存中…";
  try {
    const res = await authedFetch("/api/admin/overseas-graded-races", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    Object.assign(ovsGradedState, { rows: d.rows || rows, races: d.races || ovsGradedState.races });
    renderOvsGradedAdmin();
    const m2 = document.getElementById("ovs-g-message");
    if (m2) m2.textContent = `保存しました。${d.updated ? `入れ済みの海外のレース ${d.updated}件の格を一覧に合わせて直しました。` : ""}各レースの点数を次に計算するときから効きます。`;
    if (d.updated && typeof refreshOverseasRuns === "function" && document.getElementById("overseas-list")) refreshOverseasRuns();
  } catch (e) {
    if (msg) msg.textContent = `保存できませんでした: ${e.message}`;
  }
}

function saveOvsGradedFromForm() {
  const box = document.getElementById("ovs-graded-admin");
  const row = {
    track: box.querySelector("#ovs-g-track").value.trim(),
    name: box.querySelector("#ovs-g-name").value.trim(),
    grade: box.querySelector("#ovs-g-grade").value,
    from: box.querySelector("#ovs-g-from").value.trim(),
    to: box.querySelector("#ovs-g-to").value.trim(),
  };
  if (!row.name) {
    document.getElementById("ovs-g-message").textContent = "レース名を入れてください";
    return;
  }
  const rows = ovsGradedState.rows.slice();
  if (Number.isInteger(ovsGradedState.editing)) rows[ovsGradedState.editing] = row;
  else rows.push(row);
  postOvsGradedRows(rows);
}

function deleteOvsGradedRow(i) {
  const r = ovsGradedState.rows[i];
  if (!r || !confirm(`「${r.name}」を一覧から消しますか?(入れ済みのレースの格はそのまま残ります)`)) return;
  postOvsGradedRows(ovsGradedState.rows.filter((_, k) => k !== i));
}
