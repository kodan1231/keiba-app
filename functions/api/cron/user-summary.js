import { readJsonBody, jsonError, runBatchInChunks } from "../_shared.js";
import { USER_SUMMARY_PREFIX, USER_SUMMARY_VERSION } from "../_lib/user-summary.js";

// 夜間の計算(scripts/pace-nightly.mjs の 3.)が Node で数えた、集計画面「個人成績」の「総括」を利用者ごとに保存する(2026-12-29。
// docs/design/stats-rules.md「総括」)。POST /api/cron/user-summary(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { summaries: [{ user_id, summary: { v, from, to, recent_from, all, recent } }] } → { ok, saved, computed_at }
// D1: 書き込みは利用者1人につき app_settings の1行(登録者の数。200件ずつまとめて)。読み取りは無し
const MAX_USERS = 5000;
const MAX_BYTES = 200000; // 1人分の上限(今は約20KB。全体・中央・地方 × 全期間・直近3か月)
export async function onRequestPost(context) {
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const list = data?.summaries;
  if (!Array.isArray(list) || list.length > MAX_USERS) return jsonError("summaries が不正です", 400);
  const now = new Date().toISOString();
  const stmts = [];
  for (const x of list) {
    const uid = Number(x?.user_id);
    const s = x?.summary;
    if (!Number.isInteger(uid) || uid <= 0 || !s || typeof s !== "object" || s.v !== USER_SUMMARY_VERSION || !s.all || typeof s.all !== "object") return jsonError("summary が不正です", 400);
    const value = JSON.stringify({ computed_at: now, ...s });
    if (value.length > MAX_BYTES) return jsonError("summary が大きすぎます", 400);
    stmts.push(context.env.DB.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(`${USER_SUMMARY_PREFIX}${uid}`, value, now));
  }
  await runBatchInChunks(context.env.DB, stmts, 200);
  return Response.json({ ok: true, saved: stmts.length, computed_at: now });
}
