import { readJsonBody, jsonError } from "../_shared.js";
import { saveAdviceActual } from "../_lib/bet-advice-actual.js";
import { invalidateMemo } from "../_lib/memo-cache.js";
import { BET_ADVICE_KEY } from "../_lib/bet-advice-table.js";

// 夜間の計算(scripts/pace-nightly.mjs の 3.)が数えた、おすすめの買い目の「実際の購入の回収率」を保存する(2026-12-29。_lib/bet-advice-actual.js)。
// POST /api/cron/bet-advice-actual(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { actual: { users: [名前], races, cells: { "jra|荒|": { n, a, p, hit } } } } → { ok, computed_at }
// D1: app_settings の1行を書く(数KB)。読み取りは無し
const MAX_CELLS = 30; // 中央・地方 × 硬・無印・荒 × 高・中・低 = 18
export async function onRequestPost(context) {
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const a = data?.actual;
  if (!a || typeof a !== "object" || !a.cells || typeof a.cells !== "object" || Array.isArray(a.cells)) return jsonError("actual が不正です", 400);
  const cells = {};
  for (const [k, c] of Object.entries(a.cells).slice(0, MAX_CELLS)) {
    if (!/^(jra|nar)\|(硬|荒|)\|(高|低|)$/.test(k)) return jsonError("cells のキーが不正です", 400);
    const n = Number(c?.n), amt = Number(c?.a), p = Number(c?.p), hit = Number(c?.hit);
    if (![n, amt, p, hit].every((v) => Number.isFinite(v) && v >= 0)) return jsonError("cells の値が不正です", 400);
    cells[k] = { n, a: amt, p, hit };
  }
  const users = Array.isArray(a.users) ? a.users.filter((s) => typeof s === "string").slice(0, 20) : [];
  const saved = await saveAdviceActual(context.env.DB, { users, races: Number(a.races) || 0, cells });
  invalidateMemo(BET_ADVICE_KEY);
  return Response.json({ ok: true, ...saved });
}
