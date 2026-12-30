// 予想人気・予想オッズの目安(2026-12-07)。本体は functions/api/_lib/popularity.js、仕様は docs/design/screens.md「予想人気・予想オッズ」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { finishFromScores, tunedFinishScores } from "../public/finish-calc.js";
import { popularityHistoryOf, popularityInputOf, popularityPedigreeOf, buildPopularityModel, predictPopularity, buildFinishModel, predictFinish, POPULARITY_VERSION, CLS_UNKNOWN } from "../functions/api/_lib/popularity.js";

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

// 前走の人気が良い馬ほど今回も人気になるレース。1番人気が勝つと単勝 250 円、それ以外は人気×300 円
function races(n = 1200, seed = 1) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const size = 8 + Math.floor(r() * 8);
    const prevPops = Array.from({ length: size }, () => 1 + Math.floor(r() * size));
    const order = prevPops.map((p, k) => [p + r() * 2, k]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const pop = new Array(size);
    order.forEach((k, j) => (pop[k] = j + 1));
    const winner = Math.floor(r() * size);
    return {
      local: i % 2 === 0, n: size, tan: pop[winner] === 1 ? 250 : pop[winner] * 300,
      horses: prevPops.map((pp, k) => ({
        input: { ax: 50, pa: 50, f: [50, 50, 50, 50, 50, 50, 50, 50], jk: [50, 50], hist: { prev: [[pp, pp, size, -1, CLS_UNKNOWN]], days: 28, dd: 0, ctc: 0, tc: 0, sj: 1, cls: CLS_UNKNOWN }, tr: null, sr: null },
        pop: pop[k], fin: k === winner ? 1 : 2,
      })),
    };
  });
}

test("近走は完走・中止だけを新しい順に3走。時計差・クラス・間隔・替わり・乗り替わりも出す", () => {
  const run = (id, date, no, status, fin, pop, time, dist, ct, track, jockey) =>
    ({ race_id: id, race_date: date, race_number: no, status, finish_position: fin, win_popularity: pop, time_text: time, distance: dist, course_type: ct, track, jockey });
  const runs = [
    run(1, "2026-01-01", 1, "finished", 5, 4, "1:13.0", 1200, "ダート", "中山", "B"),
    run(2, "2026-02-01", 1, "scratched", null, null, null, 1200, "ダート", "中山", "B"),
    run(3, "2026-03-01", 2, "finished", 1, 2, "1:35.5", 1600, "芝", "東京", "A"),
    run(4, "2026-03-01", 5, "stopped", null, 9, null, 1400, "芝", "東京", "C"),
    run(5, "2026-04-01", 1, "finished", 3, 1, "1:12.0", 1200, "ダート", "中山", "A"), // 今回より後
  ];
  const ctx = {
    fieldSizeByRace: new Map([[1, 2], [3, 6], [4, 8]]),
    flatById: new Map([[1, { win: 72.0, cls: "maiden" }], [3, { win: 95.0, cls: "1win" }], [4, { win: 82.0, cls: "2win" }]]),
    keyOf: (n) => n,
  };
  const race = { race_date: "2026-04-01", distance: 1200, course_type: "ダート", track: "中山", race_name: "3歳以上1勝クラス", class_flags: "" };
  const h = popularityHistoryOf(runs, race, "C", ctx);
  assert.deepEqual(h.prev, [[9, 0, 8, -1, 2], [2, 1, 6, 0.5, 1], [4, 5, 2, 1, 0]]);
  assert.equal(h.days, 31);
  assert.equal(h.dd, 200);
  assert.equal(h.ctc, 1);
  assert.equal(h.tc, 1);
  assert.equal(h.sj, 1); // 前走(中止)と同じ騎手
  assert.equal(h.cls, 1); // 1勝クラス
  assert.equal(popularityHistoryOf([], race, "C", ctx).sj, -1);
  assert.deepEqual(popularityPedigreeOf({ sire: "ディープ インパクト", trainer: null }), { tr: null, sr: "ディープインパクト" });
});

test("材料: データの無い要素は null、騎手の格・腕は parts", () => {
  const factors = { pace: { score: 60 }, jockey: { score: 55, parts: [70, 40] }, time: { score: 50, missing: true } };
  const x = popularityInputOf(factors, 52.34, 48.06, { prev: [[1, 1, 10, 0, 1]] });
  assert.equal(x.ax, 52.3);
  assert.equal(x.f[0], 60);
  assert.equal(x.f[3], null); // time
  assert.deepEqual(x.jk, [70, 40]);
});

