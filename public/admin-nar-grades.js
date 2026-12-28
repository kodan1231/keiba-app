// 管理画面「重賞・予想」タブ: 地方の重賞(2026-12-28 ユーザー要望・仕様確認済み。docs/design/race-class.md「地方の重賞の格」。
// サーバーは functions/api/admin/nar-grades.js、本体は functions/api/_lib/nar-grades.js)。
// 上: 格ごとの段(夜間に過去の結果から推し量った自動の段・馬の数・手動の上書き・使う段)。下: どのレースがどの格かの一覧(足す・直す・消す)。
// 効かせるのは予想人気・仮想着順の式のクラスの段だけ(馬柱の昇級・降級の印は変えない)
const narState = { rows: [], manual: {}, auto: null, levels: {}, defaults: {}, grades: [], minN: 30, saved: false, track: "" };

async function loadNarGradesAdmin() {
  const box = document.getElementById("nar-grades-admin");
  if (!box) return;
  box.innerHTML = '<p class="ticket-sub">読み込み中…</p>';
  try {
    const res = await authedFetch("/api/admin/nar-grades");
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    Object.assign(narState, { rows: d.rows || [], manual: d.manual || {}, auto: d.auto || null, levels: d.levels || {}, defaults: d.defaults || {}, grades: d.grades || [], minN: d.min_n || 30, saved: Boolean(d.saved) });
  } catch (e) {
    box.innerHTML = `<p class="error-text">読み込めませんでした: ${escapeHtml(e.message)}</p>`;
    return;
  }
  renderNarGradesAdmin();
}

const narLevelName = (v) => {
  if (!Number.isFinite(v)) return "";
  const names = [[10, "国内G1より上"], [8, "中央G1"], [7, "中央G2"], [6, "中央G3"], [5, "L"], [4, "OP"], [3, "3勝"]];
  const exact = names.find(([l]) => Math.abs(v - l) < 0.05);
  if (exact) return exact[1];
  const lo = names.find(([l]) => l < v); // names は段の高い順
  const hi = [...names].reverse().find(([l]) => l > v);
  return hi && lo ? `${lo[1]}と${hi[1]}の間` : lo ? `${lo[1]}より上` : hi ? `${hi[1]}より下` : "";
};

