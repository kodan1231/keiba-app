import { readJsonBody, jsonError } from "../_shared.js";
import { saveRacePace } from "../_lib/race-pace.js";

// 夜間の計算(scripts/pace-nightly.mjs の 2a)が数えた、コースごとのペースの境目を保存する(2027-01-02)。
// POST /api/cron/race-pace(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { marker, pace: { v: 1, courses: { "競馬場|芝ダ障|距離": [ハイの境目, スローの境目, レース数] } } } → { ok, computed_at }
// D1: 書き込みは app_settings の1行。読み取りは無し(1晩1回)
const MAX_COURSES = 2000;

export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const c = data?.pace?.courses;
  const list = c && typeof c === "object" && !Array.isArray(c) ? Object.entries(c) : null;
  if (data?.pace?.v !== 1 || !list || list.length > MAX_COURSES
    || !list.every(([k, v]) => k.length <= 60 && Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) {
    return jsonError("pace の形が不正です", 400);
  }
  try {
    return Response.json({ ok: true, ...(await saveRacePace(context.env.DB, { marker: data.marker ?? null, pace: { v: 1, courses: c } })) });
  } catch (e) {
    console.error("race pace save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
