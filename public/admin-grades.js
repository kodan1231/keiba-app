// 管理画面「重賞管理」タブ(2026-12-29 ユーザー要望「重賞管理の中で中央、地方、海外の重賞をすべてコントロールし、重賞の格付けも
// 中央、地方、海外でまとめてコントロールしたい」・仕様確認済み。docs/design/race-class.md「重賞の格付け」・docs/design/overseas-runs.md「海外の重賞の一覧」)。
// - 節「重賞管理」: 中央・地方・海外の重賞の一覧を1つの表で(オンオフで出し分け。同じ日に、最初の中央・地方・海外のタブの切り替えから変えた)
// - 節「重賞の格付け」: 中央・地方・海外の格の段を1つの表で(functions/api/admin/grade-levels.js)
const gradeLevelsState = { data: null, polling: false, status: "" };
// 2026-12-29 ユーザー要望で短く(「(国内G1より上)」は書かない。リステッド → L)
const OVS_GRADE_LABEL = { "G1+": "G1+", G1: "G1", G2: "G2", G3: "G3", L: "L", OP: "オープン" };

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

// 地方の級の段 → いちばん近い中央の条件戦の名前(中央の行は空)
function condLevelName(k, levels) {
  const v = levels?.[k];
  if (!Number.isFinite(v) || k.startsWith("jra:")) return ""; // 中央の行は出さない
  const names = [["jra:maiden", "未勝利"], ["jra:1win", "1勝"], ["jra:2win", "2勝"], ["jra:3win", "3勝"]].map(([c, n]) => [levels[c], n]);
  names.push([gradeLevelsState.data?.jra?.levels?.OP, "OP"]);
  const near = names.filter(([l]) => Number.isFinite(l)).sort((a, b) => Math.abs(a[0] - v) - Math.abs(b[0] - v))[0];
  if (!near) return "";
  const diff = v - near[0];
  return `中央の${near[1]}${Math.abs(diff) < 0.25 ? "くらい" : diff > 0 ? "より少し上" : "より下"}`;
}