function renderNarGradesAdmin() {
  const box = document.getElementById("nar-grades-admin");
  const auto = narState.auto?.auto || {};
  const jra = narState.auto?.jra || {};
  const gradeName = Object.fromEntries(narState.grades);
  const levelRows = narState.grades.map(([k, label]) => {
    const a = auto[k] || {};
    const m = narState.manual[k];
    const used = narState.levels[k];
    const src = Number.isFinite(m) ? "手動" : a.n >= narState.minN && Number.isFinite(a.level) ? "自動" : "既定";
    return `<tr data-nar-grade="${escapeAttr(k)}">
      <td>${escapeHtml(label)}</td>
      <td>${Number.isFinite(a.level) ? a.level.toFixed(1) : "—"}</td>
      <td>${a.n || 0}頭${a.n && a.n < narState.minN ? ' <small class="ticket-sub">(少ない)</small>' : ""}</td>
      <td>${a.score != null ? a.score.toFixed(3) : "—"}</td>
      <td>${Number(narState.defaults[k]).toFixed(1)}</td>
      <td><input type="number" class="nar-manual" min="0" max="10" step="0.5" value="${Number.isFinite(m) ? m : ""}" placeholder="自動"></td>
      <td><b>${Number.isFinite(used) ? used.toFixed(1) : "—"}</b> <small class="ticket-sub">${src}・${escapeHtml(narLevelName(used))}</small></td>
    </tr>`;
  }).join("");
  const jraText = Object.entries(jra).sort((a, b) => Number(a[0]) - Number(b[0])).map(([l, v]) => `${narLevelName(Number(l))} ${v.score.toFixed(3)}(${v.n}頭)`).join(" / ");
  const tracks = [...new Set(narState.rows.map((r) => r.track).filter(Boolean))].sort();
  const shown = narState.rows.map((r, i) => [r, i]).filter(([r]) => !narState.track || (narState.track === "(どこでも)" ? !r.track : r.track === narState.track));
  box.innerHTML = `
    <h3 class="stats-subheading">格ごとの段</h3>
    <p class="ticket-sub">段は予想人気・仮想着順の式のクラスの段です(中央 OP 4・L 5・G3 6・G2 7・G1 8、海外の G1+ 10)。
      夜間の計算が「地方の重賞で3着以内だった馬が、次に180日以内に走った中央のダートのオープン以上で何着だったか」を、中央の OP〜G1 で3着以内だった馬の次走と比べて自動で決めます。
      馬が${narState.minN}頭に届かない格は既定の段を使います。手動の欄に入れるとその段を使います(空欄で自動に戻る)。${narState.auto?.computed_at ? `<br>自動の計算: ${escapeHtml(String(narState.auto.computed_at).slice(0, 16).replace("T", " "))}(${escapeHtml(narState.auto.from || "")}〜${escapeHtml(narState.auto.to || "")}の次走)` : "<br>自動の段はまだ計算していません(次の夜間の計算・今すぐ計算で作ります)。"}</p>
    <div class="table-wrap"><table class="stats-table nar-levels-table">
      <thead><tr><th>格</th><th>自動の段</th><th>馬</th><th>次走の点</th><th>既定</th><th>手動</th><th>使う段</th></tr></thead>
      <tbody>${levelRows}</tbody></table></div>
    ${jraText ? `<p class="ticket-sub">比べた中央の次走の点(1着 1・最下位 0 の平均): ${escapeHtml(jraText)}</p>` : ""}
    <div class="overseas-actions"><button type="button" class="stamp-btn" id="nar-manual-save">手動の段を保存</button></div>
    <p id="nar-manual-message" class="submit-message" aria-live="polite"></p>

    <h3 class="stats-subheading">地方の重賞の一覧</h3>
    <p class="ticket-sub">地方の取り込みは条件に格が入らないことが多いので、ここでレース名ごとに格を決めます。条件・レース名に Jpn・G・S1 等の語があればそちらが先です。
      レース名は「含む」で当てます(「第71回」「競走」は無視。「トライアル」の付くレースは当てません)。競馬場が空欄ならどこでも、年が空欄なら全部の年です(格が変わったレースは年で分けて2行に)。
      ${narState.saved ? "" : "<br><b>まだ保存していません</b>(今は既定の一覧〈東京大賞典・Jpn1〉を使っています)。"}</p>
    <div class="overseas-search">
      <label>競馬場で絞る <select id="nar-track-filter"><option value="">全部</option><option${narState.track === "(どこでも)" ? " selected" : ""}>(どこでも)</option>${tracks.map((t) => `<option${t === narState.track ? " selected" : ""}>${escapeHtml(t)}</option>`).join("")}</select></label>
      <span class="ticket-sub">${narState.rows.length}件</span>
    </div>
    <div class="table-wrap"><table class="stats-table nar-rows-table">
      <thead><tr><th>競馬場</th><th>レース名</th><th>格</th><th>何年から</th><th>何年まで</th><th></th></tr></thead>
      <tbody>${shown.map(([r, i]) => `<tr data-nar-i="${i}">
        <td>${escapeHtml(r.track || "(どこでも)")}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(gradeName[r.grade] || r.grade)}</td>
        <td>${r.from ?? ""}</td><td>${r.to ?? ""}</td>
        <td><button type="button" class="ghost-btn nar-edit">直す</button> <button type="button" class="ghost-btn nar-del">消す</button></td></tr>`).join("") || '<tr><td colspan="6" class="ticket-sub">ありません</td></tr>'}</tbody></table></div>
    <h3 class="stats-subheading" id="nar-form-title">一覧に足す</h3>
    <div class="overseas-form">
      <label class="overseas-field"><span>競馬場</span><input type="text" id="nar-f-track" placeholder="空欄ならどこでも" list="nar-track-list"></label>
      <label class="overseas-field"><span>レース名<span class="overseas-req">*</span></span><input type="text" id="nar-f-name" placeholder="東京大賞典"></label>
      <label class="overseas-field"><span>格<span class="overseas-req">*</span></span><select id="nar-f-grade">${narState.grades.map(([k, label]) => `<option value="${escapeAttr(k)}">${escapeHtml(label)}</option>`).join("")}</select></label>
      <label class="overseas-field"><span>何年から</span><input type="number" id="nar-f-from" min="1990" max="2100"></label>
      <label class="overseas-field"><span>何年まで</span><input type="number" id="nar-f-to" min="1990" max="2100"></label>
    </div>
    <div class="overseas-actions">
      <button type="button" class="stamp-btn" id="nar-row-save">一覧を保存</button>
      <button type="button" class="ghost-btn" id="nar-row-cancel" hidden>直すのをやめる</button>
    </div>
    <p id="nar-row-message" class="submit-message" aria-live="polite"></p>
    <datalist id="nar-track-list">${tracks.map((t) => `<option value="${escapeAttr(t)}"></option>`).join("")}</datalist>`;

  box.querySelector("#nar-track-filter").addEventListener("change", (e) => { narState.track = e.target.value; renderNarGradesAdmin(); });
  box.querySelector("#nar-manual-save").addEventListener("click", saveNarManualFromForm);
  box.querySelector("#nar-row-save").addEventListener("click", saveNarRowFromForm);
  box.querySelector("#nar-row-cancel").addEventListener("click", () => setNarEditing(null));
  box.querySelectorAll(".nar-edit").forEach((b) => b.addEventListener("click", () => setNarEditing(Number(b.closest("tr").dataset.narI))));
  box.querySelectorAll(".nar-del").forEach((b) => b.addEventListener("click", () => deleteNarRow(Number(b.closest("tr").dataset.narI))));
  setNarEditing(null);
}

