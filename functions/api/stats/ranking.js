import { jsonError } from "../_shared.js";
import { loadUserRanking } from "../_lib/user-ranking.js";

// 集計画面「ランキング」タブ(2026-12-12 ユーザー要望。docs/design/stats-rules.md「ランキング」)。
// GET /api/stats/ranking → { computed_at, year, month, min_races, periods: { all|year|month: [{ name, races, hits, hit_rate, rate }] }, me }
// 夜間の計算が保存した app_settings の1行を読むだけ(D1: 主キーで1行)。まだ無ければ { none: true }。
// me は自分のユーザー名(画面で自分の行を強調するため)。ログインしている人だけ(ゲストは使えない)
export async function onRequestGet(context) {
  const username = context.data?.username;
  if (!context.data?.userId || !username) return jsonError("ログインが必要です", 401);
  const ranking = await loadUserRanking(context.env.DB);
  if (!ranking) return Response.json({ none: true, me: username });
  return Response.json({ ...ranking, me: username }, { headers: { "Cache-Control": "private, max-age=60" } });
}