function renderGradeLevelsAdmin() {
  const box = document.getElementById("grade-levels-admin");
  const d = gradeLevelsState.data;
  if (!box || !d) return;
  const fmt = (v) => (Number.isFinite(v) ? Number(v).toFixed(1) : "—");
  const minN = d.min_n || 30;
  const rowsOf = (sys, title) => {
    const g = d[sys];
    return g.grades.map(([k, label], i) => {
      const m = g.manual?.[k];
      const used = g.levels?.[k];
      const a = g.auto?.[k] || {};
      const anchor = sys === "jra" && (k === "OP" || k === "G1"); // 物差しの両端(自動でも OP 4・G1 8 に固定)
      const autoOk = a.n >= minN && Number.isFinite(a.level);
      const src = Number.isFinite(m) ? "手動" : anchor ? "基準" : autoOk ? "自動" : "既定";
      return `<tr data-gl-sys="${sys}" data-gl-grade="${escapeAttr(k)}"${i === 0 ? ' class="grade-levels-first"' : ""}>
        ${i === 0 ? `<th rowspan="${g.grades.length}" scope="rowgroup">${escapeHtml(title)}</th>` : ""}
        <td>${escapeHtml(label)}</td>
        <td>${fmt(g.defaults?.[k])}</td>
        <td>${anchor ? `${fmt(g.defaults?.[k])} <small class="ticket-sub">固定</small>` : fmt(a.level)}</td>
        <td>${a.n || 0}組${a.n && a.n < minN ? ' <small class="ticket-sub">(少ない)</small>' : ""}</td>
        <td><input type="number" class="gl-manual" min="0" max="12" step="0.1" value="${Number.isFinite(m) ? m : ""}" placeholder="自動"></td>
        <td><b>${fmt(used)}</b> <small class="ticket-sub">${src}・${escapeHtml(gradeLevelName(used))}</small></td>
      </tr>`;
    }).join("");
  };
  // 条件戦の格付け(中央の条件戦と地方の A・B・C級の対照表。2026-12-30 ユーザー要望・仕様確認済み。functions/api/_lib/class-levels.js)
  const condRows = (d.cond?.groups || []).map((g) => g.grades.map(([k, label], i) => {
    const c = d.cond;
    const m = c.manual?.[k];
    const a = c.auto?.[k] || {};
    const src = Number.isFinite(m) ? "手動" : a.n >= c.min_n && Number.isFinite(a.level) ? "自動" : "既定";
    return `<tr data-gl-sys="cond" data-gl-grade="${escapeAttr(k)}"${i === 0 ? ' class="grade-levels-first"' : ""}>
      ${i === 0 ? `<th rowspan="${g.grades.length}" scope="rowgroup">${escapeHtml(g.title)}</th>` : ""}
      <td>${escapeHtml(label)}</td><td>${fmt(c.defaults?.[k])}</td><td>${fmt(a.level)}</td>
      <td>${a.n || 0}頭${a.n && a.n < c.min_n ? ' <small class="ticket-sub">(少ない)</small>' : ""}</td>
      <td><input type="number" class="gl-manual" min="-3" max="8" step="0.1" value="${Number.isFinite(m) ? m : ""}" placeholder="自動"></td>
      <td><b>${fmt(c.levels?.[k])}</b> <small class="ticket-sub">${[src, escapeHtml(condLevelName(k, c.levels))].filter(Boolean).join("・")}</small></td></tr>`;
  }).join("")).join("");
  const info = d.auto_info;
  const when = info?.computed_at ? String(info.computed_at).slice(0, 16).replace("T", " ") : "";
  box.innerHTML = `
    <p class="ticket-sub">予想人気・仮想着順の式で、各レースの格を<b>どのくらいの格として見るか</b>(クラスの段)を決めます。段は1違うと中央の G2 と G1 の差です。馬柱の昇級・降級の印は変えません。<br>
      <b>自動の段</b>: 同じ馬が続けて(180日以内)別の格を走ったときの着順の差から、中央・地方・海外の格を1つの物差しで推し量ります(中央の OP を 4・G1 を 8 に固定。障害・牝馬限定は使わない)。
      毎晩の計算と「自動で計算し直す」で作り直します。組が${minN}に届かない格は既定の段を使います(海外は日本の馬の走だけなので少なめ)。<br>
      <b>使う段</b> = 手動 → 自動 → 既定。手動の欄が空欄なら自動に戻ります。中央を手動で直すと、地方・海外の自動・既定の段も直した中央に合わせて動きます。<br>
      ${info?.v === 2 && when ? `自動の計算: ${escapeHtml(when)}(${escapeHtml(info.from || "")}〜${escapeHtml(info.to || "")}・${info.pairs ?? 0}組)` : info && when ? `自動の計算: ${escapeHtml(when)}(地方だけの古い計算。「自動で計算し直す」で中央・海外も作ります)` : "自動の段はまだ計算していません。"}</p>
    <div class="table-wrap"><table class="stats-table grade-levels-table">
      <thead><tr><th></th><th>格</th><th>既定</th><th>自動の段</th><th>組</th><th>手動</th><th>使う段</th></tr></thead>
      <tbody>${rowsOf("jra", "中央")}${rowsOf("nar", "地方")}${rowsOf("ovs", "海外")}</tbody></table></div>
    <h3>条件戦の格付け(中央と地方の対照表)</h3>
    <p class="ticket-sub">上と同じ物差し(中央の OP が4)で、中央の条件戦と地方の A・B・C級を並べます。段が同じなら同じくらいの格です。中央から地方へ来た馬の「降級」を、予想人気・仮想着順と「前走中央の加点」に効かせます。馬柱の印は変えません。<br>
      <b>自動の段</b>: 複数の格を走った馬の全部の着順から、馬の力と格の高さを同時に推し量ります。その馬が${d.cond?.min_n || 30}頭に届かない格は既定の段です。上の級が下の級を下回らないようにならします。2歳・3歳の限定戦など級の無いレースとばんえいは対象外です。</p>
    <div class="table-wrap"><table class="stats-table grade-levels-table">
      <thead><tr><th></th><th>格</th><th>既定</th><th>自動の段</th><th>馬</th><th>手動</th><th>使う段</th></tr></thead>
      <tbody>${condRows}</tbody></table></div>
    <div class="overseas-actions">
      <button type="button" class="stamp-btn" id="grade-levels-save">格付けを保存</button>
      <button type="button" class="ghost-btn" id="grade-levels-auto"${gradeLevelsState.polling ? " disabled" : ""}>自動で計算し直す</button>
    </div>
    <p id="grade-levels-message" class="submit-message" aria-live="polite">${escapeHtml(gradeLevelsState.status || "")}</p>`;
  box.querySelector("#grade-levels-save").addEventListener("click", saveGradeLevelsFromForm);
  box.querySelector("#grade-levels-auto").addEventListener("click", recomputeGradeLevels);
}

