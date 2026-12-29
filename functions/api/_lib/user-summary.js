import { readSetting, saveComputedSetting } from "./app-settings.js";
import { classifyRace } from "./race-classification.js";
import { JRA_TRACKS } from "../../../public/race-class.js";
// 集計画面「個人成績」の先頭の「総括」(2026-12-29 ユーザー要望「的中したパターン、外したパターンなどを含め総括」
// 「どのような買い方をしているか、どのように変えていれば回収率が上がっていたか」。docs/design/stats-rules.md「総括」)。
// 夜間の計算(scripts/pace-nightly.mjs の 3.。ランキングと同じ読み取り)が利用者ごとに数え、POST /api/cron/user-summary で
// app_settings の1行(key: user_summary:<user_id>)に保存する。画面は GET /api/stats/summary で本人の1行だけを読み、文章は画面が組み立てる
// (public/stats-summary.js。文の言い回しを変えても数え直さなくてよいように、ここでは数だけを持つ)。
//
// 数える対象: アプリでの購入(tickets)と CSV 取込の明細。払戻が確定したもの(payout が null でない)だけ。返還(refunded)と取りやめのレースは除く。
// 期間: 全期間(all)と直近3か月(recent。今日〈日本時間〉の90日前から)。
// 結果はレースの確定の人気・着順・払戻レート(後から見た値。購入した時点のオッズではない)。
//
// 軸 = そのレースで利用者が買った馬のうち、購入金額をいちばん多く乗せた馬(1点の金額を組の頭数で割って各馬に足す。枠連は除く)。
// 「こうしていれば」の試算(whatif)は同じレース・同じ金額での置き換え:
//   axis_fuku: そのレースの購入金額を全部、軸の複勝に(軸が取消・除外なら返還 = 金額のまま)
//   axis_wide: 軸から、次に多く乗せた馬(最大3頭)へのワイドに等分
//   simple:    単勝・複勝・ワイドの点だけ買っていたら(他の点を買わない)
//   no_trio:   三連複・三連単・馬単を買わなかったら
//   no_long:   7番人気以下の馬を含む組(2頭以上の券種)を買わなかったら
export const USER_SUMMARY_PREFIX = "user_summary:";
export const USER_SUMMARY_VERSION = 1;
export const SUMMARY_RECENT_DAYS = 90;
const TRIO = new Set(["sanrenpuku", "sanrentan"]);
const SIMPLE = new Set(["tan", "fuku", "wide"]);
const JRA = new Set(JRA_TRACKS);
const GRADE_RE = /G[1-3]|Jpn[1-3]|JpnI|G[ⅠⅡⅢ]|Ｇ[ⅠⅡⅢ１２３]/;

function parseJson(v) {
  if (v == null || typeof v === "object") return v;
  try { return JSON.parse(v); } catch { return null; }
}
function horseNumbersOf(sel) {
  const a = Array.isArray(sel) ? sel : parseJson(sel);
  if (!Array.isArray(a)) return [];
  return a.map((o) => Number(o?.horse_number)).filter((n) => Number.isInteger(n) && n > 0);
}
function rateOf(payouts, type, nums) {
  const list = payouts?.[type];
  if (!Array.isArray(list)) return null;
  const want = [...nums].sort((x, y) => x - y).join("-");
  for (const e of list) {
    const c = (Array.isArray(e?.combo) ? e.combo : []).map(Number).sort((x, y) => x - y).join("-");
    if (c === want) return Number(e.rate) || 0;
  }
  return 0;
}
const popBand = (p) => (p == null ? null : p === 1 ? "1" : p <= 3 ? "2-3" : p <= 6 ? "4-6" : "7-");
const finBand = (f) => (f == null ? null : f === 1 ? "1" : f <= 3 ? "2-3" : f <= 5 ? "4-5" : "6-");
const weakBand = (p) => (p == null ? null : p <= 3 ? "1-3" : p <= 6 ? "4-6" : p <= 9 ? "7-9" : "10-");
const trioBand = (n) => (n <= 6 ? "1-6" : n <= 18 ? "7-18" : n <= 36 ? "19-36" : "37-");
const amountBand = (a) => (a <= 1000 ? "-1000" : a <= 3000 ? "-3000" : a <= 6000 ? "-6000" : a <= 10000 ? "-10000" : "10001-");
const addRace = (m, k, a, p) => { if (k == null) return; const o = m[k] || (m[k] = { r: 0, a: 0, p: 0, h: 0 }); o.r++; o.a += a; o.p += p; if (p > 0) o.h++; };
const addPoint = (m, k, x) => { if (k == null) return; const o = m[k] || (m[k] = { n: 0, a: 0, p: 0, hn: 0 }); o.n++; o.a += x.a; o.p += x.p; if (x.p > 0) o.hn++; };

