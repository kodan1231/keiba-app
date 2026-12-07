import { requireAdmin } from "../_shared.js";
import { loadPopularityReview } from "../_lib/popularity.js";

// 管理者向け: 予想人気の検証(2026-12-07。docs/design/screens.md「予想人気の検証」)。
// 夜間の計算(scripts/pace-nightly.mjs 2a)が数えて app_settings の1行(popularity_review)に保存したものを返すだけ。
// GET /api/admin/popularity-review → { review: { from, to, races, horses, summary, groups, misses, computed_at } | null }
// D1: 主キーで1行(約50KB)。管理画面の「重賞・予想」タブを開いたときだけ
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  return Response.json({ review: await loadPopularityReview(context.env.DB) });
}
