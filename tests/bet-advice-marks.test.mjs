// 馬券購入画面の「推」(2026-12-25。functions/api/_lib/bet-advice-marks.js)
import test from "node:test";
import assert from "node:assert/strict";
import { adviceMarkOf, adviceMarkKey, storedConfOf } from "../functions/api/_lib/bet-advice-marks.js";

const cell = (bets, n = 500, extra = {}) => ({ n, skip: null, bets, ...extra });
const table = {
  v: 1, races: 1,
  jra: { "|": cell([["st", 113, 6], ["fuku", 90, 1]]), "硬|高": cell([["tan", 99, 1]]) },
  nar: { "|低": cell([["fuku", 92, 1]]) },
  graded: { "|": cell([["tan", 93, 1], ["umaren", 100, 5]], 666, { wide: 5 }), "荒|": cell([["fuku", 78, 1]], 61, { wide: 5 }) },
};
const jraRace = { track: "東京", race_name: "3歳以上1勝クラス", class_flags: "3歳以上 1勝クラス", course_type: "芝", distance: 1600 };
const narRace = { track: "大井", race_name: "C2", class_flags: "", course_type: "ダート", distance: 1200 };
const gRace = { track: "中山", race_name: "有馬記念", class_flags: "3歳以上 オープン G1", course_type: "芝", distance: 2500 };

test("adviceMarkOf: オンの組に当たるレースだけ買い目の文を返す", () => {
  const ctx = { on: new Set(["jra||", "nar||低"]), table, gradedMap: null };
  assert.equal(adviceMarkOf(ctx, jraRace, "", "中"), "3連単 仮想1位1着→仮想2〜4位・複勝 仮想1位");
  assert.equal(adviceMarkOf(ctx, jraRace, "硬", "高"), null); // オフの組
  assert.equal(adviceMarkOf(ctx, narRace, "", "低"), "複勝 仮想1位");
  assert.equal(adviceMarkOf(ctx, narRace, "", "中"), null);
  // 自信度を保存していない行(null)・出せなかった行("")は出さない
  assert.equal(adviceMarkOf(ctx, jraRace, "", null), null);
  assert.equal(adviceMarkOf(ctx, jraRace, "", ""), null);
  assert.equal(adviceMarkOf(null, jraRace, "", "中"), null);
});

test("adviceMarkOf: 中央の重賞は重賞の組(150件未満なら中央の組)で判定", () => {
  const onG = { on: new Set(["graded||"]), table, gradedMap: null };
  assert.equal(adviceMarkOf(onG, gRace, "", "中"), "単勝 仮想1位・馬連 仮想1位→仮想2〜6位");
  assert.equal(adviceMarkOf(onG, jraRace, "", "中"), null); // 重賞でないレースは中央の組
  // 荒|中 は重賞の組が61件なので中央の組 jra|荒| で判定
  assert.equal(adviceMarkOf({ on: new Set(["graded|荒|"]), table, gradedMap: null }, gRace, "荒", "中"), null);
});

test("adviceMarkKey・storedConfOf", () => {
  assert.equal(adviceMarkKey("jra", "硬", "高"), "jra|硬|高");
  assert.equal(adviceMarkKey("x", "硬", "高"), null);
  assert.equal(adviceMarkKey("nar", "中", ""), null);
  assert.equal(storedConfOf({ level: "高" }), "高");
  assert.equal(storedConfOf({ level: "" }), "中");
  assert.equal(storedConfOf(null), "");
});