// 「自動で計算し直す」(2026-12-29 ユーザー要望): GitHub Actions の格付けだけの回(/api/admin/pace-dispatch の job=grades)を頼み、
// 自動の計算の日時が変わるまで20秒おきに読み直す(最大10分。読むのは app_settings の数行)
async function recomputeGradeLevels() {
  if (gradeLevelsState.polling) return;
  const setStatus = (t) => {
    gradeLevelsState.status = t;
    const m = document.getElementById("grade-levels-message");
    if (m) m.textContent = t;
  };
  const before = gradeLevelsState.data?.auto_info?.computed_at || null;
  gradeLevelsState.polling = true;
  document.getElementById("grade-levels-auto")?.setAttribute("disabled", "");
  try {
    setStatus("計算を頼んでいます…");
    const res = await authedFetch("/api/admin/pace-dispatch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ job: "grades" }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    if (!d.dispatched) throw new Error(d.reason || "計算を頼めませんでした");
    const started = Date.now();
    while (Date.now() - started < 10 * 60 * 1000) {
      setStatus(`計算しています…(${Math.round((Date.now() - started) / 1000)}秒。数分かかります。この画面を閉じても計算は続きます)`);
      await new Promise((r) => setTimeout(r, 20000));
      const r2 = await authedFetch("/api/admin/grade-levels");
      const d2 = await r2.json().catch(() => null);
      if (r2.ok && d2 && (d2.auto_info?.computed_at || null) !== before) {
        gradeLevelsState.data = d2;
        gradeLevelsState.polling = false;
        gradeLevelsState.status = "自動の段を計算し直しました。各レースの点数を次に計算するときから効きます(予想人気・仮想着順の式は次の夜間の計算・今すぐ計算で作り直します)。";
        renderGradeLevelsAdmin();
        return;
      }
    }
    setStatus("10分たっても終わりませんでした。しばらくしてから画面を読み込み直してください(GitHub Actions の pace-nightly の実行を確かめてください)。");
  } catch (e) {
    setStatus(`計算し直せませんでした: ${e.message}`);
  } finally {
    gradeLevelsState.polling = false;
    document.getElementById("grade-levels-auto")?.removeAttribute("disabled");
  }
}

async function saveGradeLevelsFromForm() {
  const body = { jra: {}, nar: {}, ovs: {}, cond: {} };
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
    loadJraTransferAdmin(); // 段の差が変わる(2026-12-30)
    document.getElementById("grade-levels-message").textContent = "保存しました。各レースの点数を次に計算するときから効きます(予想人気・仮想着順の式は次の夜間の計算・今すぐ計算で作り直します)。";
  } catch (e) {
    msg.textContent = `保存できませんでした: ${e.message}`;
  }
}

// ---- 前走中央の加点(2026-12-30 ユーザー要望・仕様確認済み。functions/api/admin/jra-transfer.js) ----
let jraTransferData = null;
async function loadJraTransferAdmin() {
  const box = document.getElementById("jra-transfer-admin");
  if (!box) return;
  if (!jraTransferData) box.innerHTML = '<p class="ticket-sub">読み込み中…</p>';
  try {
    const res = await authedFetch("/api/admin/jra-transfer");
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    jraTransferData = d;
  } catch (e) {
    box.innerHTML = `<p class="error-text">読み込めませんでした: ${escapeHtml(e.message)}</p>`;
    return;
  }
  renderJraTransferAdmin();
}

function renderJraTransferAdmin() {
  const box = document.getElementById("jra-transfer-admin");
  const d = jraTransferData;
  if (!box || !d) return;
  const pt = (a, b) => (!Number.isFinite(a) ? "—" : a === b ? `${a}` : `軸${a}・相手${b}`);
  const pct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "—");
  const SRC = { manual: "手動", auto: "自動", default: "段の差から" };
  const rows = d.targets.map(([t, title]) => d.prevs.map(([p, label], i) => {
    const k = `${t}|${p}`;
    const g = d.auto?.groups?.[k] || {};
    const m = d.manual?.points?.[k];
    const u = d.used[k];
    const cut = Number.isFinite(g.raw_axis) && (g.raw_axis < 0 || g.raw_partner < 0) ? ` <small class="ticket-sub" title="計算ではマイナスだったので0にした(軸${g.raw_axis}・相手${g.raw_partner})">計算値 ${pt(g.raw_axis, g.raw_partner)}</small>` : "";
    return `<tr data-jt-key="${escapeAttr(k)}"${i === 0 ? ' class="grade-levels-first"' : ""}>
      ${i === 0 ? `<th rowspan="${d.prevs.length}" scope="rowgroup">${escapeHtml(title)}</th>` : ""}
      <td>${escapeHtml(label)}</td><td>${Number.isFinite(d.steps[k]) ? d.steps[k] : "—"}</td>
      <td>${g.n || 0}頭${g.n && g.n < d.min_n ? ' <small class="ticket-sub">(少ない)</small>' : ""}</td>
      <td>${pct(g.act)} / ${pct(g.exp)}</td><td>${pt(g.axis, g.partner)}${cut}</td>
      <td><input type="number" class="gl-manual" min="0" max="${d.manual_max}" step="0.1" value="${Number.isFinite(m) ? m : ""}" placeholder="自動"></td>
      <td><b>${pt(u.axis, u.partner)}</b> <small class="ticket-sub">${SRC[u.src]}</small></td></tr>`;
  }).join("")).join("");
  const a = d.auto;
  const when = a?.computed_at ? String(a.computed_at).slice(0, 16).replace("T", " ") : "";
  box.innerHTML = `
    <p class="ticket-sub">地方のレースで、<b>前走が中央だった馬</b>の軸指数・相手指数に足す点です(着順は問いません。大敗でも足します)。今回が重賞・オープンのレース、前走が障害のとき、ばんえいは対象外です。<br>
      <b>自動の点</b>: 過去の地方のレースを加点なしの指数で採点し、指数が同じ馬よりどれだけよく3着以内に来たかを「指数で何点分か」に直します(0〜10点)。${d.min_n}頭に届かない組は「1段下がるごとの点」× 段の差、級なしの組は0点です。毎晩の計算で作り直し、差が0.5点未満なら前の点のままにします。<br>
      <b>使う点</b> = 手動の点(倍率は掛けない)→ 自動の点 × 全体の倍率。<br>
      ${a ? `自動の計算: ${escapeHtml(when)}(${escapeHtml(a.from)}〜${escapeHtml(a.to)}・地方 ${a.races}レース・前走中央 ${a.horses}頭)${a.ok ? `・1段下がるごとに 軸${a.per_step.axis}点・相手${a.per_step.partner}点` : "・材料が足りないため、1段につき2点(上限6点)を使っています"}` : "自動の点はまだ計算していません。1段につき2点(上限6点)を使っています。次の夜間の計算・今すぐ計算で作ります。"}</p>
    <p><label>全体の倍率 <input type="number" id="jra-transfer-rate" class="jra-transfer-rate" min="0" max="${d.rate_max}" step="0.1" value="${d.manual?.rate ?? 1}"></label> <small class="ticket-sub">0 にすると、手動の点を入れた組のほかは加点なし</small></p>
    <div class="table-wrap"><table class="stats-table grade-levels-table">
      <thead><tr><th>今回の級</th><th>前走(中央)</th><th>何段下がるか</th><th>馬</th><th>3着内率 実際 / 見込み</th><th>自動の点</th><th>手動の点</th><th>使う点</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <div class="overseas-actions"><button type="button" class="stamp-btn" id="jra-transfer-save">加点を保存</button></div>
    <p id="jra-transfer-message" class="submit-message" aria-live="polite"></p>`;
  box.querySelector("#jra-transfer-save").addEventListener("click", saveJraTransferFromForm);
}

