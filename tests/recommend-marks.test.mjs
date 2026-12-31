// 総合推奨馬の指数と印(public/recommend-marks.js)。規則は docs/design/screens.md「推奨馬の印(◎〇▲☆)」(2026-12-22〜 ◎〇△★)
import { test } from "node:test";
import assert from "node:assert/strict";
import { PACE_FACTOR_KEYS, paceIndexOf, indexedHorse, pickRecommended, STAR_TIME_MIN, pickRoles, ROLE_MARKS, ROLE_LABELS, ROLE_RECORD_TAG } from "../public/recommend-marks.js";

const factorsOf = (scores, extra = {}) =>
  Object.fromEntries(PACE_FACTOR_KEYS.map((k) => [k, { score: scores[k] ?? 50, ...(extra[k] || {}) }]));

test("指数 = Σ比率×点 ÷ 比率の合計(比率が無い要素は0)", () => {
  const f = factorsOf({ pace: 80, time: 40 });
  assert.equal(paceIndexOf(f, { w_pace: 3, w_time: 1 }), (3 * 80 + 1 * 40) / 4);
  // 比率が全部0なら0で割らない
  assert.equal(paceIndexOf(f, {}), 0);
});

test("indexedHorse: 評価点を軸・相手の両方に足し、補正タイムのデータ無しを返す", () => {
  const f = factorsOf({ pace: 60, time: 70 }, { time: { missing: true } });
  const h = indexedHorse(f, "5", { w_pace: 1 }, { w_time: 1 });
  assert.deepEqual(h, { axis: 65, partner: 75, pace: 60, time: 70, timeMissing: true });
});

const horse = (horse_number, axis, partner, time, pace, timeMissing = false) => ({ horse_number, axis, partner, time, pace, timeMissing });
const marksOf = (horses) => Object.fromEntries(pickRecommended(horses).map(({ mark, x }) => [mark, x.horse_number]));

test("印(2026-12-22〜): ◎総合=合計1位 → 〇爆走=残りの相手1位 → △安定=残りの軸1位 → ★展開=残りの(タイム40以上)展開1位", () => {
  const horses = [
    horse(1, 70, 70, 50, 50), // 合計140 → ◎
    horse(2, 68, 50, 30, 50), // 軸68 → △
    horse(3, 55, 69, 40, 50), // 相手69 → 〇
    horse(4, 50, 50, 60, 50),
    horse(5, 40, 40, 30, 90), // 展開は最高だがタイム30(40未満)
    horse(6, 40, 40, 45, 70), // タイム40以上の展開1位 → ★
  ];
  assert.deepEqual(marksOf(horses), { "◎": 1, "〇": 3, "△": 2, "★": 6 });
});

test("★: 補正タイムのデータが無い馬も候補。候補がいなければ残りの展開1位", () => {
  const base = [horse(1, 90, 90, 90, 0), horse(2, 80, 1, 90, 0), horse(3, 0, 80, 99, 0)];
  assert.equal(marksOf([...base, horse(4, 0, 0, 0, 80, true), horse(5, 0, 0, 10, 99)])["★"], 4);
  assert.equal(marksOf([...base, horse(4, 0, 0, 10, 80), horse(5, 0, 0, STAR_TIME_MIN - 1, 99)])["★"], 5);
});

test("同点は決まった順(◎は軸の高い方、最後は馬番の小さい方)", () => {
  assert.equal(marksOf([horse(2, 50, 60, 0, 0), horse(1, 60, 50, 0, 0)])["◎"], 1);
  assert.equal(marksOf([horse(3, 50, 50, 0, 0), horse(1, 50, 50, 0, 0)])["◎"], 1);
});

test("頭数が4頭未満なら印も少ない", () => {
  assert.equal(pickRecommended([horse(1, 1, 1, 1, 1), horse(2, 1, 1, 1, 1)]).length, 2);
  assert.equal(pickRecommended([]).length, 0);
});

// 推奨馬の4つの役割(2026-12-31。docs/design/screens.md「推奨馬の4つの役割」)
const R = (horse_number, pace, rank, pop, odds) => ({ horse_number, pace, rank, pop, odds });
const numsOf = (hon, list) => pickRoles(hon, list).map((i) => (i == null ? null : list[i].horse_number));

