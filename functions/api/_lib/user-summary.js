import { readSetting, saveComputedSetting } from "./app-settings.js";
import { classifyRace, raceClassOf } from "./race-classification.js";
import { JRA_TRACKS } from "../../../public/race-class.js";
// 集計画面「個人成績」の先頭の「総括」(2026-12-29 ユーザー要望「的中したパターン、外したパターンなどを含め総括」
// 「どのような買い方をしているか、どのように変えていれば回収率が上がっていたか」。docs/design/stats-rules.md「総括」)。
// 夜間の計算(scripts/pace-nightly.mjs の 3.。ランキングと同じ読み取り)が利用者ごとに数え、POST /api/cron/user-summary で
// app_settings の1行(key: user_summary:<user_id>)に保存する。画面は GET /api/stats/summary で本人の1行だけを読み、文章は画面が組み立てる
// (public/stats-summary.js。文の言い回しを変えても数え直さなくてよいように、ここでは数だけを持つ)。
//
// 数える対象: アプリでの購入(tickets)と CSV 取込の明細。払戻が確定したもの(payout が null でない)だけ。返還(refunded)と取りやめのレースは除く。
// 期間: 全期間(all)と直近3か月(recent。今日〈日本時間〉の90日前から)。
// 中央・地方(2026-12-29 ユーザー要望「中央と地方でも分けて総括」): regions.jra / regions.nar に同じ形の { all, recent }(競馬場で分ける。JRA の10場が中央)。
// 結果はレースの確定の人気・着順・払戻レート(後から見た値。購入した時点のオッズではない)。
//
// 軸 = そのレースで利用者が買った馬のうち、購入金額をいちばん多く乗せた馬(1点の金額を組の頭数で割って各馬に足す。枠連は除く)。
// 「こうしていれば」の試算(whatif)は同じレース・同じ金額での置き換え:
//   axis_fuku: そのレースの購入金額を全部、軸の複勝に(軸が取消・除外なら返還 = 金額のまま)
//   axis_wide: 軸から、次に多く乗せた馬(最大3頭)へのワイドに等分
//   simple:    単勝・複勝・ワイドの点だけ買っていたら(他の点を買わない)
//   no_trio:   三連複・三連単・馬単を買わなかったら
//   no_long:   7番人気以下の馬を含む組(2頭以上の券種)を買わなかったら
//   flat:      全レースに同じ金額で張っていたら(総額は同じ。回収率 = 各レースの回収率の平均)
// 2026-12-29 ユーザー要望「複勝にすると、では芸がないので他の論点も」・仕様確認済み(4つとも):
//   金額の張り方: race_amount_rel(そのレースの金額 ÷ 本人の1レース平均。lt50/lt100/lt200/ge200)・flat・
//     tilt(同じ日の中で、それまでの収支がマイナス〈after_loss〉/0以上〈after_win〉のときの次のレース。日の中の順はレース番号→競馬場)
//   券種の置き換え: conv.{trio_to_puku|umaren_to_wide|wide_to_umaren|umatan_to_umaren} = { a, base_p〈実際〉, p〈置き換え〉 }
//     (三連単は同じ3頭の組ごとにまとめて三連複1点に同じ金額。ほかは1点ずつ同じ2頭で)
//   相手の数・軸のオッズ: partners(軸以外に金額を乗せた馬の数。1-2/3-4/5-6/7-)・axis_odds(軸の確定の単勝オッズ。<2/2-3/3-5/5-10/10-)
//   得意・苦手な条件: conds.{track|class|field|dist|surface|rnum}(レース単位)。
//   おすすめの買い方(2026-12-29 ユーザー要望「改善案をもっと具体的な買い方の提案に」): plan。1レースの予算を一定にし、本人の軸・相手の選び方はそのままで、
//     買い方の候補(PLAN_KEYS)を同じレースで試す。レースを日付で前半・後半に分け、両方で「今の買い方を同じ金額で」(act)を上回ったものだけを画面が勧める
//     (後から選んだ分だけよく見える偏りを避けるため。オッズの帯ごとに買い方を変える案は前半で決めて後半で試すと下がったので採らない)。
//     plan = { races, split_date, base: { a, b }〈実際の回収率〉, options: { キー: { a, b, all } }〈1レース同じ金額での回収率。a 前半・b 後半〉 }
//     PLAN_MIN_RACES 未満なら null
//     ◎との比較: pick.same / pick.diff(結果登録の直前の推奨馬の印 race_pick_records の◎と、本人の軸が同じか。diff には同じ金額を
//     本人の軸の複勝〈own_p〉・◎の複勝〈hon_p〉にしたときの払戻も)
export const USER_SUMMARY_PREFIX = "user_summary:";
export const USER_SUMMARY_VERSION = 1;
export const SUMMARY_RECENT_DAYS = 90;
const TRIO = new Set(["sanrenpuku", "sanrentan"]);
export const PLAN_MIN_RACES = 30;
// 買い方の候補。legs(軸, 相手〈金額の多い順〉) → [[予算の割合, 券種, 馬番の組]]。null はその買い方ができないレース(相手が足りない)
const comb2 = (a) => { const o = []; for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) o.push([a[i], a[j]]); return o; };
const PLAN_RECIPES = {
  fuku: (ax) => [[1, "fuku", [ax]]],
  tanfuku: (ax) => [[0.5, "tan", [ax]], [0.5, "fuku", [ax]]],
  wide3: (ax, pt) => (pt.length ? pt.slice(0, 3).map((h, _i, l) => [1 / l.length, "wide", [ax, h]]) : null),
  umaren3: (ax, pt) => (pt.length ? pt.slice(0, 3).map((h, _i, l) => [1 / l.length, "umaren", [ax, h]]) : null),
  trio4: (ax, pt) => { const c = comb2(pt.slice(0, 4)); return c.length ? c.map(([x, y]) => [1 / c.length, "sanrenpuku", [ax, x, y]]) : null; },
  fuku_wide: (ax, pt) => (pt.length ? [[0.5, "fuku", [ax]], ...pt.slice(0, 3).map((h, _i, l) => [0.5 / l.length, "wide", [ax, h]])] : null),
};
// 今の買い方との組み合わせ(mix_*: 予算の半分を左の買い方、半分を今の買い方)と、今の買い方の三連単→三連複・馬単→馬連(act_puku)
export const PLAN_KEYS = ["act", "act_puku", "fuku", "tanfuku", "wide3", "umaren3", "trio4", "fuku_wide", "mix_fuku", "mix_tanfuku", "mix_fuku_puku"];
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
  const ordered = type === "sanrentan" || type === "umatan";
  const norm = (a) => (ordered ? a : [...a].sort((x, y) => x - y)).join("-");
  const want = norm(nums);
  for (const e of list) {
    const c = norm((Array.isArray(e?.combo) ? e.combo : []).map(Number));
    if (c === want) return Number(e.rate) || 0;
  }
  return 0;
}
const popBand = (p) => (p == null ? null : p === 1 ? "1" : p <= 3 ? "2-3" : p <= 6 ? "4-6" : "7-");
const finBand = (f) => (f == null ? null : f === 1 ? "1" : f <= 3 ? "2-3" : f <= 5 ? "4-5" : "6-");
const weakBand = (p) => (p == null ? null : p <= 3 ? "1-3" : p <= 6 ? "4-6" : p <= 9 ? "7-9" : "10-");
const trioBand = (n) => (n <= 6 ? "1-6" : n <= 18 ? "7-18" : n <= 36 ? "19-36" : "37-");
const amountBand = (a) => (a <= 1000 ? "-1000" : a <= 3000 ? "-3000" : a <= 6000 ? "-6000" : a <= 10000 ? "-10000" : "10001-");
const relBand = (r) => (r < 0.5 ? "lt50" : r < 1 ? "lt100" : r < 2 ? "lt200" : "ge200");
const partnersBand = (n) => (n <= 2 ? "1-2" : n <= 4 ? "3-4" : n <= 6 ? "5-6" : "7-");
const oddsBand = (o) => (o == null || !(o > 0) ? null : o < 2 ? "<2" : o < 3 ? "2-3" : o < 5 ? "3-5" : o < 10 ? "5-10" : "10-");
const fieldBand = (n) => (!n ? null : n <= 8 ? "-8" : n <= 12 ? "9-12" : n <= 14 ? "13-14" : "15-");
const distBand = (d) => (!d ? null : d <= 1400 ? "-1400" : d <= 1800 ? "-1800" : d <= 2200 ? "-2200" : "2201-");
const rnumBand = (n) => (!n ? null : n <= 4 ? "1-4" : n <= 8 ? "5-8" : n <= 10 ? "9-10" : "11-12");
// クラス: 中央は新馬/未勝利/1勝/2勝/3勝/OP(OP・L・重賞)、地方は重賞/A/B/C/若駒(2・3歳)/その他
function classKeyOf(r, jra) {
  const s = `${r.class_flags || ""} ${r.race_name || ""}`.normalize("NFKC");
  if (jra) {
    if (/新馬/.test(s)) return "debut";
    const c = raceClassOf(r);
    return c === "maiden" ? "maiden" : c || null;
  }
  if (GRADE_RE.test(s) || raceClassOf(r) === "open") return "nar_graded";
  if (/(^|[^A-Z])A[1-4]?(?![A-Za-z])/.test(s)) return "nar_a";
  if (/(^|[^A-Z])B[1-4]?(?![A-Za-z])/.test(s)) return "nar_b";
  if (/(^|[^A-Z])C[1-4]?(?![A-Za-z])/.test(s)) return "nar_c";
  if (/[23]歳/.test(s)) return "nar_young";
  return "nar_other";
}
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
    race_amount_rel: {}, tilt: { after_loss: { r: 0, a: 0, p: 0 }, after_win: { r: 0, a: 0, p: 0 } },
    conv: {}, partners: {}, axis_odds: {},
    conds: { track: {}, class: {}, field: {}, dist: {}, surface: {}, rnum: {} },
    pick: { same: { r: 0, a: 0, p: 0 }, diff: { r: 0, a: 0, p: 0, own_p: 0, hon_p: 0 } },
  };
  const avgAmount = byRace.size ? points.reduce((t, x) => t + x.a, 0) / byRace.size : 0;
  const planRows = []; // { date, a, p, m: { キー: 1円あたりの払戻 } }
  let ratioSum = 0;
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
    if (avgAmount > 0) addRace(s.race_amount_rel, relBand(a / avgAmount), a, p);
    if (a > 0) ratioSum += p / a;
    if (ri) {
      const jra = JRA.has(list[0].track);
      addRace(s.conds.track, list[0].track || null, a, p);
      addRace(s.conds.class, classKeyOf(ri.race, jra), a, p);
      addRace(s.conds.field, fieldBand(ri.field), a, p);
      addRace(s.conds.dist, distBand(Number(ri.race.distance) || 0), a, p);
      addRace(s.conds.surface, ri.race.course_type || null, a, p);
      addRace(s.conds.rnum, rnumBand(list[0].num), a, p);
    }
    addRace(s.race_bt, String(Math.min(new Set(list.map((x) => x.bt)).size, 5)), a, p);
    const trio = list.filter((x) => TRIO.has(x.bt));
    if (trio.length) { const ta = trio.reduce((t, x) => t + x.a, 0), tp = trio.reduce((t, x) => t + x.p, 0); addRace(s.trio_points, trioBand(trio.length), ta, tp); }
    // 軸
    const w = new Map();
    for (const x of list) if (x.bt !== "wakuren" && x.h.length) for (const h of x.h) w.set(h, (w.get(h) || 0) + x.a / x.h.length);
    const order = [...w.entries()].sort((u, v) => v[1] - u[1]).map((e) => e[0]);
    const axis = order[0];
    const ar = axis != null ? ri?.res.get(axis) : null;
    if (order.length) addRace(s.partners, partnersBand(order.length - 1), a, p);
    if (ar && !ar.out) addRace(s.axis_odds, oddsBand(ar.odds), a, p);
    // ◎との比較(結果登録の直前の印があるレースだけ)
    const hon = ri?.honmei;
    if (hon != null && axis != null && ri?.payouts) {
      if (hon === axis) { s.pick.same.r++; s.pick.same.a += a; s.pick.same.p += p; }
      else {
        const d = s.pick.diff;
        d.r++; d.a += a; d.p += p;
        const ownR = ar?.out ? 100 : rateOf(ri.payouts, "fuku", [axis]) || 0;
        const honR = ri.res.get(hon)?.out ? 100 : rateOf(ri.payouts, "fuku", [hon]) || 0;
        d.own_p += Math.floor(a * ownR / 100); d.hon_p += Math.floor(a * honR / 100);
      }
    }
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
    // おすすめの買い方の試算(払戻レートの出ているレースだけ)
    if (ar && a > 0 && Array.isArray(ri?.payouts?.fuku) && ri.payouts.fuku.length) {
      const isOut = (h) => !!ri.res.get(h)?.out;
      const legRate = (legs) => {
        if (!legs) return null;
        let r = 0;
        for (const [sh, type, hs] of legs) r += sh * (hs.some(isOut) ? 1 : (rateOf(ri.payouts, type, hs) || 0) / 100);
        return r;
      };
      const pt = order.slice(1).filter((h) => ri.res.has(h));
      const m = { act: p / a };
      for (const [k, f] of Object.entries(PLAN_RECIPES)) m[k] = legRate(f(axis, pt));
      let pp = 0;
      for (const x of list) {
        if (x.bt === "sanrentan" && x.h.length === 3) pp += x.a * (x.h.some(isOut) ? 1 : (rateOf(ri.payouts, "sanrenpuku", x.h) || 0) / 100);
        else if (x.bt === "umatan" && x.h.length === 2) pp += x.a * (x.h.some(isOut) ? 1 : (rateOf(ri.payouts, "umaren", x.h) || 0) / 100);
        else pp += x.p;
      }
      m.act_puku = pp / a;
      m.mix_fuku = (m.fuku + m.act) / 2;
      m.mix_tanfuku = (m.tanfuku + m.act) / 2;
      m.mix_fuku_puku = (m.fuku + m.act_puku) / 2;
      planRows.push({ date: list[0].date, a, p, m });
    }
  }
  s.plan = planOf(planRows);
  // 追い上げ: 同じ日の中で、それまでの収支がマイナスのとき/0以上のときの次のレース
  const byDay = new Map();
  for (const r of raceRows) { let l = byDay.get(r.date); if (!l) byDay.set(r.date, (l = [])); l.push(r); }
  for (const l of byDay.values()) {
    l.sort((u, v) => (u.num || 0) - (v.num || 0) || String(u.track).localeCompare(String(v.track)));
    let bal = 0;
    l.forEach((r, i) => {
      if (i > 0) { const o = bal < 0 ? s.tilt.after_loss : s.tilt.after_win; o.r++; o.a += r.a; o.p += r.p; }
      bal += r.p - r.a;
    });
  }
  // 券種の置き換え(同じ金額)
  const conv = (bt, toType, group) => {
    const o = { a: 0, base_p: 0, p: 0 };
    const sets = new Map();
    for (const x of points) {
      if (x.bt !== bt) continue;
      const need = bt === "sanrentan" ? 3 : 2;
      if (x.h.length !== need) continue;
      const k = group ? `${x.race}:${[...x.h].sort((u, v) => u - v).join("-")}` : `${x.race}:${sets.size}`;
      const e = sets.get(k) || { race: x.race, h: x.h, a: 0, p: 0 };
      e.a += x.a; e.p += x.p; sets.set(k, e);
    }
    for (const e of sets.values()) {
      const ri = info.get(e.race);
      const r = ri?.payouts ? rateOf(ri.payouts, toType, e.h) : null;
      if (r == null) continue;
      o.a += e.a; o.base_p += e.p; o.p += Math.floor(e.a * r / 100);
    }
    return o;
  };
  s.conv = {
    trio_to_puku: conv("sanrentan", "sanrenpuku", true),
    umaren_to_wide: conv("umaren", "wide", false),
    wide_to_umaren: conv("wide", "umaren", false),
    umatan_to_umaren: conv("umatan", "umaren", false),
  };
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
    flat: { a: s.amount, p: s.races ? Math.floor(s.amount * ratioSum / s.races) : 0 },
  };
  s.top_hits = raceRows.filter((r) => r.p > 0).sort((u, v) => v.p - u.p).slice(0, 3)
    .map((r) => ({ date: r.date, track: r.track, race_number: r.num, race_name: r.name, amount: r.a, payout: r.p }));
  return s;
}

