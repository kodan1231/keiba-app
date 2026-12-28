import { readJsonBody, jsonError } from "../_shared.js";
import { saveNarLevels, NAR_LEVELS_VERSION, NAR_GRADES } from "../_lib/nar-grades.js";

// 夜間の計算(scripts/pace-nightly.mjs の 2a)が推し量った地方の重賞の格の段を保存する(2026-12-28。_lib/nar-grades.js)。
// POST /api/cron/nar-grade-levels(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { levels: { v, from, to, auto: { 区分: { level, n, score } }, jra: { 段: { score, n } } } } → { ok, computed_at }
// D1: 書き込みは app_settings の1行(約1KB)。読み取りは無し
export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const l = data?.levels;
  const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
  if (!isObj(l) || l.v !== NAR_LEVELS_VERSION || !isObj(l.auto) || !isObj(l.jra)) return jsonError("levels の形が不正です", 400);
  const auto = {};
  for (const [k] of NAR_GRADES) {
    const a = l.auto[k];
    auto[k] = isObj(a) && (a.level == null || Number.isFinite(a.level)) && Number.isInteger(a.n) ? { level: a.level ?? null, n: a.n, score: Number.isFinite(a.score) ? a.score : null } : { level: null, n: 0, score: null };
  }
  const jra = {};
  for (const [k, v] of Object.entries(l.jra)) if (/^[4-8]$/.test(k) && isObj(v) && Number.isFinite(v.score) && Number.isInteger(v.n)) jra[k] = { score: v.score, n: v.n };
  try {
    const saved = await saveNarLevels(context.env.DB, { v: l.v, from: String(l.from || ""), to: String(l.to || ""), auto, jra });
    return Response.json({ ok: true, ...saved });
  } catch (e) {
    console.error("nar grade levels save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
