import { readJsonBody, jsonError } from "../_shared.js";
import { saveCourseBias, COURSE_BIAS_VERSION } from "../_lib/course-bias.js";
import { invalidateMemo } from "../_lib/memo-cache.js";

// 夜間の計算(scripts/pace-nightly.mjs の 2a)が数えたコースの傾向を保存する(2026-12-25。_lib/course-bias.js)。
// POST /api/cron/course-bias(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { bias: { v, from, to, courses, tracks } } → { ok, computed_at }
// D1: 書き込みは app_settings の1行(約60KB)。読み取りは無し
const MAX_BYTES = 1_500_000; // D1 の1行の上限(200万バイト)より小さく

export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const b = data?.bias;
  const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
  if (!isObj(b) || b.v !== COURSE_BIAS_VERSION || !isObj(b.courses) || !isObj(b.tracks)) return jsonError("bias の形が不正です", 400);
  const bias = { v: b.v, from: String(b.from || ""), to: String(b.to || ""), courses: b.courses, tracks: b.tracks };
  if (JSON.stringify(bias).length > MAX_BYTES) return jsonError("bias が大きすぎます", 400);
  try {
    const saved = await saveCourseBias(context.env.DB, bias);
    invalidateMemo("course_bias");
    return Response.json({ ok: true, ...saved });
  } catch (e) {
    console.error("course bias save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