async function saveJraTransferFromForm() {
  const points = {};
  document.querySelectorAll("#jra-transfer-admin tr[data-jt-key]").forEach((tr) => {
    const v = tr.querySelector(".gl-manual").value.trim();
    if (v !== "") points[tr.dataset.jtKey] = v;
  });
  const msg = document.getElementById("jra-transfer-message");
  msg.textContent = "保存中…";
  try {
    jraTransferData = await postGradedJson("/api/admin/jra-transfer", "POST", { rate: document.getElementById("jra-transfer-rate").value.trim(), points });
    renderJraTransferAdmin();
    document.getElementById("jra-transfer-message").textContent = "保存しました。各レースの点数を次に計算するときから効きます(最大2分ほど遅れます)。";
  } catch (e) {
    msg.textContent = `保存できませんでした: ${e.message}`;
  }
}

// ---- 重賞の一覧(中央・地方・海外を1つの表で。2026-12-29 ユーザー要望「タブで分けるのではなく、オンオフで1つの表に」・仕様確認済み) ----
// 中央: GET/POST/PUT/DELETE /api/admin/graded-races(表 graded_races。admin-pace.js の loadGradedRaces が読む)
// 地方: GET/POST /api/admin/nar-grades の rows(app_settings nar_graded_races)
// 海外: GET/POST /api/admin/overseas-graded-races(app_settings overseas_graded_races。入れ済みの海外のレースも返す)
const GRADED_SYS = [["jra", "中央"], ["nar", "地方"], ["ovs", "海外"]];
const GRADED_SHOW_KEY = "adminGradedShow";
const gradedListState = {
  jra: undefined, nar: undefined, narGrades: [], narSaved: true, ovs: undefined, ovsRaces: [], ovsTracks: [],
  show: { jra: true, nar: true, ovs: true }, q: "", editing: null, formSys: "jra",
};
try {
  const s = JSON.parse(localStorage.getItem(GRADED_SHOW_KEY) || "null");
  if (s && typeof s === "object") for (const [k] of GRADED_SYS) if (typeof s[k] === "boolean") gradedListState.show[k] = s[k];
} catch { /* 読めなければ全部オン */ }

async function loadNarGradedList() {
  try {
    const res = await authedFetch("/api/admin/nar-grades");
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    Object.assign(gradedListState, { nar: d.rows || [], narGrades: d.grades || [], narSaved: Boolean(d.saved) });
  } catch (e) {
    console.error("nar graded list load failed", e);
    gradedListState.nar = null;
  }
  renderGradedList();
}

async function loadOvsGradedAdmin() {
  try {
    const res = await authedFetch("/api/admin/overseas-graded-races");
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    Object.assign(gradedListState, { ovs: d.rows || [], ovsRaces: d.races || [], ovsTracks: d.tracks || [] });
  } catch (e) {
    console.error("overseas graded list load failed", e);
    gradedListState.ovs = null;
  }
  renderGradedList();
}

// 海外の一覧の格(サーバーの overseasListGradeOf と同じ当て方。海外の成績の入力欄で格を先に選ぶのにも使う。admin-overseas.js)
const ovsNameKey = (s) => String(s ?? "").normalize("NFKC").replace(/\s/g, "").replace(/^第\d+回/, "").replace(/競走$/, "");
const ovsTrackKey = (s) => String(s ?? "").normalize("NFKC").replace(/\s+/g, "").replace(/\(/g, "（").replace(/\)/g, "）");
function ovsListRowOf(race) {
  const nk = ovsNameKey(race?.race_name);
  if (!nk) return -1;
  const year = Number(String(race.race_date || "").slice(0, 4));
  const track = ovsTrackKey(race.track);
  return (gradedListState.ovs || []).findIndex((r) => (!r.track || r.track === track) && (r.from == null || year >= r.from) && (r.to == null || year <= r.to) && nk.includes(ovsNameKey(r.name)));
}
function ovsListGradeOf(race) {
  const i = ovsListRowOf(race);
  return i >= 0 ? gradedListState.ovs[i].grade : null;
}

