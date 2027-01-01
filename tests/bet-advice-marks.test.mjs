// 馬券購入画面の「推」(2026-12-25。functions/api/_lib/bet-advice-marks.js)
import test from "node:test";
import assert from "node:assert/strict";
import { BET_ADVICE_VERSION } from "../public/bet-advice.js";
import { adviceMarkOf, adviceMarkKey, storedConfOf } from "../functions/api/_lib/bet-advice-marks.js";

const cell = (bets, n = 500, extra = {}) => ({ n, skip: null, bets, ...extra });
const table = {
  v: BET_ADVICE_VERSION, races: 1,
  jra: { "|": cell([["st", 113, 6], ["fuku", 90, 1]]), "硬|高": cell([["tan", 99, 1]]) },
  nar: { "|低": cell([["fuku", 92, 1]]) },
  graded: { "|": cell([["tan", 93, 1], ["umaren", 100, 5]], 666, { wide: 5 }), "荒|": cell([["fuku", 78, 1]], 61, { wide: 5 }) },
};
const jraRace = { track: "東京", race_name: "3歳以上1勝クラス", class_flags: "3歳以上 1勝クラス", course_type: "芝", distance: 1600 };
const narRace = { track: "大井", race_name: "C2", class_flags: "", course_type: "ダート", distance: 1200 };
const gRace = { track: "中山", race_name: "有馬記念", class_flags: "3歳以上 オープン G1", course_type: "芝", distance: 2500 };

// 2026-12-29〜 「推」は実際の購入の回収率が90%以上の組(管理画面のオンオフは見ない)
const actual = { cells: { "jra||": { n: 40, a: 10000, p: 12000, hit: 5 }, "nar||低": { n: 30, a: 10000, p: 9000, hit: 20 }, "jra|硬|高": { n: 30, a: 10000, p: 7000, hit: 10 }, "nar||": { n: 30, a: 10000, p: 8500, hit: 10 } } };
table.actual = actual;
test("adviceMarkOf: 実際の購入の回収率が90%以上の組だけ買い目の文を返す", () => {
  const ctx = { on: new Set(), table, gradedMap: null };
  assert.equal(adviceMarkOf(ctx, jraRace, "", "中"), null); // 中央は選ばれたレースだけ(2027-01-01)
  assert.equal(adviceMarkOf(ctx, jraRace, "", "中", true), "馬連 仮想1位→仮想2〜4位");
  assert.equal(adviceMarkOf(ctx, jraRace, "硬", "高", true), null); // 70% は非推奨
  assert.equal(adviceMarkOf(ctx, narRace, "", "低"), "複勝 仮想1位");
  assert.equal(adviceMarkOf(ctx, narRace, "", "中"), null); // 85% は無印
  // 自信度を保存していない行(null)・出せなかった行("")は出さない
  assert.equal(adviceMarkOf(ctx, jraRace, "", null), null);
  assert.equal(adviceMarkOf(ctx, jraRace, "", ""), null);
  assert.equal(adviceMarkOf(null, jraRace, "", "中"), null);
  // 購入の無い組は出さない
  assert.equal(adviceMarkOf({ ...ctx, table: { ...table, actual: null } }, narRace, "", "低"), null);
});

test("adviceMarkOf: 中央の重賞も、選ばれたレースだけ馬連 仮想1位→仮想2〜4位(2027-01-01)", () => {
  const ctx = { on: new Set(), table, gradedMap: null };
  assert.equal(adviceMarkOf(ctx, gRace, "", "中"), null);
  assert.equal(adviceMarkOf(ctx, gRace, "", "中", true), "馬連 仮想1位→仮想2〜4位");
});

test("adviceMarkKey・storedConfOf", () => {
  assert.equal(adviceMarkKey("jra", "硬", "高"), "jra|硬|高");
  assert.equal(adviceMarkKey("x", "硬", "高"), null);
  assert.equal(adviceMarkKey("nar", "中", ""), null);
  assert.equal(storedConfOf({ level: "高" }), "高");
  assert.equal(storedConfOf({ level: "" }), "中");
  assert.equal(storedConfOf(null), "");
});

test("backfillPastRaceSignals: 自信度つきは無印のレースも書き、自信度の列も書く(2026-12-25)", async () => {
  const { backfillPastRaceSignals } = await import("../functions/api/_lib/race-signals.js");
  const entries = JSON.stringify([1, 2, 3, 4, 5, 6].map((n) => ({ horse_number: n, horse_name: `馬${n}`, jockey: "騎手" })));
  const race = (id) => ({ id, race_date: "2026-11-01", track: "東京", course_type: "芝", distance: 1600, track_condition: "良", race_name: "1勝クラス", class_flags: "1勝クラス", entries });
  const runs = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return { sql, args, all: async () => ({ results: args.map((id) => race(Number(id))) }), run: async () => runs.push({ sql, args }) };
        },
      };
    },
    batch: async (stmts) => { stmts.forEach((s) => runs.push(s)); return []; },
  };
  const { written } = await backfillPastRaceSignals(db, [[1, "硬", "高"], [2, "", "中"], [3, ""], [4, "荒"], [5, "", "x"]]);
  assert.equal(written, 3); // 3(無印・自信度なし)と 5(自信度の値が不正な無印)は書かない
  const byId = new Map(runs.map((r) => [r.args[0], r]));
  assert.ok(byId.get(1).sql.includes("conf"));
  assert.equal(byId.get(1).args.at(-1), "高");
  assert.equal(byId.get(2).args[3], "");
  assert.equal(byId.get(2).args.at(-1), "中");
  assert.ok(!byId.get(4).sql.includes("conf"));
});
