// 管理画面「競馬場」タブ: コースの傾向(2026-12-25 ユーザー要望・仕様確認済み。docs/design/screens.md「コースの傾向」。
// サーバーは functions/api/admin/course-bias.js、数え方は functions/api/_lib/course-bias.js)。
// 夜間の計算が直近2年の結果から数えた傾向(脚質 前/後ろ+強さ・有利な馬番+強さ)をコースごとに見せ、手動で上書きできる。
// 使う値は総合推奨馬の軸指数・相手指数へ自動で足す(予想登録画面の「その日の傾向で調整」と同じ形)。
const courseBiasState = { auto: null, manual: {}, track: "" };
const CB_DIR_LABEL = { front: "前(逃げ・先行)", back: "後ろ(差し・追込)" };
const CB_MAX = 5;

async function loadCourseBiasAdmin() {
  const box = document.getElementById("course-bias-admin");
  if (!box) return;
  box.innerHTML = '<p class="ticket-sub">読み込み中…</p>';
  try {
    const res = await authedFetch("/api/admin/course-bias");
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    courseBiasState.auto = d.auto || null;
    courseBiasState.manual = d.manual || {};
  } catch (e) {
    box.innerHTML = `<p class="error-text">読み込めませんでした: ${escapeHtml(e.message)}</p>`;
    return;
  }
  renderCourseBiasAdmin();
}

function cbStyleText(s) {
  return s ? `${s.dir === "front" ? "前" : "後ろ"}+${s.lv}` : "—";
}
function cbNumText(n) {
  return n ? `${n.from}〜${n.to}番+${n.lv}` : "—";
}
function cbRatio(c) {
  return c && c[2] > 0 ? (c[1] / c[2]).toFixed(2) : "—";
}
// コースのキー → 競馬場・芝ダ障・距離
function cbParts(k) {
  const [track, ct, dist] = k.split("|");
  return { track, ct, dist: Number(dist) };
}