const gradeLabelOf = (sys, g) => (sys === "nar" ? Object.fromEntries(gradedListState.narGrades)[g] : sys === "ovs" ? OVS_GRADE_LABEL[g] : null) || g || "—";
const gradeOptionsOf = (sys) => (sys === "jra" ? [["G1", "G1"], ["G2", "G2"], ["G3", "G3"]] : sys === "nar" ? gradedListState.narGrades : Object.entries(OVS_GRADE_LABEL));
const yearsText = (r) => (r.from == null && r.to == null ? "全部の年" : `${r.from ?? ""}〜${r.to ?? ""}`);

// 表の行 [{ sys, key, track, name, grade, when, extra, src }](key: 中央は id、地方・海外は rows の番号)
function gradedListRows() {
  const st = gradedListState;
  const out = [];
  for (const g of st.jra || []) {
    out.push({ sys: "jra", key: g.id, track: g.track || "", name: g.name, grade: g.grade, sortKey: g.schedule_md || "99-99",
      when: `${g.schedule_md || "—"}${g.is_jump ? " 障害" : ""}`, extra: [g.course_type, g.distance ? `${g.distance}m` : null, g.age_condition].filter(Boolean).join(" / "), src: g });
  }
  (st.nar || []).forEach((r, i) => out.push({ sys: "nar", key: i, track: r.track || "(どこでも)", name: r.name, grade: r.grade, sortKey: `${r.track}|${r.name}`, when: yearsText(r), extra: "", src: r }));
  const raceCount = new Map();
  for (const x of st.ovsRaces) { const i = ovsListRowOf(x); if (i >= 0) raceCount.set(i, (raceCount.get(i) || 0) + 1); }
  (st.ovs || []).forEach((r, i) => out.push({ sys: "ovs", key: i, track: r.track || "(どこでも)", name: r.name, grade: r.grade, sortKey: `${r.track}|${r.name}`,
    when: yearsText(r), extra: `入れ済み ${raceCount.get(i) || 0}レース`, src: r }));
  return out;
}

