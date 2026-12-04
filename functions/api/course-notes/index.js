import { readJsonBody, jsonError, requireAdmin } from "../_shared.js";
import { courseNoteKeyOf, saveCourseNote, COURSE_NOTE_MAX_LENGTH } from "../_lib/course-notes.js";

// コースメモの保存(2026-12-04。管理者だけ。docs/design/data-search.md「コースメモ」)。読み取りは GET /api/data-search/course-notes。
// POST /api/course-notes { track, course_type, distance, memo } → { ok, updated_at }(memo が空なら消す)
// 予想登録画面(予想・擬似購入用アプリ)から書くため /api/admin/ の下には置かない(admin の API は main で使えない)。
// D1: 書き込み1行。読み取りなし
export async function onRequestPost(context) {
  const denied = requireAdmin(context);
  if (denied) return denied;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const key = courseNoteKeyOf(data?.track, data?.course_type, data?.distance);
  if (!key) return jsonError("競馬場・芝ダ・距離が不正です", 400);
  const memo = typeof data?.memo === "string" ? data.memo.trim() : "";
  if (memo.length > COURSE_NOTE_MAX_LENGTH) return jsonError(`メモは${COURSE_NOTE_MAX_LENGTH}文字以内です`, 400);
  const updatedAt = await saveCourseNote(context.env.DB, key, memo, context.data?.userId);
  return Response.json({ ok: true, ...key, memo, updated_at: updatedAt });
}