// おすすめの買い方: 日付の順に前半・後半に分け、候補ごとに1レース同じ金額での回収率(各レースの 払戻÷予算 の平均)を出す
function planOf(rows) {
  if (rows.length < PLAN_MIN_RACES) return null;
  rows.sort((u, v) => String(u.date).localeCompare(String(v.date)));
  const half = Math.floor(rows.length / 2);
  const A = rows.slice(0, half), B = rows.slice(half);
  const r1 = (v) => Math.round(v * 1000) / 10;
  const mean = (l, k) => { const ll = l.filter((x) => x.m[k] != null); return ll.length >= Math.min(15, l.length) ? r1(ll.reduce((t, x) => t + x.m[k], 0) / ll.length) : null; };
  const real = (l) => { const a = l.reduce((t, x) => t + x.a, 0); return a ? r1(l.reduce((t, x) => t + x.p, 0) / a) : null; };
  const options = {};
  for (const k of PLAN_KEYS) {
    const a = mean(A, k), b = mean(B, k), all = mean(rows, k);
    if (a != null && b != null) options[k] = { a, b, all };
  }
  return { races: rows.length, split_date: B[0]?.date || null, base: { a: real(A), b: real(B), all: real(rows) }, options };
}

// 各レースの結果の情報(info)を作る。races: Map(id → { track, race_name, class_flags, payouts, race_date }),
// results: [{ race_id, horse_number, status, finish_position, win_popularity, win_odds }](買ったレースの分だけでよい)
// picks: Map(race_id → marks〈[[印, 馬番, 馬名], ...]。race_pick_records〉)。無ければ◎との比較は出ない
export function buildSummaryRaceInfo(races, results, gradedMap, picks = null) {
  const info = new Map();
  for (const [id, r] of races) {
    const cls = gradedMap ? classifyRace(gradedMap, r) : null;
    const graded = cls?.category === "graded" || (!JRA.has(String(r.track || "").trim()) && GRADE_RE.test(`${r.race_name || ""} ${r.class_flags || ""}`));
    const marks = picks?.get(Number(id));
    const hm = Array.isArray(marks) ? marks.find((m) => Array.isArray(m) && m[0] === "◎") : null;
    const honmei = hm && Number.isInteger(Number(hm[1])) && Number(hm[1]) > 0 ? Number(hm[1]) : null;
    info.set(Number(id), { name: r.race_name || "", graded, payouts: parseJson(r.payouts), res: new Map(), race: r, field: 0, honmei });
  }
  for (const x of results) {
    const ri = info.get(Number(x.race_id));
    if (!ri) continue;
    const st = String(x.status || "finished");
    const out = st === "scratched" || st === "excluded";
    ri.res.set(Number(x.horse_number), { fin: x.finish_position == null ? null : Number(x.finish_position), pop: x.win_popularity == null ? null : Number(x.win_popularity), odds: x.win_odds == null ? null : Number(x.win_odds), out });
    if (!out) ri.field++; // 頭数(取消・除外を除く)
  }
  return info;
}

// tickets / imported: computeUserRanking と同じ形({ user_id, race_id, race_date, track, race_number, bet_type, amount, payout, refunded?, selections })
// info: buildSummaryRaceInfo の戻り値。cancelled: Set(取りやめのレース)。today: "YYYY-MM-DD"(日本時間)
// → Map(user_id → { v, from, to, recent_from, all, recent, regions: { jra, nar: { all, recent } | null } })。確定した購入が無い利用者は入れない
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
    const pair = (list) => {
      const recent = list.filter((x) => x.date >= recentFrom);
      return { all: summarizeSection(list, info), recent: recent.length ? summarizeSection(recent, info) : null };
    };
    const jra = points.filter((x) => JRA.has(x.track)), nar = points.filter((x) => !JRA.has(x.track));
    out.set(uid, {
      v: USER_SUMMARY_VERSION, from: dates[0] || null, to: dates.at(-1) || null, recent_from: recentFrom,
      ...pair(points),
      regions: { jra: jra.length ? pair(jra) : null, nar: nar.length ? pair(nar) : null },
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
