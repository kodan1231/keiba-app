// 集計画面「ランキング」タブ(2026-12-12 ユーザー要望。docs/design/stats-rules.md「ランキング」)。
// 登録者全員の的中率・回収率の順位。夜間の計算(scripts/pace-nightly.mjs)が Node で数えて POST /api/cron/user-ranking で
// app_settings の1行(key: user_ranking)に保存し、画面は GET /api/stats/ranking でその1行を読むだけ。
//
// 数え方は個人成績(public/stats.js の computeGroupStats・computeHitRate)と同じ:
//   回収率 = 払戻(確定分)の合計 ÷ 購入の合計(未確定の購入も含む)
//   的中率 = レース単位。購入の払戻が入っているか、レースの結果(着順か払戻レート)が出ているレースを分母に、
//            払戻 > 0 の馬券(返還を除く)が1枚でもあるレースを的中とする。取りやめのレースは数えない
//   対象: アプリでの購入(tickets)と CSV 取込(imported_ticket_items。払戻は常に確定)。v10以前のレガシー取込(imported_tickets)は数えない
// 期間は通算・今年・今月(日本時間。レースの開催日で分ける)。的中率の分母のレースが MIN_RACES 以上の人だけ載せる。
// 名前はユーザー名をそのまま出す(ユーザー確認済み)。金額は出さない(レース数・的中率・回収率だけ)

export const USER_RANKING_KEY = "user_ranking";
export const USER_RANKING_MIN_RACES = 10;

// payouts(JSON 文字列 or オブジェクト)に実際の払戻レートが1件以上あるか(public/utils.js の hasSettledPayoutRates と同じ考え方)
function hasPayoutRates(payouts) {
  let p = payouts;
  if (typeof p === "string") { try { p = JSON.parse(p); } catch { return false; } }
  if (!p || typeof p !== "object") return false;
  return Object.entries(p).some(([k, v]) => k !== "refunds" && Array.isArray(v) && v.length > 0);
}
function hasFinishOrder(v) {
  return v != null && v !== "" && v !== "[]" && v !== "{}" && v !== "null";
}

// raceInfo: Map(race_id → { result: レースの結果が出ているか }) — 払戻が未確定の購入のレースだけでよい
// cancelled: Set(取りやめのレースの id)
// tickets: [{ user_id, race_id, race_date, track, race_number, amount, payout, refunded }]
// imported: [{ user_id, race_id, race_date, track, race_number, amount, payout }](CSV 取込の明細にグループの項目を付けたもの)
// users: [{ id, username }]、today: "YYYY-MM-DD"(日本時間)
export function computeUserRanking({ users, tickets, imported, raceInfo, cancelled, today }) {
  const year = today.slice(0, 4);
  const month = today.slice(0, 7);
  const nameOf = new Map(users.map((u) => [Number(u.id), String(u.username || "")]));
  // user → period → { amount, payout, races: Map(raceKey → { judged, hit }) }
  const acc = new Map();
  const bucket = (uid, period) => {
    let u = acc.get(uid);
    if (!u) acc.set(uid, (u = {}));
    return u[period] || (u[period] = { amount: 0, payout: 0, races: new Map() });
  };
  const add = (t, isImported) => {
    const uid = Number(t.user_id);
    if (!nameOf.has(uid)) return;
    const rid = t.race_id != null ? Number(t.race_id) : null;
    const date = String(t.race_date || "");
    const periods = ["all"];
    if (date.startsWith(year)) periods.push("year");
    if (date.startsWith(month)) periods.push("month");
    const amount = Number(t.amount) || 0;
    const settled = t.payout !== null && t.payout !== undefined;
    const payout = settled ? Number(t.payout) || 0 : 0;
    const key = rid != null ? `id:${rid}` : `${date}|${t.track || ""}|${t.race_number || ""}`;
    const resultKnown = isImported || settled || (rid != null && raceInfo.get(rid)?.result === true);
    const hit = settled && payout > 0 && !t.refunded;
    for (const p of periods) {
      const b = bucket(uid, p);
      b.amount += amount;
      b.payout += payout;
      // 取りやめのレースは的中率に数えない。金額(全部返還)は回収率には入れる(個人成績と同じ)
      if (rid != null && cancelled.has(rid)) continue;
      const r = b.races.get(key) || { judged: false, hit: false };
      if (resultKnown) r.judged = true;
      if (hit) r.hit = true;
      b.races.set(key, r);
    }
  };
  for (const t of tickets) add(t, false);
  for (const t of imported) add(t, true);

  const out = {};
  for (const period of ["all", "year", "month"]) {
    const rows = [];
    for (const [uid, u] of acc) {
      const b = u[period];
      if (!b) continue;
      let judged = 0, hits = 0;
      for (const r of b.races.values()) { if (r.judged) { judged++; if (r.hit) hits++; } }
      if (judged < USER_RANKING_MIN_RACES) continue;
      rows.push({
        name: nameOf.get(uid),
        races: judged,
        hits,
        hit_rate: Math.round((hits / judged) * 1000) / 10,
        rate: b.amount > 0 ? Math.round((b.payout / b.amount) * 1000) / 10 : null,
      });
    }
    out[period] = rows;
  }
  return { year, month, min_races: USER_RANKING_MIN_RACES, periods: out };
}

// 夜間の計算が読んだ races の行(id, finish_order, payouts)から raceInfo を作る
export function raceInfoOf(rows) {
  return new Map(rows.map((r) => [Number(r.id), { result: hasFinishOrder(r.finish_order) || hasPayoutRates(r.payouts) }]));
}

export async function saveUserRanking(db, ranking) {
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(USER_RANKING_KEY, JSON.stringify({ computed_at: now, ...ranking }), now).run();
  return { computed_at: now };
}

export async function loadUserRanking(db) {
  const row = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(USER_RANKING_KEY).first();
  if (!row?.value) return null;
  try { return JSON.parse(row.value); } catch { return null; }
}