function renderCourseBiasAdmin() {
  const box = document.getElementById("course-bias-admin");
  if (!box) return;
  const { auto, manual } = courseBiasState;
  if (!auto) {
    box.innerHTML = '<p class="ticket-sub">まだありません(夜間の計算・管理画面「自動計算」の「今すぐ計算」で作られます)。</p>';
    return;
  }
  const keys = Object.keys(auto.courses || {});
  const trackRides = new Map();
  for (const k of keys) { const p = cbParts(k); trackRides.set(p.track, (trackRides.get(p.track) || 0) + (auto.courses[k].stats?.rides || 0)); }
  const tracks = [...trackRides.keys()].sort((a, b) => trackRides.get(b) - trackRides.get(a));
  if (!courseBiasState.track || !tracks.includes(courseBiasState.track)) courseBiasState.track = tracks[0] || "";
  const track = courseBiasState.track;
  const manualCount = Object.keys(manual).length;
  const CT_ORDER = { 芝: 0, ダート: 1, 障害: 2 };
  const rows = keys.filter((k) => cbParts(k).track === track)
    .sort((a, b) => (CT_ORDER[cbParts(a).ct] ?? 9) - (CT_ORDER[cbParts(b).ct] ?? 9) || cbParts(a).dist - cbParts(b).dist);
  const trackLine = (ct) => {
    const t = auto.tracks?.[`${track}|${ct}`];
    if (!t) return "";
    return `<tr class="course-bias-track"><td>${escapeHtml(ct)}全体</td><td>${t.stats?.rides ?? 0}</td><td>${cbRatio(t.stats?.F)} / ${cbRatio(t.stats?.B)}</td><td>${cbStyleText(t.style)}</td><td>${cbNumText(t.num)}</td><td colspan="2" class="ticket-sub">コースで騎乗が足りないときの代わり</td></tr>`;
  };
  let lastCt = null;
  const body = rows.map((k) => {
    const c = auto.courses[k];
    const p = cbParts(k);
    const m = manual[k] || {};
    const hasS = Object.prototype.hasOwnProperty.call(m, "style"), hasN = Object.prototype.hasOwnProperty.call(m, "num");
    const useS = hasS ? m.style : c.style, useN = hasN ? m.num : c.num;
    const src = (s, kind) => (s ? (c.src?.[kind] === "track" ? "(競馬場全体)" : "") : "");
    const head = p.ct !== lastCt ? trackLine(p.ct) : "";
    lastCt = p.ct;
    return `${head}<tr data-cb-key="${escapeAttr(k)}">
      <td>${escapeHtml(p.ct)}${p.dist}</td>
      <td>${c.stats?.rides ?? 0}</td>
      <td title="3着内 ÷ 期待の3着内(頭数で直した数)。前(逃げ・先行)/ 後ろ(差し・追込)">${cbRatio(c.stats?.F)} / ${cbRatio(c.stats?.B)}</td>
      <td>${cbStyleText(c.style)}<small class="ticket-sub">${src(c.style, "style")}</small></td>
      <td>${cbNumText(c.num)}<small class="ticket-sub">${src(c.num, "num")}</small></td>
      <td><b>${cbStyleText(useS)}</b>${hasS ? ' <span class="course-bias-manual">手動</span>' : ""} ・ <b>${cbNumText(useN)}</b>${hasN ? ' <span class="course-bias-manual">手動</span>' : ""}</td>
      <td><button type="button" class="ghost-btn course-bias-edit-btn">手動で決める</button>${hasS || hasN ? ' <button type="button" class="ghost-btn course-bias-reset-btn">自動に戻す</button>' : ""}</td>
    </tr>`;
  }).join("");
  box.innerHTML = `
    <p class="ticket-sub">${escapeHtml(auto.from || "")}〜${escapeHtml(auto.to || "")} の結果から数えました(計算 ${escapeHtml(String(auto.computed_at || "").slice(0, 16).replace("T", " "))})。手動 ${manualCount}コース。</p>
    <label>競馬場 <select id="course-bias-track">${tracks.map((t) => `<option value="${escapeAttr(t)}" ${t === track ? "selected" : ""}>${escapeHtml(t)}</option>`).join("")}</select></label>
    <div class="table-wrap"><table class="stats-table course-bias-table">
      <thead><tr><th>コース</th><th>騎乗</th><th>前 / 後ろ</th><th>自動の脚質</th><th>自動の馬番</th><th>使う値(脚質・馬番)</th><th></th></tr></thead>
      <tbody>${body || '<tr><td colspan="7">コースがありません</td></tr>'}</tbody>
    </table></div>
    <p id="course-bias-message" class="ticket-sub" aria-live="polite"></p>`;
  box.querySelector("#course-bias-track")?.addEventListener("change", (e) => { courseBiasState.track = e.target.value; renderCourseBiasAdmin(); });
  box.querySelectorAll(".course-bias-edit-btn").forEach((b) => b.addEventListener("click", () => openCourseBiasEditor(b.closest("tr"))));
  box.querySelectorAll(".course-bias-reset-btn").forEach((b) => b.addEventListener("click", () => saveCourseBiasManual(b.closest("tr").dataset.cbKey, { reset: true })));
}