test("前走の人気が良い馬を上の人気に予想し、オッズの目安は人気が下がるほど高い", () => {
  const model = buildPopularityModel(races());
  assert.equal(model.v, POPULARITY_VERSION);
  const test = races(1, 99)[0];
  const p = predictPopularity(model, test.horses.map((h) => h.input), { local: test.local });
  const prevPop = test.horses.map((h) => h.input.hist.prev[0][0]);
  const best = prevPop.indexOf(Math.min(...prevPop));
  const worst = prevPop.indexOf(Math.max(...prevPop));
  assert.ok(p[best].rank < p[worst].rank);
  assert.deepEqual([...p.map((x) => x.rank)].sort((a, b) => a - b), test.horses.map((_, i) => i + 1));
  const byRank = [...p].sort((a, b) => a.rank - b.rank).map((x) => x.odds);
  assert.ok(byRank[0] > 0 && byRank[0] <= byRank[byRank.length - 1]);
});

test("式が無い・形が古い・レースが少ないときは出さない", () => {
  assert.equal(predictPopularity(null, [{}, {}]), null);
  assert.equal(predictPopularity({ v: POPULARITY_VERSION - 1, w: [] }, [{}, {}]), null);
  assert.equal(buildPopularityModel(races(10)), null);
});

test("予想人気の検証: 分類ごとのずれと、大きくずれた馬の理由を出す", async () => {
  const { analyzePopularity, POPULARITY_REVIEW_VERSION } = await import("../functions/api/_lib/popularity.js");
  const rs = races().map((r, i) => ({ ...r, id: i + 1, date: `2026-${String(1 + (i % 12)).padStart(2, "0")}-01`, track: "中山", no: 1, race_name: "テスト",
    horses: r.horses.map((h, k) => ({ ...h, hn: k + 1, name: `馬${k + 1}`, odds: h.pop * 2 })) }));
  const model = buildPopularityModel(rs);
  const rv = analyzePopularity(model, rs, { days: 400 });
  assert.equal(rv.v, POPULARITY_REVIEW_VERSION);
  const all = rv.groups.find((g) => g.key === "all");
  assert.equal(all.n, rv.horses);
  assert.ok(all.mae >= 0 && all.odds_n === rv.horses);
  for (const m of rv.misses) {
    assert.ok(Math.abs(m.pred - m.pop) >= 4);
    for (const r of m.reasons) assert.ok(m.pred > m.pop ? r.c < 0 : r.c > 0); // 予想が低すぎた馬は予想を下げた材料
  }
  assert.equal(analyzePopularity(null, rs), null);
});

