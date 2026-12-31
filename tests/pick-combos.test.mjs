// 推奨馬比較タブの印の組み合わせ(◎-〇▲☆ の馬連・ワイド・3連複・3連単マルチ。2026-12-01)。
// 本体は functions/api/_lib/pick-stats.js、仕様は docs/design/data-search.md「推奨馬比較タブ」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickComboTickets, addComboCell, PICK_COMBO_BETS, PICK_COMBO_CELL_LEN } from "../functions/api/_lib/pick-stats.js";

const cellOf = (pay, numbers) => {
  const cell = new Array(PICK_COMBO_CELL_LEN).fill(0);
  addComboCell(cell, pay, numbers);
  // 券種ごとに { races, points, hits, ret }
  return Object.fromEntries(PICK_COMBO_BETS.map((b, i) => [b, { races: cell[i * 4], points: cell[i * 4 + 1], hits: cell[i * 4 + 2], ret: cell[i * 4 + 3] }]));
};

test("点数: 4頭そろえば 馬連・ワイド・3連複は3点、3連単マルチは18点", () => {
  const t = pickComboTickets([5, 2, 9, 1]);
  assert.equal(t.umaren.length, 3);
  assert.equal(t.wide.length, 3);
  assert.equal(t.sanrenpuku.length, 3);
  assert.equal(t.sanrentan.length, 18);
  assert.equal(new Set(t.sanrentan.map((c) => c.join("-"))).size, 18);
  assert.ok(t.sanrentan.every((c) => c.includes(5)));
});

test("印が欠ける: 残りで組める分だけ・◎が無ければ買わない", () => {
  const t = pickComboTickets([5, 2, null, 1]);
  assert.equal(t.umaren.length, 2);
  assert.equal(t.sanrenpuku.length, 1);
  assert.equal(t.sanrentan.length, 6);
  const one = pickComboTickets([5, 2, null, null]);
  assert.equal(one.umaren.length, 1);
  assert.equal(one.sanrenpuku.length, 0);
  const none = pickComboTickets([null, 2, 9, 1]);
  assert.ok(PICK_COMBO_BETS.every((b) => none[b].length === 0));
});

test("的中と払戻: 並びを問わない券種は組の並びに関係なく当てる・3連単は着順どおり", () => {
  // 1着 2番・2着 5番・3着 9番
  const pay = {
    umaren: [{ combo: [2, 5], rate: 800 }],
    wide: [{ combo: [2, 5], rate: 300 }, { combo: [2, 9], rate: 500 }, { combo: [5, 9], rate: 400 }],
    sanrenpuku: [{ combo: [2, 5, 9], rate: 2000 }],
    sanrentan: [{ combo: [2, 5, 9], rate: 9000 }],
  };
  const c = cellOf(pay, [5, 2, 9, 1]);
  assert.deepEqual(c.umaren, { races: 1, points: 3, hits: 1, ret: 800 });
  assert.deepEqual(c.wide, { races: 1, points: 3, hits: 1, ret: 700 }); // 5-2 と 5-9 が当たり(2-9 は ◎ を含まないので買っていない)
  assert.deepEqual(c.sanrenpuku, { races: 1, points: 3, hits: 1, ret: 2000 });
  assert.deepEqual(c.sanrentan, { races: 1, points: 18, hits: 1, ret: 9000 });
});

test("外れ・払戻の無い券種は数えない", () => {
  const pay = { umaren: [{ combo: [3, 4], rate: 1500 }] };
  const c = cellOf(pay, [5, 2, 9, 1]);
  assert.deepEqual(c.umaren, { races: 1, points: 3, hits: 0, ret: 0 });
  assert.deepEqual(c.wide, { races: 0, points: 0, hits: 0, ret: 0 });
});

test("finishPickStats: 記録した役割はその馬、記録が無ければ選び直した馬で数える。該当なし・式が無いときは◎だけ(2026-12-31)", async () => {
  const { finishPickStats, PICK_STATS_VERSION } = await import("../functions/api/_lib/pick-stats.js");
  const race = { id: 1, race_date: "2026-12-01", track: "東京", course_type: "芝", payouts: JSON.stringify({ tan: [{ combo: [5], rate: 400 }], fuku: [{ combo: [5], rate: 150 }, { combo: [2], rate: 200 }], umaren: [{ combo: [2, 5], rate: 1200 }] }) };
  const stats = { v: PICK_STATS_VERSION, races: 2, recorded: 1, pending: [{ race, src: "r", rec: [5, 2, null, 9], cur: null }, { race, src: "c", rec: null, cur: { inputs: [{ f: [50] }, { f: [60] }], numbers: [5, 2], hon: 0 } }] };
  const out = finishPickStats(stats, null);
  assert.deepEqual(out.cells["2026|東京|芝|r"], [1, 1, 1, 1, 400, 150, 1, 0, 1, 0, 200, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual(out.cells["2026|東京|芝|c"].slice(0, 7), [1, 1, 1, 1, 400, 150, 0]); // 式が無ければ◎だけ
  assert.deepEqual(out.combo_cells["2026|東京|芝|r"].slice(0, 4), [1, 2, 1, 1200]);
  assert.equal(out.pending, undefined);
});
