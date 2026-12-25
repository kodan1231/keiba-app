import { requireAdmin, readJsonBody, jsonError } from "../_shared.js";
import { loadBetAdviceTable } from "../_lib/bet-advice-table.js";
import { loadAdviceMarks, saveAdviceMarks, adviceMarkKey } from "../_lib/bet-advice-marks.js";

// 管理者向け: おすすめの買い目の一覧(2026-12-23。docs/design/screens.md「おすすめの買い目」)。
// 夜間の計算(scripts/pace-nightly.mjs 2a。今すぐ計算でも)が作って app_settings の1行(bet_advice)に保存した表を返すだけ。
// GET /api/admin/bet-advice → { table: { v, races, computed_at, jra: { "硬|高": { n, skip, bets, all } }, nar } | null,
//   marks: ["jra|硬|高", …](2026-12-25。馬券購入画面のレース一覧に「推」を出す組) }
// D1: 主キーで2行(数KB)。管理画面の「重賞・予想」タブを開いたときだけ
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const [table, marks] = await Promise.all([loadBetAdviceTable(db, { fresh: true }), loadAdviceMarks(db, { fresh: true }).catch(() => new Set())]);
  return Response.json({ table, marks: [...marks].sort() });
}

// POST /api/admin/bet-advice { key: "jra|硬|高", on: true|false } → { marks }(2026-12-25。1行の「推」のオンオフ)
// D1: 主キーで1行読み、1行書く
export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const key = typeof data?.key === "string" ? data.key : "";
  if (!adviceMarkKey(...key.split("|"))) return jsonError("key が不正です", 400);
  const db = context.env.DB;
  const marks = await loadAdviceMarks(db, { fresh: true });
  if (data.on) marks.add(key);
  else marks.delete(key);
  return Response.json({ marks: await saveAdviceMarks(db, marks) });
}
