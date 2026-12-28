import { requireAdmin, jsonError, readJsonBody } from "../_shared.js";
import { loadNarGrades, normalizeNarGradeRows, normalizeNarManual, saveNarGradeRows, saveNarManual, NAR_GRADES, NAR_GRADE_DEFAULTS, NAR_LEVEL_MIN_N } from "../_lib/nar-grades.js";

// 管理者向け: 地方の重賞の格(2026-12-28 ユーザー要望・仕様確認済み。管理画面「重賞・予想」タブ「地方の重賞」。_lib/nar-grades.js)。
//   GET  → { rows: 一覧, saved: 一覧を保存したことがあるか, manual: { 区分: 段 }, auto: 夜間に推し量った段(computed_at 付き)| null,
//            levels: 使う段, defaults, grades: [[区分, 名前]], min_n }
//   POST { rows?: [{ track, name, grade, from, to }], manual?: { 区分: 段 | "" } } → { ok, rows, manual, levels }
//        rows・manual は送ったものだけ置き換える
// D1: GET は app_settings 3行(主キー)。POST は1〜2行を書く(管理者の操作のときだけ)
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const nar = await loadNarGrades(context.env.DB, { fresh: true });
  return Response.json({
    rows: nar.rows, saved: Boolean(nar.saved && Array.isArray(nar.saved.rows)), manual: nar.manual, auto: nar.auto, levels: nar.levels,
    defaults: NAR_GRADE_DEFAULTS, grades: NAR_GRADES, min_n: NAR_LEVEL_MIN_N,
  });
}

export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  let rows = null;
  let manual = null;
  if (data?.rows !== undefined) {
    const v = normalizeNarGradeRows(data.rows);
    if (v.error) return jsonError(v.error, 400);
    rows = v.rows;
  }
  if (data?.manual !== undefined) {
    const v = normalizeNarManual(data.manual);
    if (v.error) return jsonError(v.error, 400);
    manual = v.manual;
  }
  if (!rows && !manual) return jsonError("rows か manual を送ってください", 400);
  try {
    if (rows) await saveNarGradeRows(db, rows);
    if (manual) await saveNarManual(db, manual);
    const nar = await loadNarGrades(db, { fresh: true });
    return Response.json({ ok: true, rows: nar.rows, manual: nar.manual, levels: nar.levels });
  } catch (e) {
    console.error("nar grades save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
