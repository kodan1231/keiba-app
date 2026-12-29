import { requireAdmin, readJsonBody, jsonError } from "../_shared.js";
import { loadBetAdviceTable } from "../_lib/bet-advice-table.js";
import { loadAdviceMarks, saveAdviceMarks, adviceMarkKey } from "../_lib/bet-advice-marks.js";
import { loadActualUsers, saveActualUsers } from "../_lib/bet-advice-actual.js";
import { invalidateMemo } from "../_lib/memo-cache.js";

// 管理者向け: おすすめの買い目の一覧(2026-12-23。docs/design/screens.md「おすすめの買い目」)。
// 夜間の計算(scripts/pace-nightly.mjs 2a。今すぐ計算でも)が作って app_settings の1行(bet_advice)に保存した表を返すだけ。
// GET /api/admin/bet-advice → { table: { v, races, computed_at, jra: { "硬|高": { n, skip, bets, all } }, nar } | null,
//   marks: ["jra|硬|高", …](2026-12-25。馬券購入画面のレース一覧に「推」を出す組) }
// D1: 主キーで2行(数KB)。管理画面の「重賞・予想」タブを開いたときだけ
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const [table, marks, actualUsers] = await Promise.all([loadBetAdviceTable(db, { fresh: true }), loadAdviceMarks(db, { fresh: true }).catch(() => new Set()), loadActualUsers(db).catch(() => [])]);
  // actual_users(2026-12-29): 「推」「非推奨」を決める実際の購入を数える利用者。table.actual がその回収率(夜間の計算の「3.」で数える)
  return Response.json({ table, marks: [...marks].sort(), actual_users: actualUsers });
}

// POST /api/admin/bet-advice { key: "jra|硬|高", on: true|false } → { marks }(2026-12-25。1行の「推」のオンオフ)
// D1: 主キーで1行読み、1行書く
export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  // POST { actual_users: ["aitestuser", …] }(2026-12-29): 実際の購入を数える利用者を保存。登録者だけ受け付ける(users を名前で引く。最大20人)
  if (Array.isArray(data?.actual_users)) {
    const names = [...new Set(data.actual_users.map((s) => String(s).trim()).filter(Boolean))].slice(0, 20);
    if (names.length) {
      const { results } = await context.env.DB.prepare(`SELECT username FROM users WHERE username IN (${names.map(() => "?").join(",")})`).bind(...names).all(); // 最大20件
      const known = new Set((results || []).map((r) => r.username));
      const unknown = names.filter((n) => !known.has(n));
      if (unknown.length) return jsonError(`登録されていない利用者です: ${unknown.join("・")}`, 400);
    }
    const saved = await saveActualUsers(context.env.DB, names);
    invalidateMemo("bet_advice");
    return Response.json({ actual_users: saved });
  }
  const key = typeof data?.key === "string" ? data.key : "";
  if (!adviceMarkKey(...key.split("|"))) return jsonError("key が不正です", 400);
  const db = context.env.DB;
  const marks = await loadAdviceMarks(db, { fresh: true });
  if (data.on) marks.add(key);
  else marks.delete(key);
  return Response.json({ marks: await saveAdviceMarks(db, marks) });
}