// 1人・1期間の点(points)を数える。info: race_id → { jra, graded, payouts, res: Map(馬番 → { fin, pop, out }) }
function summarizeSection(points, info) {
  const byRace = new Map();
  for (const x of points) { let l = byRace.get(x.race); if (!l) byRace.set(x.race, (l = [])); l.push(x); }
  const s = {
    races: 0, points: points.length, amount: 0, payout: 0, hit_races: 0, plus_races: 0,
    bt: {}, region: {}, graded: {}, axis_pop: {}, axis_fin: {}, axis_pop_fin: {}, weak_pop: {}, trio_points: {}, race_amount: {}, race_bt: {},
    axis_in_loss: { r: 0, a: 0, p: 0 }, axis_out: { r: 0, a: 0, p: 0 },
    whatif: {}, top_hits: [],
  };
  const wf = { axis_fuku: { r: 0, a: 0, p: 0 }, axis_wide: { r: 0, a: 0, p: 0 } };
  const raceRows = [];
  for (const [rid, list] of byRace) {
    const ri = info.get(rid);
    const a = list.reduce((t, x) => t + x.a, 0), p = list.reduce((t, x) => t + x.p, 0);
    s.races++; s.amount += a; s.payout += p;
    if (p > 0) s.hit_races++;
    if (p > a) s.plus_races++;
    for (const x of list) {
      addPoint(s.bt, x.bt, x);
      if (x.h.length >= 2 && x.bt !== "wakuren" && ri) {
        const pops = x.h.map((h) => ri.res.get(h)?.pop);
        if (pops.every((v) => v != null)) addPoint(s.weak_pop, weakBand(Math.max(...pops)), x);
      }
    }
    addRace(s.region, JRA.has(list[0].track) ? "jra" : "nar", a, p);
    addRace(s.graded, ri?.graded ? "graded" : "other", a, p);
    addRace(s.race_amount, amountBand(a), a, p);
    addRace(s.race_bt, String(Math.min(new Set(list.map((x) => x.bt)).size, 5)), a, p);
    const trio = list.filter((x) => TRIO.has(x.bt));
    if (trio.length) { const ta = trio.reduce((t, x) => t + x.a, 0), tp = trio.reduce((t, x) => t + x.p, 0); addRace(s.trio_points, trioBand(trio.length), ta, tp); }
    // 軸
    const w = new Map();
    for (const x of list) if (x.bt !== "wakuren" && x.h.length) for (const h of x.h) w.set(h, (w.get(h) || 0) + x.a / x.h.length);
    const order = [...w.entries()].sort((u, v) => v[1] - u[1]).map((e) => e[0]);
    const axis = order[0];
    const ar = axis != null ? ri?.res.get(axis) : null;
    if (ar && !ar.out && ar.fin != null) {
      const pb = popBand(ar.pop), fb = finBand(ar.fin);
      addRace(s.axis_pop, pb, a, p);
      addRace(s.axis_fin, fb, a, p);
      if (pb) addRace(s.axis_pop_fin, `${pb}|${fb}`, a, p);
      const tgt = ar.fin <= 3 ? (p < a ? s.axis_in_loss : null) : s.axis_out;
      if (tgt) { tgt.r++; tgt.a += a; tgt.p += p; }
    }
    // 試算: 軸の複勝・軸からのワイド
    if (ar && ri?.payouts) {
      const fr = ar.out ? 100 : rateOf(ri.payouts, "fuku", [axis]);
      if (fr != null) { wf.axis_fuku.r++; wf.axis_fuku.a += a; wf.axis_fuku.p += Math.floor(a * fr / 100); }
      const partners = order.slice(1, 4);
      if (partners.length && !ar.out) {
        let wp = 0, ok = true;
        for (const h of partners) {
          const hr = ri.res.get(h);
          const r = hr?.out ? 100 : rateOf(ri.payouts, "wide", [axis, h]);
          if (r == null) { ok = false; break; }
          wp += (a / partners.length) * r / 100;
        }
        if (ok) { wf.axis_wide.r++; wf.axis_wide.a += a; wf.axis_wide.p += Math.floor(wp); }
      }
    }
    raceRows.push({ rid, a, p, date: list[0].date, track: list[0].track, num: list[0].num, name: ri?.name || "" });
  }
  // 試算: 買わなかった点を除く
  const sub = (f) => { const l = points.filter(f); return { a: l.reduce((t, x) => t + x.a, 0), p: l.reduce((t, x) => t + x.p, 0) }; };
  s.whatif = {
    ...wf,
    simple: sub((x) => SIMPLE.has(x.bt)),
    no_trio: sub((x) => !TRIO.has(x.bt) && x.bt !== "umatan"),
    no_long: sub((x) => {
      if (x.h.length < 2 || x.bt === "wakuren") return true;
      const ri = info.get(x.race);
      return !x.h.some((h) => (ri?.res.get(h)?.pop ?? 0) >= 7);
    }),
  };
  s.top_hits = raceRows.filter((r) => r.p > 0).sort((u, v) => v.p - u.p).slice(0, 3)
    .map((r) => ({ date: r.date, track: r.track, race_number: r.num, race_name: r.name, amount: r.a, payout: r.p }));
  return s;
}

