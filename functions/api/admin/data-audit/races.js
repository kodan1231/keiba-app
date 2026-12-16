import { requireAdmin, jsonError, readJsonBody } from "../../_shared.js";
import { raceAuditCodes } from "../../_lib/data-audit.js";

// 管理者向け: 指定したレースの不足を、データ点検と同じ規則でその場で調べる(2026-12-16。docs/design/data-audit.md
// 「まとめて取り込みの結果の欄」)。レース管理画面の netkeiba まとめて取り込みの選ぶ画面が、表に出す登録済みのレースについて呼ぶ。
//   POST { race_ids: [数値, …] }(最大 MAX_IDS 件)→ { ok, audits: { [race_id]: 点検コードの配列(空なら不足なし) } }
// D1 の読み取り: races は主キーで指定の件数だけ、race_results は一意制約 (race_id, horse_number) の索引で該当レースの行だけ
// (1レース十数頭 × 最大 MAX_IDS 件 ≒ 多くて約1,700行)。画面を開くのは1日に数回なので、1日あたり数千〜1万行
const MAX_IDS = 120;
const CHUNK = 90; // IN 句の ? は 1文につき最大 90 個(D1 の上限 100)

export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const ids = [...new Set((Array.isArray(data?.race_ids) ? data.race_ids : [])
    .map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length > MAX_IDS) return jsonError(`race_ids は ${MAX_IDS} 件までです`, 400);
  if (!ids.length) return Response.json({ ok: true, audits: {} });
  const db = context.env.DB;
  // IN 句の ? の数: 1文につき最大 CHUNK(90)件。ids は最大 MAX_IDS(120)件なので、それぞれ最大2文
  const stmts = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const q = part.map(() => "?").join(",");
    stmts.push(db.prepare(`SELECT id, track, course_type, distance, track_condition, weather, finish_order, payouts FROM races WHERE id IN (${q})`).bind(...part));
    stmts.push(db.prepare(`SELECT race_id, status, jockey, time_text, corner_positions, final_furlong_time, win_popularity, body_weight, body_weight_change, win_odds FROM race_results WHERE race_id IN (${q})`).bind(...part));
  }
  const res = await db.batch(stmts);
  const races = [], results = [];
  res.forEach((r, i) => (i % 2 === 0 ? races : results).push(...(r.results || [])));
  return Response.json({ ok: true, audits: raceAuditCodes(races, results) });
}