function renderGradedList() {
  const box = document.getElementById("graded-list-admin");
  if (!box) return;
  const st = gradedListState;
  // 中央を消したら、中央だけの部品(重賞一覧PDF・過去10年の登録状況)も隠す
  document.querySelectorAll("[data-graded-jra-only]").forEach((el) => { el.hidden = !st.show.jra; });
  const q = st.q.normalize("NFKC").replace(/\s/g, "");
  const all = gradedListRows();
  const sysOrder = { jra: 0, nar: 1, ovs: 2 };
  const rows = all.filter((r) => st.show[r.sys] && (!q || `${r.track}${r.name}`.normalize("NFKC").replace(/\s/g, "").includes(q)))
    .sort((a, b) => sysOrder[a.sys] - sysOrder[b.sys] || a.sortKey.localeCompare(b.sortKey, "ja"));
  const sysName = Object.fromEntries(GRADED_SYS);
  const count = (sys) => all.filter((r) => r.sys === sys).length;
  const failed = GRADED_SYS.filter(([k]) => st[k] === null).map(([, n]) => n);
  const loading = GRADED_SYS.some(([k]) => st[k] === undefined);
  // 一覧に無い入れ済みの海外のレース(名前ごとにまとめる)
  const unlisted = new Map();
  for (const r of st.ovsRaces) {
    if (ovsListRowOf(r) >= 0) continue;
    const k = `${r.track}|${r.race_name}`;
    if (!unlisted.has(k)) unlisted.set(k, { ...r, n: 0 });
    unlisted.get(k).n++;
  }
  const focusSearch = document.activeElement?.id === "graded-list-q";
  const typed = readGradedForm(box); // 描き直しても入力中の欄は残す
  box.innerHTML = `
    <div class="form-row graded-list-controls">
      <span class="region-filter graded-show-filter">${GRADED_SYS.map(([k, n]) => `<label class="region-filter-item"><input type="checkbox" data-graded-show="${k}"${st.show[k] ? " checked" : ""}>${n} ${st[k] ? count(k) : "-"}</label>`).join("")}</span>
      <input type="search" id="graded-list-q" placeholder="レース名・競馬場で検索" value="${escapeAttr(st.q)}" autocomplete="off">
      <span class="ticket-sub">${rows.length}件${loading ? "(読み込み中…)" : ""}</span>
    </div>
    ${failed.length ? `<p class="error-text">${escapeHtml(failed.join("・"))}の一覧を読めませんでした。</p>` : ""}
    <p class="ticket-sub">中央は重賞(G1〜G3)のレース名の一覧(集計画面の「重賞のみ」・重賞の格)。地方・海外は、どのレースがどの格かの一覧で、レース名は「含む」で当てます(「第N回」「競走」は無視。
      地方は「トライアル」の付くレースは当てない)。競馬場が空欄ならどこでも、年が空欄なら全部の年です。地方の条件・レース名に Jpn・G・S1 等の語があればそちらが先。
      海外は、保存すると入れ済みの海外のレースの格も一覧に合わせて直し、「海外の成績」で1走を入れるとき一覧の格を使います。格の段は下の「重賞の格付け」で決めます。
      ${st.nar && !st.narSaved ? "<br>地方の一覧は<b>まだ保存していません</b>(今は既定の一覧〈東京大賞典・Jpn1〉を使っています)。" : ""}</p>
    <div class="table-wrap"><table class="stats-table graded-list-table">
      <thead><tr><th>区分</th><th>競馬場</th><th>レース名</th><th>格</th><th>開催月日・年</th><th>参考</th><th></th></tr></thead>
      <tbody>${rows.map((r) => `<tr data-g-sys="${r.sys}" data-g-key="${escapeAttr(String(r.key))}" class="graded-list-${r.sys}">
        <td>${escapeHtml(sysName[r.sys])}</td><td>${r.sys === "ovs" ? overseasTrackHtml(r.track) : escapeHtml(r.track)}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(gradeLabelOf(r.sys, r.grade))}</td>
        <td>${escapeHtml(r.when)}</td><td class="ticket-sub">${escapeHtml(r.extra || "")}</td>
        <td><div class="row-actions"><button type="button" class="ghost-btn graded-list-edit">直す</button> <button type="button" class="icon-btn delete graded-list-del" title="消す">×</button></div></td>
      </tr>`).join("") || `<tr><td colspan="7" class="ticket-sub">${loading ? "読み込み中…" : "ありません"}</td></tr>`}</tbody></table></div>
    ${st.show.ovs && unlisted.size ? `<details class="admin-collapsible"><summary>海外: 一覧に無い入れ済みのレース <span class="admin-collapsible-count">${unlisted.size}件</span></summary>
      <p class="ticket-sub">「海外の成績」で入れたレースのうち、一覧に当たらないもの(入れたときの格を使っています)。「一覧に足す」で今の格のまま入力欄に写します。</p>
      <div class="table-wrap"><table class="stats-table"><thead><tr><th>競馬場</th><th>レース名</th><th>今の格</th><th>最後の日付</th><th></th></tr></thead>
      <tbody>${[...unlisted.values()].map((r) => `<tr data-ovs-track="${escapeAttr(r.track)}" data-ovs-name="${escapeAttr(r.race_name)}" data-ovs-grade="${escapeAttr(r.grade || "G1")}">
        <td>${overseasTrackHtml(r.track)}</td><td>${escapeHtml(r.race_name)}${r.n > 1 ? ` <small class="ticket-sub">(${r.n}回)</small>` : ""}</td><td>${escapeHtml(gradeLabelOf("ovs", r.grade))}</td><td>${escapeHtml(r.race_date || "")}</td>
        <td><button type="button" class="ghost-btn ovs-g-copy">一覧に足す</button></td></tr>`).join("")}</tbody></table></div></details>` : ""}
    <h3 class="stats-subheading" id="graded-form-title">一覧に足す</h3>
    <div class="overseas-form graded-form">
      <label class="overseas-field"><span>区分<span class="overseas-req">*</span></span><select id="graded-f-sys">${GRADED_SYS.map(([k, n]) => `<option value="${k}">${n}</option>`).join("")}</select></label>
      <label class="overseas-field" data-gf="nar ovs"><span>競馬場</span><input type="text" id="graded-f-track" placeholder="空欄ならどこでも" list="graded-f-track-list" autocomplete="off"></label>
      <label class="overseas-field"><span>レース名<span class="overseas-req">*</span></span><input type="text" id="graded-f-name" placeholder="レース名"></label>
      <label class="overseas-field"><span>格<span class="overseas-req">*</span></span><select id="graded-f-grade"></select></label>
      <label class="overseas-field" data-gf="jra"><span>開催月日</span><input type="text" id="graded-f-schedule" placeholder="12-28" inputmode="numeric"></label>
      <label class="overseas-field graded-form-check" data-gf="jra"><span>障害重賞</span><input type="checkbox" id="graded-f-jump"></label>
      <label class="overseas-field" data-gf="nar ovs"><span>何年から</span><input type="number" id="graded-f-from" min="1990" max="2100"></label>
      <label class="overseas-field" data-gf="nar ovs"><span>何年まで</span><input type="number" id="graded-f-to" min="1990" max="2100"></label>
    </div>
    <div class="overseas-actions">
      <button type="button" class="stamp-btn" id="graded-f-save">保存</button>
      <button type="button" class="ghost-btn" id="graded-f-cancel" hidden>直すのをやめる</button>
    </div>
    <p id="graded-f-message" class="submit-message" aria-live="polite"></p>
    <datalist id="graded-f-track-list"></datalist>`;

  box.querySelectorAll("[data-graded-show]").forEach((c) => c.addEventListener("change", () => {
    st.show[c.dataset.gradedShow] = c.checked;
    try { localStorage.setItem(GRADED_SHOW_KEY, JSON.stringify(st.show)); } catch { /* 覚えられなくても切り替えはできる */ }
    renderGradedList();
  }));
  const qEl = box.querySelector("#graded-list-q");
  qEl.addEventListener("input", () => { st.q = qEl.value; renderGradedList(); });
  if (focusSearch) { qEl.focus(); qEl.setSelectionRange(qEl.value.length, qEl.value.length); }
  box.querySelector("#graded-f-sys").addEventListener("change", (e) => setGradedFormSys(e.target.value));
  box.querySelector("#graded-f-save").addEventListener("click", saveGradedFromForm);
  box.querySelector("#graded-f-cancel").addEventListener("click", () => setGradedEditing(null));
  box.querySelectorAll(".graded-list-edit").forEach((b) => b.addEventListener("click", () => {
    const tr = b.closest("tr");
    setGradedEditing({ sys: tr.dataset.gSys, key: tr.dataset.gKey });
  }));
  box.querySelectorAll(".graded-list-del").forEach((b) => b.addEventListener("click", () => {
    const tr = b.closest("tr");
    deleteGradedRow(tr.dataset.gSys, tr.dataset.gKey);
  }));
  box.querySelectorAll(".ovs-g-copy").forEach((b) => b.addEventListener("click", () => {
    const tr = b.closest("tr");
    setGradedEditing(null);
    setGradedFormSys("ovs");
    box.querySelector("#graded-f-track").value = tr.dataset.ovsTrack || "";
    box.querySelector("#graded-f-name").value = tr.dataset.ovsName || "";
    box.querySelector("#graded-f-grade").value = tr.dataset.ovsGrade || "G1";
    box.querySelector("#graded-form-title").scrollIntoView?.({ behavior: "smooth", block: "start" });
  }));
  setGradedEditing(st.editing, { scroll: false });
  if (typed && !st.editing) writeGradedForm(box, typed);
}

