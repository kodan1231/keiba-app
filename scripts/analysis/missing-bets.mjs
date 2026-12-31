// 今日の D1 の使用量と、ある利用者が 10月以降の中央・南関東でまだ買っていないレースの数を数える(2026-12-31 ユーザー要望。読み取りだけ。件数しか出さない)。
// 使用量が50%を超えていれば D1 は読まずに止まる。読む行: 利用者の購入(user_id, race_date の範囲)+ races(race_date の範囲)
import { createD1Rest } from "../lib/d1-rest.mjs";
import { loadD1Usage } from "../../functions/api/_lib/d1-usage.js";
const FROM = "2026-10-01", USER = process.argv[2], TOKEN = process.env.CF_D1_TOKEN;
const JRA = ["東京", "中山", "阪神", "京都", "中京", "小倉", "福島", "新潟", "札幌", "函館"], SK = ["大井", "川崎", "船橋", "浦和"];
const u = await loadD1Usage(TOKEN);
if (!u.ok) throw new Error(`使用量が取れない: ${u.error}`);
const r = u.total.rowsRead / u.limits.rowsRead, w = u.total.rowsWritten / u.limits.rowsWritten;
console.log(`D1 の使用量 ${u.date}(UTC): 読み取り ${u.total.rowsRead}(${(r * 100).toFixed(1)}%)・書き込み ${u.total.rowsWritten}(${(w * 100).toFixed(1)}%)`);
if (r > 0.5 || w > 0.5) { console.log("50%を超えているので止める"); process.exit(0); }
const db = createD1Rest({ accountId: "c3dc56a1eaad703f636e2a990aaa7d1c", databaseId: "82cd3353-2185-4c83-bcde-4cf8db2b905b", token: TOKEN }); // d1-usage.js と同じ
let read = 0;
const all = async (sql, ...b) => { const x = await db.prepare(sql).bind(...b).all(); read += Number(x.meta.rows_read) || 0; return x.results; };
const [user] = await all("SELECT id FROM users WHERE username = ?", USER);
if (!user) throw new Error("利用者がいない");
const tickets = await all("SELECT race_id, COUNT(*) AS n, SUM(amount) AS yen, SUM(payout IS NULL) AS open FROM tickets WHERE user_id = ? AND race_date >= ? GROUP BY race_id", user.id, FROM);
const by = new Map(tickets.map((t) => [Number(t.race_id), t]));
const races = await all("SELECT id, race_date, track, course_type, finish_order IS NOT NULL AND finish_order NOT IN ('', '[]') AS done, payouts, entries FROM races WHERE race_date >= ? ORDER BY race_date", FROM);
const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10), T = {};
for (const x of races) {
  const area = JRA.includes(x.track) ? "中央" : SK.includes(x.track) ? "南関東" : null;
  if (!area) continue;
  const c = (T[`${area} ${x.race_date.slice(0, 7)}`] ||= { 全レース: 0, 購入あり: 0, 払戻が未計算: 0, 購入なし: 0, "うち結果あり": 0, "うち結果なしの過去": 0, "うち今日以降": 0, "うち障害": 0, "うち馬番なし": 0 }), t = by.get(Number(x.id));
  c.全レース++;
  if (t) { c.購入あり++; if (x.done && t.open) c.払戻が未計算++; continue; }
  c.購入なし++;
  if (x.done) c.うち結果あり++; else if (x.race_date >= today) c.うち今日以降++; else c.うち結果なしの過去++;
  if (x.course_type === "障害") c.うち障害++;
  let e = []; try { e = JSON.parse(x.entries || "[]"); } catch { /* 空として数える */ }
  if (!e.some((h) => h.horse_number)) c.うち馬番なし++;
}
for (const [k, c] of Object.entries(T).sort()) console.log(`${k}: ${Object.entries(c).map(([a, b]) => `${a} ${b}`).join("・")}`);
const n = tickets.map((t) => Number(t.n)), yen = tickets.map((t) => Number(t.yen)).sort((a, b) => a - b);
console.log(`今の購入: ${tickets.length}レース・1レース平均 ${(n.reduce((a, b) => a + b, 0) / n.length).toFixed(1)}点・1レースの額の中央値 ${yen[yen.length >> 1]}円(読んだ行 ${read})`);