test("仮想着順: 強い馬を上に並べ、1着のタイムは同じ条件の勝ちタイムの平均、2着以下は着順ごとの平均の着差を足す", () => {
  // 前走の人気どおりに着順が決まるレース(id・馬番つき)。勝ちタイム 72.0 秒、着順が1つ下がるごとに 0.2 秒
  const rs = races(1200, 3).map((r, i) => ({
    ...r, id: i + 1,
    horses: r.horses.map((h, k) => ({ ...h, hn: k + 1, fin: h.pop })),
  }));
  const pm = buildPopularityModel(rs);
  const raceOf = () => ({ track: "中山", course_type: "ダート", distance: 1200, track_condition: "良", race_name: "", class_flags: "" });
  const timesOf = (id) => new Map(rs[id - 1].horses.map((h) => [h.hn, 72 + 0.2 * (h.fin - 1)]));
  pm.fin = buildFinishModel(rs, pm, { raceOf, timesOf });
  assert.ok(pm.fin && pm.fin.base["中山|ダート|1200|良"][0] === 72);
  const inputs = [3, 1, 6, 2].map((pp) => ({ ax: 50, pa: 50, f: [50, 50, 50, 50, 50, 50, 50, 50], jk: [50, 50], hist: { prev: [[pp, pp, 8, -1, CLS_UNKNOWN]], days: 28, dd: 0, ctc: 0, tc: 0, sj: 1, cls: CLS_UNKNOWN }, tr: null, sr: null }));
  const out = predictFinish(pm, inputs, { track: "中山", course_type: "ダート", distance: 1200, track_condition: null, race_name: "", class_flags: "" });
  assert.deepEqual(out.horses.map((h) => h.rank), [3, 1, 4, 2]);
  assert.ok(Math.abs(out.horses.reduce((t, h) => t + h.win, 0) - 1) < 0.01);
  assert.ok(out.horses[1].win > out.horses[2].win);
  assert.equal(out.cond, "良");
  assert.equal(out.cond_assumed, true);
  assert.equal(out.horses[1].time, 72); // クラスの差は 0
  assert.ok(out.horses[2].time > out.horses[0].time && out.horses[0].time > out.horses[3].time && out.horses[3].time > 72);
  // 物差しの無いコースはタイムだけ出さない。式(fin)が無ければ出さない
  assert.equal(predictFinish(pm, inputs, { track: "東京", course_type: "芝", distance: 2400 }).horses[0].time, null);
  assert.equal(predictFinish({ ...pm, fin: undefined }, inputs, raceOf()), null);
  // 補正タイムの点が高い馬がいるレースは1着のタイムが速くなる(係数 ta が負のとき)
  const fast = inputs.map((h, i) => ({ ...h, f: h.f.map((v, k) => (k === 3 && i === 1 ? 70 : v)) }));
  const withTa = { ...pm, fin: { ...pm.fin, ta: -0.03 } };
  const t0 = predictFinish(withTa, inputs, raceOf()).horses.find((h) => h.rank === 1).time;
  const t1 = predictFinish(withTa, fast, raceOf()).horses.find((h) => h.rank === 1).time;
  assert.ok(t1 < t0);
  // 着差(gm): 着順ごとの実際の着差(1着と2着は 0.2 秒)が物差し。点の差がその順位の平均と同じならほぼその差になる
  assert.ok(pm.fin.gm && Math.abs(pm.fin.gm["0|1"][0] - 0.2 / 1.2) < 1e-3);
  const byRank = (o) => [...o.horses].sort((a, b) => a.rank - b.rank).map((h) => h.time);
  const tt = byRank(out);
  assert.ok(tt[1] - tt[0] <= 0.8, `1着と2着の差 ${tt[1] - tt[0]}`);
  for (let k = 1; k < tt.length; k++) assert.ok(tt[k] >= tt[k - 1]);
  // 仮想1位と2位の点が近いほど差が小さい(比の下限まで)
  const close = { ...pm, fin: { ...pm.fin, gm: { "0|1": [0.5, 10], "0|2": [0.8, 10], "0|3": [1, 10] } } };
  const far = { ...pm, fin: { ...pm.fin, gm: { "0|1": [0.5, 0.01], "0|2": [0.8, 0.01], "0|3": [1, 0.01] } } };
  const dClose = byRank(predictFinish(close, inputs, raceOf())), dFar = byRank(predictFinish(far, inputs, raceOf()));
  assert.ok(dClose[1] - dClose[0] < dFar[1] - dFar[0]);
  // その日の傾向で調整(2026-12-22): 軸指数・相手指数に足した点を calc で当てると、材料を変えて計算し直したのと同じ並び・タイムになる
  const adds = [0, 0, 3, 0];
  const tuned = predictFinish(pm, inputs.map((h, i) => ({ ...h, ax: h.ax + adds[i], pa: h.pa + adds[i] })), raceOf());
  const s2 = tunedFinishScores(out.calc, adds);
  tuned.calc.s.forEach((v, i) => assert.ok(Math.abs(v - s2[i]) < 1e-3, `点 ${i}: ${v} と ${s2[i]}`));
  assert.deepEqual(finishFromScores(s2, out.calc).map((h) => h.rank), tuned.horses.map((h) => h.rank));
  assert.deepEqual(finishFromScores(out.calc.s, out.calc), out.horses);
});

test("オッズの目安: 点の差から出すので、人気の順とオッズの順が逆転せず、拮抗したレースは近いオッズになる", () => {
  const m = buildPopularityModel(races(1200, 5));
  assert.ok(m.ob && m.ob[0] > 0 && m.ob[1] > 0);
  const horse = (pp) => ({ ax: 50, pa: 50, f: [50, 50, 50, 50, 50, 50, 50, 50], jk: [50, 50], hist: { prev: [[pp, pp, 12, -1, CLS_UNKNOWN]], days: 28, dd: 0, ctc: 0, tc: 0, sj: 1, cls: CLS_UNKNOWN }, tr: null, sr: null });
  const spread = predictPopularity(m, [1, 3, 5, 7, 9, 11, 12, 10, 8, 6, 4, 2].map(horse));
  const byRank = spread.slice().sort((a, b) => a.rank - b.rank).map((p) => p.odds);
  byRank.slice(1).forEach((o, i) => assert.ok(o >= byRank[i], `${i + 2}番人気 ${o} < ${i + 1}番人気 ${byRank[i]}`));
  const close = predictPopularity(m, Array(12).fill(6).map(horse)); // 同じ頭数
  assert.ok(Math.max(...close.map((p) => p.odds)) - Math.min(...close.map((p) => p.odds)) < 0.2); // 全頭同じ点 → 同じオッズ
  const fav = (ps) => ps.find((p) => p.rank === 1).odds;
  assert.ok(fav(spread) < fav(close)); // 抜けた本命のいるレースは1番人気のオッズが低い
});

