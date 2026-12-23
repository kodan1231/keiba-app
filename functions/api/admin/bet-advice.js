import { requireAdmin } from "../_shared.js";
import { loadBetAdviceTable } from "../_lib/bet-advice-table.js";

// 管理者向け: おすすめの買い目の一覧(2026-12-23。docs/design/screens.md「おすすめの買い目」)。
// 夜間の計算(scripts/pace-nightly.mjs 2a。今すぐ計算でも)が作って app_settings の1行(bet_advice)に保存した表を返すだけ。
// GET /api/admin/bet-advice → { table: { v, races, computed_at, jra: { "硬|高": { n, skip, bets, all } }, nar } | null }
// D1: 主キーで1行(数KB)。管理画面の「重賞・予想」タブを開いたときだけ
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  return Response.json({ table: await loadBetAdviceTable(context.env.DB, { fresh: true }) });
}