function readGradedForm(box) {
  const v = (id) => box.querySelector(id);
  if (!v("#graded-f-name")) return null;
  return { sys: v("#graded-f-sys").value, track: v("#graded-f-track").value, name: v("#graded-f-name").value, grade: v("#graded-f-grade").value,
    schedule: v("#graded-f-schedule").value, jump: v("#graded-f-jump").checked, from: v("#graded-f-from").value, to: v("#graded-f-to").value };
}
function writeGradedForm(box, f) {
  const v = (id) => box.querySelector(id);
  setGradedFormSys(f.sys);
  v("#graded-f-track").value = f.track;
  v("#graded-f-name").value = f.name;
  if ([...v("#graded-f-grade").options].some((o) => o.value === f.grade)) v("#graded-f-grade").value = f.grade;
  v("#graded-f-schedule").value = f.schedule;
  v("#graded-f-jump").checked = f.jump;
  v("#graded-f-from").value = f.from;
  v("#graded-f-to").value = f.to;
}

// 入力欄の区分(区分ごとに出す欄と格の選択肢を変える)
function setGradedFormSys(sys) {
  const box = document.getElementById("graded-list-admin");
  gradedListState.formSys = sys;
  box.querySelector("#graded-f-sys").value = sys;
  box.querySelectorAll("[data-gf]").forEach((el) => { el.hidden = !el.dataset.gf.split(" ").includes(sys); });
  const sel = box.querySelector("#graded-f-grade");
  const prev = sel.value;
  sel.innerHTML = gradeOptionsOf(sys).map(([k, n]) => `<option value="${escapeAttr(k)}">${escapeHtml(n)}</option>`).join("");
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  else sel.value = sys === "nar" ? "Jpn3" : "G1";
  const tracks = sys === "ovs" ? gradedListState.ovsTracks : [...new Set((gradedListState.nar || []).map((r) => r.track).filter(Boolean))].sort();
  box.querySelector("#graded-f-track-list").innerHTML = tracks.map((t) => `<option value="${escapeAttr(t)}"></option>`).join("");
  box.querySelector("#graded-f-track").placeholder = sys === "ovs" ? "メイダン（UAE）・空欄ならどこでも" : "空欄ならどこでも";
  box.querySelector("#graded-f-name").placeholder = sys === "jra" ? "紫苑S" : sys === "nar" ? "東京大賞典" : "ドバイワールドカップ";
}

const gradedSrcOf = (ed) => {
  if (!ed) return null;
  const st = gradedListState;
  if (ed.sys === "jra") return (st.jra || []).find((g) => String(g.id) === String(ed.key)) || null;
  return (st[ed.sys] || [])[Number(ed.key)] || null;
};