// 各レースの結果の情報(info)を作る。races: Map(id → { track, race_name, class_flags, payouts, race_date }),
// results: [{ race_id, horse_number, status, finish_position, win_popularity }](買ったレースの分だけでよい)
export function buildSummaryRaceInfo(races, results, gradedMap) {
  const info = new Map();
  for (const [id, r] of races) {
    const cls = gradedMap ? classifyRace(gradedMap, r) : null;
    const graded = cls?.category === "graded" || (!JRA.has(String(r.track || "").trim()) && GRADE_RE.test(`${r.race_name || ""} ${r.class_flags || ""}`));
    info.set(Number(id), { name: r.race_name || "", graded, payouts: parseJson(r.payouts), res: new Map() });
  }
  for (const x of results) {
    const ri = info.get(Number(x.race_id));
    if (!ri) continue;
    const st = String(x.status || "finished");
    ri.res.set(Number(x.horse_number), { fin: x.finish_position == null ? null : Number(x.finish_position), pop: x.win_popularity == null ? null : Number(x.win_popularity), out: st === "scratched" || st === "excluded" });
  }
  return info;
}

// tickets / imported: computeUserRanking と同じ形({ user_id, race_id, race_date, track, race_number, bet_type, amount, payout, refunded?, selections })
// info: buildSummaryRaceInfo の戻り値。cancelled: Set(取りやめのレース)。today: "YYYY-MM-DD"(日本時間)
// → Map(user_id → { v, from, to, recent_from, all, recent })。確定した購入が無い利用者は入れない
export function computeUserSummaries({ tickets, imported, info, cancelled, today }) {
  const recentFrom = new Date(Date.parse(`${today}T00:00:00Z`) - SUMMARY_RECENT_DAYS * 86400000).toISOString().slice(0, 10);
  const byUser = new Map();
  const push = (t) => {
    if (t.payout == null || t.refunded || t.race_id == null) return;
    const race = Number(t.race_id);
    if (cancelled?.has(race)) return;
    const uid = Number(t.user_id);
    let l = byUser.get(uid);
    if (!l) byUser.set(uid, (l = []));
    l.push({ race, date: String(t.race_date || "").slice(0, 10), track: String(t.track || "").trim(), num: Number(t.race_number) || null, bt: String(t.bet_type || ""), h: horseNumbersOf(t.selections), a: Number(t.amount) || 0, p: Number(t.payout) || 0 });
  };
  for (const t of tickets || []) push(t);
  for (const t of imported || []) push(t);
  const out = new Map();
  for (const [uid, points] of byUser) {
    const dates = points.map((x) => x.date).filter(Boolean).sort();
    const recent = points.filter((x) => x.date >= recentFrom);
    out.set(uid, {
      v: USER_SUMMARY_VERSION, from: dates[0] || null, to: dates.at(-1) || null, recent_from: recentFrom,
      all: summarizeSection(points, info),
      recent: recent.length ? summarizeSection(recent, info) : null,
    });
  }
  return out;
}

export async function saveUserSummary(db, userId, summary) {
  return saveComputedSetting(db, `${USER_SUMMARY_PREFIX}${Number(userId)}`, summary);
}
export async function loadUserSummary(db, userId) {
  return readSetting(db, `${USER_SUMMARY_PREFIX}${Number(userId)}`);
}
