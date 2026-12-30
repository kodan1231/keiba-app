import { readJsonBody, jsonError } from "../_shared.js";
import { cleanCondLevels } from "../_lib/class-levels.js";
import { saveNarLevels, NAR_LEVELS_VERSION, NAR_GRADES, JRA_LEVEL_GRADES, OVS_LEVEL_GRADES } from "../_lib/nar-grades.js";

// 夜間の計算(scripts/pace-nightly.mjs の 2a・格付けだけの回)が推し量った重賞の格の段を保存する(2026-12-28 地方。2026-12-29〜 中央・地方・海外。_lib/nar-grades.js)。
// POST /api/cron/nar-grade-levels(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { levels: { v: 2, from, to, pairs, beta, jra: { 格: { level, n } }, nar: {…}, ovs: {…} } } → { ok, computed_at }
// D1: 書き込みは app_settings の1行(約2KB)。読み取りは無し
export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const l = data?.levels;
  const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
  if (!isObj(l) || l.v !== NAR_LEVELS_VERSION || !isObj(l.jra) || !isObj(l.nar) || !isObj(l.ovs)) return jsonError("levels の形が不正です", 400);
  const pick = (src, grades) => Object.fromEntries(grades.map(([k]) => {
    const a = src[k];
    return [k, isObj(a) && (a.level == null || (Number.isFinite(a.level) && a.level >= 0 && a.level <= 12)) && Number.isInteger(a.n) && a.n >= 0
      ? { level: a.level ?? null, n: a.n } : { level: null, n: 0 }];
  }));
  try {
    const saved = await saveNarLevels(context.env.DB, {
      v: l.v, from: String(l.from || ""), to: String(l.to || ""), pairs: Number.isInteger(l.pairs) ? l.pairs : 0, beta: Number.isFinite(l.beta) ? l.beta : null,
      jra: pick(l.jra, JRA_LEVEL_GRADES), nar: pick(l.nar, NAR_GRADES), ovs: pick(l.ovs, OVS_LEVEL_GRADES),
      cond: cleanCondLevels(l.cond), // 条件戦の段(2026-12-30。_lib/class-levels.js)
    });
    return Response.json({ ok: true, ...saved });
  } catch (e) {
    console.error("grade levels save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
