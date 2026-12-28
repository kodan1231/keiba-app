import { requireAdmin, jsonError, readJsonBody, loadHorseAliasMap, applyHorseAliasMap } from "../_shared.js";
import { listOverseasRuns, saveOverseasRun, deleteOverseasRun, OVERSEAS_TRACK_SUGGESTIONS, OVERSEAS_GRADES } from "../_lib/overseas-runs.js";

// 管理者向け: 海外の成績(2026-12-28 ユーザー要望・仕様確認済み。管理画面「競馬場」タブ。docs/design/overseas-runs.md・_lib/overseas-runs.js)。
//   GET  [?horse=馬名] → { runs: [入れた海外の1走(新しい順)], tracks: 競馬場の候補, grades: 格の一覧 }
//   POST { id?: 直す結果の行の id, horse_name, race_date, track, race_name, grade, course_type, distance, field_size, finish_position,
//          track_condition?, win_popularity?, horse_number?, jockey?, weight_carried?, sex_age?, time_text?, margin?, final_furlong_time?, corner_positions? }
//        → { ok, race_id }
//   DELETE ?id=結果の行の id → { ok }
// D1: GET は海外のレース(部分インデックス。年に数十件)とその結果の行だけ。POST・DELETE は数行(管理者の操作のときだけ)
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const raw = new URL(context.request.url).searchParams.get("horse");
  let horse = raw && raw.trim() ? raw.trim() : null;
  try {
    if (horse) horse = applyHorseAliasMap(await loadHorseAliasMap(db), horse) || horse;
    const runs = await listOverseasRuns(db, { horse });
    const tracks = [...new Set([...OVERSEAS_TRACK_SUGGESTIONS, ...runs.map((r) => r.track)])];
    return Response.json({ runs, tracks, grades: Object.keys(OVERSEAS_GRADES) });
  } catch (e) {
    return jsonError(`海外の成績を読めませんでした: ${e.message}`, 500);
  }
}

export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const id = data?.id != null && data.id !== "" ? Number(data.id) : null;
  if (id != null && !(Number.isInteger(id) && id > 0)) return jsonError("id が不正です", 400);
  try {
    const r = await saveOverseasRun(context.env.DB, data, { resultId: id });
    if (r.error) return jsonError(r.error, r.status || 400);
    return Response.json(r);
  } catch (e) {
    return jsonError(`保存できませんでした: ${e.message}`, 500);
  }
}

export async function onRequestDelete(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const id = Number(new URL(context.request.url).searchParams.get("id"));
  if (!(Number.isInteger(id) && id > 0)) return jsonError("id が不正です", 400);
  try {
    const r = await deleteOverseasRun(context.env.DB, id);
    if (r.error) return jsonError(r.error, r.status || 400);
    return Response.json(r);
  } catch (e) {
    return jsonError(`消せませんでした: ${e.message}`, 500);
  }
}
