import { requireAdmin, jsonError, readJsonBody } from "../_shared.js";
import { loadCourseBias, loadCourseBiasManual, normalizeManualEntry, COURSE_BIAS_MANUAL_KEY } from "../_lib/course-bias.js";
import { writeSetting } from "../_lib/app-settings.js";
import { invalidateMemo } from "../_lib/memo-cache.js";

// 管理者向け: コースの傾向(2026-12-25 ユーザー要望・仕様確認済み。管理画面「競馬場」タブ。_lib/course-bias.js)。
//   GET  → { auto: 夜間に数えた傾向(computeCourseBias の戻り値。computed_at 付き)| null, manual: { コース: { style?, num? } } }
//   POST { key: "競馬場|芝ダ障|距離", style?: { dir, lv } | null, num?: { from, to, lv } | null, reset?: true }
//        style・num は「項目があれば手動にする(null は無しにする)・項目が無ければ今の手動のまま」。reset はそのコースを自動に戻す。→ { ok, manual }
// D1: GET は app_settings 2行(主キー)。POST は手動の1行を読んで書く(管理者の操作のときだけ)
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const [auto, manual] = await Promise.all([loadCourseBias(db, { fresh: true }).catch(() => null), loadCourseBiasManual(db, { fresh: true }).catch(() => ({}))]);
  return Response.json({ auto, manual });
}

export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const key = String(data?.key || "").trim();
  const parts = key.split("|");
  if (parts.length !== 3 || !parts[0] || !["芝", "ダート", "障害"].includes(parts[1]) || !(Number(parts[2]) > 0)) return jsonError("key が不正です(競馬場|芝ダ障|距離)", 400);
  const manual = { ...(await loadCourseBiasManual(db, { fresh: true }).catch(() => ({}))) };
  if (data.reset) {
    delete manual[key];
  } else {
    const next = { ...(manual[key] || {}), ...normalizeManualEntry(data) };
    if (Object.keys(next).length) manual[key] = next;
    else delete manual[key];
  }
  try {
    await writeSetting(db, COURSE_BIAS_MANUAL_KEY, { updated_at: new Date().toISOString(), entries: manual });
    invalidateMemo(COURSE_BIAS_MANUAL_KEY);
    return Response.json({ ok: true, manual });
  } catch (e) {
    console.error("course bias manual save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
