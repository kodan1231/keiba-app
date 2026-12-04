import { jsonError } from "../_shared.js";
import { loadCourseNotes, COURSE_NOTE_TYPES } from "../_lib/course-notes.js";

// コースメモの読み取り(2026-12-04。docs/design/data-search.md「コースメモ」)。全ユーザー・ゲストが読める。
// GET /api/data-search/course-notes?course_type=ダート&distance=1200[&track=中山]
//   → { notes: [{ track, course_type, distance, memo, updated_at }] }(track を付けるとその1件まで)
// D1の読み取り: course_notes の全件(多くて数百行)を同じ実行環境で2分使い回す(_lib/course-notes.js)。
//   予想登録画面でレースを開くたび・競馬場傾向タブで距離を選ぶたびに呼ばれるが、読むのは2分に1回まで
export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const ct = String(url.searchParams.get("course_type") || "").trim();
  const distance = Number(url.searchParams.get("distance"));
  const track = String(url.searchParams.get("track") || "").trim();
  if (!COURSE_NOTE_TYPES.includes(ct) || !Number.isInteger(distance)) return jsonError("course_type・distance が不正です", 400);
  const all = await loadCourseNotes(context.env.DB);
  const notes = all.filter((n) => n.course_type === ct && Number(n.distance) === distance && (!track || n.track === track));
  return Response.json({ notes });
}
