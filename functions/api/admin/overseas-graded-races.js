import { requireAdmin, jsonError, readJsonBody } from "../_shared.js";
import { loadOverseasGradeRows, normalizeOverseasGradeRows, saveOverseasGradeRows, listOverseasRaces, OVERSEAS_GRADES, OVERSEAS_TRACK_SUGGESTIONS } from "../_lib/overseas-runs.js";

// 管理者向け: 海外の重賞の一覧(2026-12-29 ユーザー要望・仕様確認済み。管理画面「重賞管理」タブの「海外」。_lib/overseas-runs.js。
// docs/design/overseas-runs.md「海外の重賞の一覧」)。
//   GET  → { rows: 一覧, races: 入れ済みの海外のレース [{ id, race_date, track, race_name, grade, list_grade }], grades, tracks }
//   POST { rows } → { ok, rows, updated: 格を直した入れ済みのレースの数, races }
// D1: GET は app_settings 1行と海外のレース(部分インデックス。数十件)。POST はそれに加えて格の変わるレースだけ書く(管理者の操作のときだけ)
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  try {
    const rows = await loadOverseasGradeRows(db);
    const races = await listOverseasRaces(db, rows);
    return Response.json({ rows, races, grades: Object.keys(OVERSEAS_GRADES), tracks: [...new Set([...OVERSEAS_TRACK_SUGGESTIONS, ...races.map((r) => r.track)])] });
  } catch (e) {
    return jsonError(`海外の重賞の一覧を読めませんでした: ${e.message}`, 500);
  }
}

export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const v = normalizeOverseasGradeRows(data?.rows);
  if (v.error) return jsonError(v.error, 400);
  try {
    const r = await saveOverseasGradeRows(db, v.rows);
    return Response.json({ ok: true, ...r, races: await listOverseasRaces(db, r.rows) });
  } catch (e) {
    console.error("overseas graded races save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