test("クラスの段(2026-12-24): オープンは OP 4〜G1 8、牝馬限定は 0.5 下げる。今回のレースは集計用キャッシュの段、無ければ条件の文字", async () => {
  const { BEAT_POP_INDEX, popularityFeatures } = await import("../functions/api/_lib/popularity.js");
  const run = (id, date, fin) => ({ race_id: id, race_date: date, race_number: 11, status: "finished", finish_position: fin, win_popularity: 11, time_text: null, distance: 2500, course_type: "芝", track: "中山", jockey: "A" });
  const ctx = {
    fieldSizeByRace: new Map([[1, 18], [2, 15]]),
    flatById: new Map([[1, { win: null, cls: "open", og: 3 }], [2, { win: null, cls: "open", og: 4, fo: 1 }]]),
    keyOf: (n) => n,
  };
  const race = { id: 9, race_date: "2026-12-27", distance: 2500, course_type: "芝", track: "中山", race_name: "有馬記念", class_flags: "3歳以上 オープン G1" };
  const h = popularityHistoryOf([run(1, "2026-10-01", 1), run(2, "2026-09-01", 9)], race, "A", ctx);
  assert.equal(h.cls, 8); // G1
  assert.deepEqual(h.prev.map((p) => p[4]), [7, 7.5]); // 前走 G2・2走前 牝馬限定の G1
  // 「前走で人気より着順が良かった」の位置
  // 2026-12-29〜 着順は格を考えた着順(前走 G2〈段 7〉は今回 G1〈段 8〉より1段下 → 18頭の1着の割合 1/18 + 0.3 → 着順 6.4)
  const f = popularityFeatures(popularityInputOf({}, 50, 50, h, null));
  assert.ok(Math.abs(f[BEAT_POP_INDEX] - (Math.log(11) - Math.log((1 / 18 + 0.3) * 18))) < 1e-9);
});