function setGradedEditing(ed, { scroll = true } = {}) {
  const box = document.getElementById("graded-list-admin");
  if (!box) return;
  const v = (id) => box.querySelector(id);
  const src = gradedSrcOf(ed);
  gradedListState.editing = src ? ed : null;
  setGradedFormSys(src ? ed.sys : gradedListState.formSys);
  v("#graded-f-sys").disabled = Boolean(src); // 直している途中は区分を変えない(別の一覧へは移せない)
  v("#graded-form-title").textContent = src ? `直す: ${src.name}` : "一覧に足す";
  v("#graded-f-cancel").hidden = !src;
  const r = src || {};
  v("#graded-f-track").value = ed?.sys === "jra" ? "" : r.track || "";
  v("#graded-f-name").value = r.name || "";
  if (src) v("#graded-f-grade").value = r.grade;
  v("#graded-f-schedule").value = r.schedule_md || "";
  v("#graded-f-jump").checked = Boolean(r.is_jump);
  v("#graded-f-from").value = r.from ?? "";
  v("#graded-f-to").value = r.to ?? "";
  if (src && scroll) v("#graded-form-title").scrollIntoView?.({ behavior: "smooth", block: "start" });
}

function gradedMsg(text) {
  const m = document.getElementById("graded-f-message");
  if (m) m.textContent = text;
}

async function postGradedJson(url, method, body) {
  const res = await authedFetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
  return d;
}

// 地方・海外の一覧を丸ごと保存する
async function saveGradedRows(sys, rows) {
  const st = gradedListState;
  if (sys === "nar") {
    const d = await postGradedJson("/api/admin/nar-grades", "POST", { rows });
    Object.assign(st, { nar: d.rows || rows, narSaved: true });
    return "";
  }
  const d = await postGradedJson("/api/admin/overseas-graded-races", "POST", { rows });
  Object.assign(st, { ovs: d.rows || rows, ovsRaces: d.races || st.ovsRaces });
  if (d.updated && typeof refreshOverseasRuns === "function" && document.getElementById("overseas-list")) refreshOverseasRuns();
  return d.updated ? `入れ済みの海外のレース ${d.updated}件の格を一覧に合わせて直しました。` : "";
}

async function saveGradedFromForm() {
  const box = document.getElementById("graded-list-admin");
  const st = gradedListState;
  const ed = st.editing;
  const sys = ed ? ed.sys : st.formSys;
  const val = (id) => box.querySelector(id).value.trim();
  const name = val("#graded-f-name");
  if (!name) { gradedMsg("レース名を入れてください"); return; }
  const btn = box.querySelector("#graded-f-save");
  btn.disabled = true;
  gradedMsg("保存中…");
  try {
    let note = "";
    if (sys === "jra") {
      const src = ed ? gradedSrcOf(ed) : null;
      // 参考情報(競馬場・コース・距離・年齢条件。重賞一覧PDFで入る)は入力欄に無いので、直すときはそのまま送り返す(PUT は全部を上書きするため)
      const ref = src ? { track: src.track, course_type: src.course_type, distance: src.distance, age_condition: src.age_condition } : {};
      const body = { name, grade: val("#graded-f-grade"), is_jump: box.querySelector("#graded-f-jump").checked, schedule_md: val("#graded-f-schedule"), ...ref };
      if (src) await postGradedJson(`/api/admin/graded-races/${encodeURIComponent(src.id)}`, "PUT", body);
      else await postGradedJson("/api/admin/graded-races", "POST", body);
    } else {
      const row = { track: val("#graded-f-track"), name, grade: val("#graded-f-grade"), from: val("#graded-f-from"), to: val("#graded-f-to") };
      const rows = (st[sys] || []).slice();
      if (ed) rows[Number(ed.key)] = row;
      else rows.push(row);
      note = await saveGradedRows(sys, rows);
    }
    st.editing = null;
    if (sys === "jra") await loadGradedRaces(); // 描き直す
    else renderGradedList();
    setGradedEditing(null);
    gradedMsg(`「${name}」を保存しました。${note}${sys === "jra" ? "" : "各レースの点数を次に計算するときから効きます。"}`);
  } catch (e) {
    gradedMsg(`保存できませんでした: ${e.message}`);
  } finally {
    const b2 = document.getElementById("graded-f-save");
    if (b2) b2.disabled = false;
  }
}

async function deleteGradedRow(sys, key) {
  const st = gradedListState;
  const src = gradedSrcOf({ sys, key });
  if (!src) return;
  const extra = sys === "ovs" ? "(入れ済みのレースの格はそのまま残ります)" : "";
  if (!confirm(`「${src.name}」を${Object.fromEntries(GRADED_SYS)[sys]}の一覧から消しますか?${extra}`)) return;
  try {
    if (sys === "jra") {
      await postGradedJson(`/api/admin/graded-races/${encodeURIComponent(src.id)}`, "DELETE");
      if (st.editing?.sys === "jra" && String(st.editing.key) === String(key)) st.editing = null;
      await loadGradedRaces();
    } else {
      // 直している途中の行が前に詰まるので、直すのはやめる
      if (st.editing?.sys === sys) st.editing = null;
      await saveGradedRows(sys, (st[sys] || []).filter((_, i) => i !== Number(key)));
      renderGradedList();
    }
    gradedMsg(`「${src.name}」を消しました。`);
  } catch (e) {
    gradedMsg(`消せませんでした: ${e.message}`);
  }
}
