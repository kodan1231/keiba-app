// コースメモ(2026-12-04。競馬場×芝ダ障×距離ごとの特徴。例: 中山ダート1200m「芝スタート、外枠有利」)の共通部品。
// 予想登録画面(prediction.js。ゲスト画面も)とデータ検索「競馬場傾向」タブ(track-trends.js)で使う。
// 管理者だけが書け(POST /api/course-notes)、全員が読める(GET /api/data-search/course-notes)。
// 仕様は docs/design/data-search.md「コースメモ」。escapeHtml・formatCourseText・registerEscToClose は utils.js のもの。
//
// fetchCourseNotes(courseType, distance, track?) → [{ track, course_type, distance, memo, updated_at }]
// openCourseNoteDialog({ track, course_type, distance, memo, onSaved(memo) })
//   メモの全文を出す。管理者なら編集して保存できる(保存ボタン。空で保存すると消す)

function courseNoteCanEdit() {
  return Boolean(window.currentUser && window.currentUser.isAdmin);
}

async function fetchCourseNotes(courseType, distance, track) {
  const q = new URLSearchParams({ course_type: String(courseType || ""), distance: String(distance || "") });
  if (track) q.set("track", track);
  const res = await authedFetch(`/api/data-search/course-notes?${q}`);
  if (!res.ok) throw new Error(String(res.status));
  const data = await res.json();
  return Array.isArray(data.notes) ? data.notes : [];
}

let courseNoteModal = null;

function courseNoteModalEl() {
  if (courseNoteModal) return courseNoteModal;
  courseNoteModal = document.createElement("div");
  courseNoteModal.className = "modal-overlay";
  courseNoteModal.hidden = true;
  courseNoteModal.innerHTML = `
    <div class="modal course-note-modal">
      <h2 class="course-note-title">コースメモ</h2>
      <div class="course-note-view"></div>
      <textarea class="course-note-text" rows="6" maxlength="2000" style="width:100%" placeholder="例: 芝スタート、外枠有利" aria-label="このコースのメモ" hidden></textarea>
      <p class="course-note-hint ticket-sub" hidden>管理者だけが書けます。全ユーザーに表示されます。空にして保存すると消します。</p>
      <span class="horse-note-status course-note-status" hidden></span>
      <div class="modal-actions">
        <button type="button" class="ghost-btn course-note-close">閉じる</button>
        <button type="button" class="stamp-btn course-note-save" hidden>保存</button>
      </div>
    </div>`;
  document.body.appendChild(courseNoteModal);
  // 2026-12-05 ユーザー要望: 保存を赤(stamp-btn)・閉じるを白(ghost-btn)に(以前は逆で、閉じるを保存と取り違えた)。
  // 入力を保存せずに閉じようとしたら確かめる(閉じるボタン・枠の外・Esc とも)
  const close = () => {
    const textEl = courseNoteModal.querySelector(".course-note-text");
    const dirty = !textEl.hidden && textEl.value.trim() !== (courseNoteModal.dataset.saved || "");
    if (dirty && !confirm("入力したコースメモが保存されていません。保存せずに閉じますか?")) return;
    courseNoteModal.hidden = true;
  };
  courseNoteModal.querySelector(".course-note-close").addEventListener("click", close);
  courseNoteModal.addEventListener("click", (e) => { if (e.target === courseNoteModal) close(); });
  registerEscToClose(courseNoteModal, close);
  return courseNoteModal;
}

function openCourseNoteDialog({ track, course_type, distance, memo, onSaved }) {
  const modal = courseNoteModalEl();
  const canEdit = courseNoteCanEdit();
  const viewEl = modal.querySelector(".course-note-view");
  const textEl = modal.querySelector(".course-note-text");
  const saveBtn = modal.querySelector(".course-note-save");
  const statusEl = modal.querySelector(".course-note-status");
  modal.querySelector(".course-note-title").textContent = `${track} ${formatCourseText(course_type, distance)} のコースメモ`;
  viewEl.hidden = canEdit;
  viewEl.innerHTML = memo ? `<div class="course-note-full">${escapeHtml(memo)}</div>` : `<p class="ticket-sub">メモはまだありません。</p>`;
  textEl.hidden = !canEdit;
  textEl.value = memo || "";
  modal.dataset.saved = String(memo || "").trim(); // 保存済みの内容(閉じるときの確かめに使う)
  modal.querySelector(".course-note-hint").hidden = !canEdit;
  saveBtn.hidden = !canEdit;
  statusEl.hidden = true;
  // 前に開いたときの保存の処理を差し替える
  saveBtn.onclick = async () => {
    const text = textEl.value.trim();
    saveBtn.disabled = true;
    let res = null;
    try {
      res = await authedFetch("/api/course-notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track, course_type, distance, memo: text }),
      });
    } catch {
      res = null;
    }
    saveBtn.disabled = false;
    statusEl.hidden = false;
    if (!res || !res.ok) {
      statusEl.textContent = "保存に失敗しました";
      statusEl.className = "horse-note-status course-note-status error";
      return;
    }
    modal.dataset.saved = text;
    statusEl.textContent = text ? "保存しました" : "消しました";
    statusEl.className = "horse-note-status course-note-status success";
    if (onSaved) onSaved(text);
  };
  modal.hidden = false;
  if (canEdit) textEl.focus();
}