test("重賞の Rt の補正(2026-12-24): 学べる重賞が100に届けば学んで使い、届かなければ使わない。近3走の一番高い Rt", () => {
  const r = rng(7);
  const graded = (n) => Array.from({ length: n }, () => {
    const size = 12;
    const rts = Array.from({ length: size }, (_, k) => (k < 8 ? 105 + Math.floor(r() * 15) : null)); // 4頭は Rt 無し
    // 人気は Rt の高い順(Rt 無しは後ろ)。前走の人気は関係ない
    const order = rts.map((v, k) => [(v ?? 90) + r() * 2, k]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
    const pop = new Array(size);
    order.forEach((k, j) => (pop[k] = j + 1));
    return {
      local: false, n: size, tan: 500,
      horses: rts.map((rt, k) => ({
        input: { ax: 50, pa: 50, f: [50, 50, 50, 50, 50, 50, 50, 50], jk: [50, 50], hist: { prev: [[1 + Math.floor(r() * size), 5, size, -1, 7]], days: 28, dd: 0, ctc: 0, tc: 0, sj: 1, cls: 8, rt }, tr: null, sr: null },
        pop: pop[k], fin: pop[k] === 1 ? 1 : 2,
      })),
    };
  });
  const few = buildPopularityModel([...races(1000, 5), ...graded(40)]);
  assert.equal(few.rt.w, null);
  assert.equal(few.rt.races, 40);
  const pm = buildPopularityModel([...races(1000, 5), ...graded(150)]);
  assert.ok(Array.isArray(pm.rt.w) && pm.rt.w[1] > 0, `Rt の向き ${pm.rt?.w}`);
  const horse = (rt) => ({ ax: 50, pa: 50, f: [50, 50, 50, 50, 50, 50, 50, 50], jk: [50, 50], hist: { prev: [[5, 5, 12, -1, 7]], days: 28, dd: 0, ctc: 0, tc: 0, sj: 1, cls: 8, rt }, tr: null, sr: null });
  // Rt の高い順(Rt の無い馬は「平均より少し低い Rt」の扱い)
  const ranks = predictPopularity(pm, [horse(108), horse(118), horse(112), horse(null)]).map((x) => x.rank);
  assert.equal(ranks[1], 1);
  assert.equal(ranks[2], 2);
  assert.ok(ranks[0] > ranks[2]);
  // 近3走の一番高い Rt
  const run = (id, date, rating) => ({ race_id: id, race_date: date, race_number: 11, status: "finished", finish_position: 3, win_popularity: 2, time_text: null, distance: 2000, course_type: "芝", track: "東京", jockey: "A", rating });
  const ctx = { fieldSizeByRace: new Map(), flatById: new Map(), keyOf: (n) => n };
  const h = popularityHistoryOf([run(1, "2026-10-01", 115), run(2, "2026-11-01", null), run(3, "2026-09-01", 118), run(4, "2026-08-01", 121)], { id: 9, race_date: "2026-12-27", distance: 2500, course_type: "芝", track: "中山", race_name: "有馬記念", class_flags: "オープン G1" }, "A", ctx);
  assert.equal(h.rt, 118); // 4走前の121は入らない
  assert.equal(h.cls, 8);
});

test("海外のレースの勝ちタイム(2026-12-28): 勝ち馬が結果に無くても races.win_time_text で時計差を出す。格の高い前走の着順の材料", async () => {
  const { popularityFeatures } = await import("../functions/api/_lib/popularity.js");
  const ctx = {
    fieldSizeByRace: new Map([[7, 7]]),
    flatById: new Map([[7, { win: null, cls: "open", og: 6 }]]),
    keyOf: (n) => n,
  };
  const run = { race_id: 7, race_date: "2026-10-31", race_number: 1, status: "finished", finish_position: 5, win_popularity: 1, time_text: "2:00.9", win_time_text: "2:00.1", distance: 2000, course_type: "ダート", track: "キーンランド（アメリカ）", jockey: "A" };
  const race = { race_date: "2026-12-29", distance: 2000, course_type: "ダート", track: "大井", race_name: "東京大賞典", class_flags: "" };
  const h = popularityHistoryOf([run], race, "A", ctx);
  assert.deepEqual(h.prev, [[1, 5, 7, 0.8, 10]]);
  assert.equal(popularityHistoryOf([{ ...run, win_time_text: null }], race, "A", ctx).prev[0][3], -1);
});

test("格を考えた着順(2026-12-29): 今回 G1 で、前走 G1+ の5着(7頭)は前走 Jpn1 の1着(12頭)より良い着順として扱う", async () => {
  const { popularityFeatures, classAdjustedFinish, CLASS_FINISH_STEP } = await import("../functions/api/_lib/popularity.js");
  assert.equal(CLASS_FINISH_STEP, 0.3);
  const g1plus5th = [1, 5, 7, 0.5, 10]; // [人気, 着順, 頭数, 時計差, 格]
  const jpn1Win = [1, 1, 12, 0, 7.4];
  const a = classAdjustedFinish(g1plus5th, 8);
  const b = classAdjustedFinish(jpn1Win, 8);
  assert.equal(a, 1); // 0.71 − 0.6 → 1着相当
  assert.ok(Math.abs(b - (1 / 12 + 0.18) * 12) < 1e-9); // 約3.2着相当
  assert.ok(a / 7 < b / 12, "着順の割合も G1+ の5着の方が良い");
  // 特徴の並び: 着順(対数)・着順の割合とも G1+ の5着の方が小さい(良い)
  const feat = (p1) => popularityFeatures({ ax: 50, pa: 50, f: [], jk: null, hist: { prev: [p1], days: 50, dd: 0, ctc: 0, tc: 0, sj: 1, cls: 8 } });
  const [fa, fb] = [feat(g1plus5th), feat(jpn1Win)];
  // 前走の並び: 21 人気 / 22 印 / 23 人気÷頭数 / 24 着順(対数) / 25 着順÷頭数
  assert.ok(fa[24] < fb[24]);
  assert.ok(fa[25] < fb[25]);
  // 格が分からなければそのまま・中止(着順 0)は 0
  assert.equal(classAdjustedFinish([1, 5, 7, 0, CLS_UNKNOWN], 8), 5);
  assert.equal(classAdjustedFinish([1, 0, 7, 0, 10], 8), 0);
  // 同じ格なら変わらない・頭数より悪くはしない
  assert.equal(classAdjustedFinish([1, 3, 10, 0, 8], 8), 3);
  assert.equal(classAdjustedFinish([1, 10, 10, 0, 4], 8), 10);
});