// 行の下に手動の入力欄を開く(脚質: 自動のまま/無し/前/後ろ+強さ、馬番: 自動のまま/無し/範囲+強さ)
function openCourseBiasEditor(tr) {
  if (!tr) return;
  const next = tr.nextElementSibling;
  if (next?.classList.contains("course-bias-editor")) { next.remove(); return; }
  const k = tr.dataset.cbKey;
  const c = courseBiasState.auto?.courses?.[k] || {};
  const m = courseBiasState.manual[k] || {};
  const hasS = Object.prototype.hasOwnProperty.call(m, "style"), hasN = Object.prototype.hasOwnProperty.call(m, "num");
  const s = hasS ? m.style : c.style, n = hasN ? m.num : c.num;
  const sMode = !hasS ? "auto" : s ? s.dir : "none";
  const nMode = !hasN ? "auto" : n ? "range" : "none";
  const row = document.createElement("tr");
  row.className = "course-bias-editor";
  row.innerHTML = `<td colspan="7">
    <div class="course-bias-form">
      <label>脚質 <select data-cb="sMode">
        <option value="auto" ${sMode === "auto" ? "selected" : ""}>自動のまま(${cbStyleText(c.style)})</option>
        <option value="none" ${sMode === "none" ? "selected" : ""}>無し</option>
        <option value="front" ${sMode === "front" ? "selected" : ""}>${CB_DIR_LABEL.front}</option>
        <option value="back" ${sMode === "back" ? "selected" : ""}>${CB_DIR_LABEL.back}</option></select></label>
      <label>強さ <input type="number" min="1" max="${CB_MAX}" step="1" data-cb="sLv" value="${s?.lv || 1}"></label>
      <label>馬番 <select data-cb="nMode">
        <option value="auto" ${nMode === "auto" ? "selected" : ""}>自動のまま(${cbNumText(c.num)})</option>
        <option value="none" ${nMode === "none" ? "selected" : ""}>無し</option>
        <option value="range" ${nMode === "range" ? "selected" : ""}>範囲を決める</option></select></label>
      <label><input type="number" min="1" max="18" step="1" data-cb="nFrom" value="${n?.from || 1}">〜<input type="number" min="1" max="18" step="1" data-cb="nTo" value="${n?.to || 4}">番</label>
      <label>強さ <input type="number" min="1" max="${CB_MAX}" step="1" data-cb="nLv" value="${n?.lv || 1}"></label>
      <button type="button" class="ghost-btn course-bias-save-btn">保存</button>
    </div>
    <p class="ticket-sub">当てはまる馬の軸指数・相手指数に強さの点を足します(脚質は前走の位置取り)。予想登録画面の「その日の傾向で調整」はさらにその上に重なります。</p>
  </td>`;
  tr.after(row);
  const v = (name) => row.querySelector(`[data-cb="${name}"]`).value;
  row.querySelector(".course-bias-save-btn").addEventListener("click", () => {
    const payload = {};
    const sm = v("sMode"), nm = v("nMode");
    if (sm === "none") payload.style = null;
    else if (sm !== "auto") payload.style = { dir: sm, lv: Number(v("sLv")) };
    if (nm === "none") payload.num = null;
    else if (nm === "range") payload.num = { from: Number(v("nFrom")), to: Number(v("nTo")), lv: Number(v("nLv")) };
    // 「自動のまま」は手動から外す(両方とも自動なら自動に戻す)
    if (sm === "auto" && nm === "auto") return saveCourseBiasManual(k, { reset: true });
    if (sm === "auto" || nm === "auto") {
      // 片方だけ手動: 自動のままの方は項目を送らず、今の手動を消してから付け直す
      return saveCourseBiasManual(k, { reset: true }).then((ok) => (ok ? saveCourseBiasManual(k, payload) : null));
    }
    return saveCourseBiasManual(k, payload);
  });
}

async function saveCourseBiasManual(key, payload) {
  const msg = document.getElementById("course-bias-message");
  try {
    const res = await authedFetch("/api/admin/course-bias", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, ...payload }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    courseBiasState.manual = d.manual || {};
    renderCourseBiasAdmin();
    const m2 = document.getElementById("course-bias-message");
    if (m2) m2.textContent = `${key.replace(/\|/g, " ")} を保存しました(予想登録画面には2分ほどで反映)。`;
    return true;
  } catch (e) {
    if (msg) msg.textContent = `保存できませんでした: ${e.message}`;
    return false;
  }
}
