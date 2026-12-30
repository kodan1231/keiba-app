import { requireAdmin, jsonError, readJsonBody } from "../_shared.js";
import { loadNarGrades } from "../_lib/nar-grades.js";
import {
  loadTransfer, loadTransferManual, saveTransferManual, normalizeTransferManual, transferUsedOf, transferStepsOf,
  TRANSFER_TARGETS, TRANSFER_PREVS, TRANSFER_GROUPS, MIN_GROUP, MANUAL_MAX, RATE_MAX,
} from "../_lib/jra-transfer.js";

// 管理者向け: 前走が中央の馬の加点(2026-12-30。管理画面「重賞管理」タブ「前走中央の加点」。_lib/jra-transfer.js)。
//   GET  → { targets, prevs, auto | null, manual: { rate, points }, used: { 組: { axis, partner, src } }, steps: { 組: 段の差 | null }, min_n, … }
//   POST { rate, points: { "S:C1|1win": 点 | "" } } → GET と同じ形(手動の設定を丸ごと置き換える)
// D1: GET は app_settings 6行(主キー)。POST は1行を書く(管理者の操作のときだけ)
async function payload(db) {
  const [auto, manual, nar] = await Promise.all([loadTransfer(db, { fresh: true }), loadTransferManual(db, { fresh: true }), loadNarGrades(db, { fresh: true })]);
  return {
    targets: TRANSFER_TARGETS, prevs: TRANSFER_PREVS, auto, manual, min_n: MIN_GROUP, manual_max: MANUAL_MAX, rate_max: RATE_MAX,
    used: Object.fromEntries(TRANSFER_GROUPS.map((k) => [k, transferUsedOf(k, auto, manual, nar.cond, nar.jra)])),
    steps: Object.fromEntries(TRANSFER_GROUPS.map((k) => [k, transferStepsOf(k, nar.cond, nar.jra)])),
  };
}

export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  try {
    return Response.json(await payload(context.env.DB));
  } catch (e) {
    return jsonError(`前走中央の加点を読めませんでした: ${e.message}`, 500);
  }
}

export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const v = normalizeTransferManual(data);
  if (v.error) return jsonError(v.error, 400);
  try {
    await saveTransferManual(context.env.DB, v.manual);
    return Response.json({ ok: true, ...(await payload(context.env.DB)) });
  } catch (e) {
    console.error("jra transfer manual save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