test("役割: ◎はそのまま、〇=仮想着順の最上位、▲=展開上位3分の1で予想人気の最上位(オッズ不問)、☆=10倍以上で展開上位3分の1の仮想着順の最上位", () => {
  const list = [
    R(1, 50, 3, 2, 4.0), // ◎
    R(2, 90, 1, 1, 2.5), // 仮想1位 → 〇(展開も人気も一番だが〇が先)
    R(3, 80, 6, 5, 9.9), // 展開3位以内・残りで一番人気 → ▲
    R(4, 40, 2, 3, 6.0),
    R(5, 85, 7, 7, 30.0), // 展開3位以内・10倍以上 → ☆
    R(6, 30, 4, 4, 12.0), // 10倍以上で仮想着順は上だが展開が上位でない
    R(7, 10, 5, 6, 15.0), R(8, 10, 8, 8, 60), R(9, 10, 9, 9, 90),
  ];
  assert.deepEqual(numsOf(0, list), [1, 2, 3, 5]);
  // 展開が上位の10倍以上がいなければ、10倍以上の仮想着順の最上位
  assert.deepEqual(numsOf(0, list.map((h) => (h.horse_number === 5 ? { ...h, odds: 9.9 } : h))), [1, 2, 3, 6]);
  // ◎が仮想1位なら〇は仮想2位
  assert.equal(numsOf(1, list)[1], 4);
});

test("役割: 該当なしは null。▲は10倍以上でもよく、☆は▲と重ならない。展開の点が無い馬は▲にしない", () => {
  assert.deepEqual(numsOf(0, [R(1, 50, 1, 1, 2), R(2, 40, 2, 2, 3), R(3, 90, 3, 3, 9.9)]), [1, 2, 3, null]); // 10倍以上がいない
  assert.deepEqual(numsOf(0, [R(1, 90, 1, 1, 2), R(2, 40, 2, 2, 3), R(3, 30, 3, 3, 20)]), [1, 2, null, 3]); // 展開の上位3分の1は◎だけ
  assert.deepEqual(numsOf(0, [R(1, 10, 1, 1, 2), R(2, 20, 2, 2, 3), R(3, 90, 3, 3, 20), R(4, 5, 4, 4, 50)]), [1, 2, 3, 4]); // 20倍の馬が▲ → ☆は次の馬
  assert.deepEqual(numsOf(0, [R(1, null, 1, 1, 2), R(2, null, 2, 2, 3), R(3, null, 3, 3, 5)]), [1, 2, null, null]);
  // 仮想着順・予想人気がまだ無ければ◎だけ。出走馬がいなければ全部 null
  assert.deepEqual(numsOf(0, [R(1, 50), R(2, 60), R(3, 70)]), [1, null, null, null]);
  assert.deepEqual(pickRoles(undefined, []), [null, null, null, null]);
  assert.equal(ROLE_MARKS.length, ROLE_LABELS.length);
});

test("役割の印の記録: 見分けの1件を足し、該当なしは入れない。馬の並びは変わらない(racePicksOf)", async () => {
  const { racePicksOf } = await import("../functions/api/_lib/race-signals.js");
  const horses = [50, 90, 80, 40, 30, 20].map((total, i) => ({ horse_number: i + 1, horse_name: `馬${i + 1}`, factors: factorsOf({ time: total, pace: [10, 20, 30, 90, 80, 5][i] }) }));
  const w = { w_time: 1 }, body = { pace_type: "middle", horses };
  const popularity = [3, 1, 2, 4, 5, 6].map((rank) => ({ rank, odds: rank * 4 })), finish = { horses: [3, 1, 2, 4, 5, 6].map((rank) => ({ rank })) };
  assert.deepEqual(racePicksOf(body, { ...w, partner: w }, { popularity, finish }), [["◎", 2, "馬2"], ["〇", 3, "馬3"], ["▲", 4, "馬4"], ["☆", 5, "馬5"], [ROLE_RECORD_TAG, null, ""]]);
  assert.deepEqual(racePicksOf(body, { ...w, partner: w }).map((x) => x[0]), ["◎", ROLE_RECORD_TAG]);
  assert.deepEqual(racePicksOf({ pace_type: null, horses }, w), []);
});
