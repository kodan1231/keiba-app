import { jsonError } from "../_shared.js";
import { loadUserSummary } from "../_lib/user-summary.js";

// 集計画面「個人成績」の先頭の「総括」(2026-12-29 ユーザー要望。docs/design/stats-rules.md「総括」)。
// GET /api/stats/summary → 本人の { computed_at, v, from, to, recent_from, all, recent }。まだ無ければ { none: true }。
// 夜間の計算が保存した app_settings の1行(key: user_summary:<本人の user_id>)を読むだけ(D1: 主キーで1行)。
// 本人の分だけ(他の利用者の総括は読めない)。ログインしている人だけ(ゲストは使えない)
export async function onRequestGet(context) {
  const userId = Number(context.data?.userId);
  if (!Number.isInteger(userId) || userId <= 0) return jsonError("ログインが必要です", 401);
  const summary = await loadUserSummary(context.env.DB, userId);
  if (!summary) return Response.json({ none: true });
  return Response.json(summary, { headers: { "Cache-Control": "private, max-age=300" } });
}
