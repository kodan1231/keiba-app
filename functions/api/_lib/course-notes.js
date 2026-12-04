// コースメモ(2026-12-04。ユーザー要望・仕様確認済み): 競馬場×芝ダ障×距離ごとの特徴のメモ(例: 中山ダート1200m「芝スタート、外枠有利」)。
// 管理者だけが書き、全ユーザー(ゲストを含む)が読む。予想登録画面とデータ検索「競馬場傾向」タブで出す。
// 仕様は docs/design/data-search.md「コースメモ」。
// 表 course_notes は小さい(コースの数まで。多くて数百行)ので、全件を同じ実行環境で2分使い回し、画面の問い合わせはメモリ上で絞る。
import { memoized, invalidateMemo } from "./memo-cache.js";

export const MEMO_COURSE_NOTES = "course_notes";
export const COURSE_NOTE_MAX_LENGTH = 2000;
export const COURSE_NOTE_TYPES = ["芝", "ダート", "障害"];

// 競馬場・芝ダ障・距離のキーの形をそろえる。不正なら null
export function courseNoteKeyOf(track, courseType, distance) {
  const t = String(track ?? "").trim();
  const ct = String(courseType ?? "").trim();
  const d = Number(distance);
  if (!t || t.length > 10 || !COURSE_NOTE_TYPES.includes(ct) || !Number.isInteger(d) || d < 800 || d > 4500) return null;
  return { track: t, course_type: ct, distance: d };
}

// 全件(読み取りは表の行数。2分使い回し)。表がまだ無い(マイグレーション前)ときは空
export function loadCourseNotes(db) {
  return memoized(MEMO_COURSE_NOTES, async () => {
    try {
      const { results } = await db.prepare("SELECT track, course_type, distance, memo, updated_at FROM course_notes").all();
      return results || [];
    } catch (e) {
      if (/no such table/i.test(String(e?.message || e))) return [];
      throw e;
    }
  });
}

// 保存(memo が空なら消す)。書き込みは1行
export async function saveCourseNote(db, key, memo, userId) {
  const now = new Date().toISOString();
  if (!memo) {
    await db.prepare("DELETE FROM course_notes WHERE track = ? AND course_type = ? AND distance = ?").bind(key.track, key.course_type, key.distance).run();
  } else {
    await db
      .prepare(
        `INSERT INTO course_notes (track, course_type, distance, memo, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(track, course_type, distance) DO UPDATE SET memo = excluded.memo, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
      )
      .bind(key.track, key.course_type, key.distance, memo, now, userId ?? null)
      .run();
  }
  invalidateMemo(MEMO_COURSE_NOTES);
  return memo ? now : null;
}