function setNarEditing(i) {
  const box = document.getElementById("nar-grades-admin");
  const r = Number.isInteger(i) ? narState.rows[i] : null;
  narState.editing = r ? i : null;
  box.querySelector("#nar-form-title").textContent = r ? `直す: ${r.name}` : "一覧に足す";
  box.querySelector("#nar-row-cancel").hidden = !r;
  box.querySelector("#nar-f-track").value = r?.track || "";
  box.querySelector("#nar-f-name").value = r?.name || "";
  box.querySelector("#nar-f-grade").value = r?.grade || "Jpn3";
  box.querySelector("#nar-f-from").value = r?.from ?? "";
  box.querySelector("#nar-f-to").value = r?.to ?? "";
  if (r) box.querySelector("#nar-form-title").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function postNarGrades(body, msgId) {
  const msg = document.getElementById(msgId);
  if (msg) msg.textContent = "保存中…";
  try {
    const res = await authedFetch("/api/admin/nar-grades", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    Object.assign(narState, { rows: d.rows || narState.rows, manual: d.manual || narState.manual, levels: d.levels || narState.levels, saved: narState.saved || Boolean(body.rows) });
    renderNarGradesAdmin();
    const m2 = document.getElementById(msgId);
    if (m2) m2.textContent = "保存しました。予想人気・仮想着順には、各レースの点数を次に計算するときから効きます(式は次の夜間の計算・今すぐ計算で作り直します)。";
    return true;
  } catch (e) {
    if (msg) msg.textContent = `保存できませんでした: ${e.message}`;
    return false;
  }
}

function saveNarManualFromForm() {
  const manual = {};
  document.querySelectorAll("#nar-grades-admin tr[data-nar-grade]").forEach((tr) => {
    manual[tr.dataset.narGrade] = tr.querySelector(".nar-manual").value.trim();
  });
  postNarGrades({ manual }, "nar-manual-message");
}

function saveNarRowFromForm() {
  const box = document.getElementById("nar-grades-admin");
  const row = {
    track: box.querySelector("#nar-f-track").value.trim(),
    name: box.querySelector("#nar-f-name").value.trim(),
    grade: box.querySelector("#nar-f-grade").value,
    from: box.querySelector("#nar-f-from").value.trim(),
    to: box.querySelector("#nar-f-to").value.trim(),
  };
  if (!row.name) {
    document.getElementById("nar-row-message").textContent = "レース名を入れてください";
    return;
  }
  const rows = narState.rows.slice();
  if (Number.isInteger(narState.editing)) rows[narState.editing] = row;
  else rows.push(row);
  postNarGrades({ rows }, "nar-row-message");
}

function deleteNarRow(i) {
  const r = narState.rows[i];
  if (!r || !confirm(`「${r.name}」を一覧から消しますか?`)) return;
  postNarGrades({ rows: narState.rows.filter((_, k) => k !== i) }, "nar-row-message");
}
