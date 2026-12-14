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
// 馬券別(2026-12-12 ユーザー要望): 各行の bt に券種ごとの { share: 購入金額の割合(%), races, hits, hit_rate, rate }。
//   share はその券種を買っていれば必ず出す。hit_rate・rate はその券種の的中率の分母のレースが MIN_RACES 以上のときだけ(足りなければ null)。
//   券種の的中率は「その券種を買ったレースのうち、その券種の馬券が当たったレース」(個人成績の馬券種別の表と同じ)
// 騎手・馬(2026-12-14 ユーザー要望): popular[期間] = { jockey_amount, jockey_races, horse_amount, horse_races }(各トップ POPULAR_TOP_N。
//   要素は { name, amount, races })。登録者全員の購入の合計。
//   amount = その騎手・馬を含む馬券の購入金額の合計(1枚に複数の馬・騎手が絡めば、それぞれに全額。個人成績の騎手別・馬別と同じ)。
//   races = その騎手・馬を含む馬券が買われたレースの数(何人が何点買っても1レースは1回)。
//   馬は馬名を NFKC にして空白を除いた値、騎手は頭の減量の印(▲△☆★◇)を外して同じようにした値で突き合わせ、表示名は一番新しい購入の表記。
//   枠連(番号が枠番)と、馬名・騎手の無い選択は数えない。取りやめのレースも数える(購入はされたため)。登録者(users にいる人)の購入だけ

export const USER_RANKING_KEY = "user_ranking";
export const USER_RANKING_MIN_RACES = 10;
export const POPULAR_TOP_N = 10;
const JOCKEY_MARK_RE = /^[▲△☆★◇]+/;
const popKeyOf = (s) => String(s || "").normalize("NFKC").replace(/\s/g, "");
function selectionsOf(v) {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string" || !v) return [];
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
}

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
// tickets: [{ user_id, race_id, race_date, track, race_number, bet_type, amount, payout, refunded, selections? }]
// imported: [{ user_id, race_id, race_date, track, race_number, bet_type, amount, payout, selections? }](CSV 取込の明細にグループの項目を付けたもの)
// selections(JSON 文字列か配列。[{ horse_name, jockey, ... }])は騎手・馬のランキング用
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
    return u[period] || (u[period] = { amount: 0, payout: 0, races: new Map(), types: new Map() });
  };
  const typeBucket = (b, type) => {
    let x = b.types.get(type);
    if (!x) b.types.set(type, (x = { amount: 0, payout: 0, races: new Map() }));
    return x;
  };
  // period → { jockey: Map, horse: Map }(key → { name, date, amount, races: Set })
  const pop = { all: { jockey: new Map(), horse: new Map() }, year: { jockey: new Map(), horse: new Map() }, month: { jockey: new Map(), horse: new Map() } };
  const addPop = (map, key, name, date, amount, raceKey) => {
    let x = map.get(key);
    if (!x) map.set(key, (x = { name, date, amount: 0, races: new Set() }));
    if (date >= x.date) { x.date = date; x.name = name; }
    x.amount += amount;
    x.races.add(raceKey);
  };
  const addRace = (races, key, resultKnown, hit) => {
    const r = races.get(key) || { judged: false, hit: false };
    if (resultKnown) r.judged = true;
    if (hit) r.hit = true;
    races.set(key, r);
  };
  const add = (t, isImported) => {
    const uid = Number(t.user_id);
    if (!nameOf.has(uid)) return; // 登録者(users にいる人)だけ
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
    const type = String(t.bet_type || "") || "不明";
    // 騎手・馬(枠連は番号が枠番なので数えない)
    const jockeys = new Map();
    const horses = new Map();
    if (type !== "wakuren") {
      for (const s of selectionsOf(t.selections)) {
        const h = String(s?.horse_name || "").trim();
        const hk = popKeyOf(h);
        if (hk) horses.set(hk, h);
        const j = String(s?.jockey || "").trim().replace(JOCKEY_MARK_RE, "").trim();
        const jk = popKeyOf(j);
        if (jk) jockeys.set(jk, j);
      }
    }
    for (const p of periods) {
      for (const [k, n] of jockeys) addPop(pop[p].jockey, k, n, date, amount, key);
      for (const [k, n] of horses) addPop(pop[p].horse, k, n, date, amount, key);
    }
    for (const p of periods) {
      const b = bucket(uid, p);
      const tb = typeBucket(b, type);
      b.amount += amount;
      b.payout += payout;
      tb.amount += amount;
      tb.payout += payout;
      // 取りやめのレースは的中率に数えない。金額(全部返還)は回収率には入れる(個人成績と同じ)
      if (rid != null && cancelled.has(rid)) continue;
      addRace(b.races, key, resultKnown, hit);
      addRace(tb.races, key, resultKnown, hit);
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
      const { judged, hits } = countRaces(b.races);
      if (judged < USER_RANKING_MIN_RACES) continue;
      const bt = {};
      for (const [type, tb] of b.types) {
        if (!(tb.amount > 0)) continue;
        const c = countRaces(tb.races);
        const enough = c.judged >= USER_RANKING_MIN_RACES;
        bt[type] = {
          share: b.amount > 0 ? Math.round((tb.amount / b.amount) * 1000) / 10 : 0,
          races: c.judged,
          hits: c.hits,
          hit_rate: enough ? Math.round((c.hits / c.judged) * 1000) / 10 : null,
          rate: enough ? Math.round((tb.payout / tb.amount) * 1000) / 10 : null,
        };
      }
      rows.push({
        name: nameOf.get(uid),
        races: judged,
        hits,
        hit_rate: Math.round((hits / judged) * 1000) / 10,
        rate: b.amount > 0 ? Math.round((b.payout / b.amount) * 1000) / 10 : null,
        bt,
      });
    }
    out[period] = rows;
  }
  const popular = {};
  for (const period of ["all", "year", "month"]) {
    const top = (map, byAmount) => [...map.values()]
      .map((x) => ({ name: x.name, amount: x.amount, races: x.races.size }))
      .sort((a, b) => (byAmount ? b.amount - a.amount || b.races - a.races : b.races - a.races || b.amount - a.amount) || a.name.localeCompare(b.name, "ja"))
      .slice(0, POPULAR_TOP_N);
    const p = pop[period];
    popular[period] = { jockey_amount: top(p.jockey, true), jockey_races: top(p.jockey, false), horse_amount: top(p.horse, true), horse_races: top(p.horse, false) };
  }
  return { year, month, min_races: USER_RANKING_MIN_RACES, periods: out, popular };
}

function countRaces(races) {
  let judged = 0, hits = 0;
  for (const r of races.values()) { if (r.judged) { judged++; if (r.hit) hits++; } }
  return { judged, hits };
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
