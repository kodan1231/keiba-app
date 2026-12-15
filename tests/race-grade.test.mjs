import { test } from "node:test";
import assert from "node:assert/strict";
import { loadClassic } from "./helpers/load-classic.mjs";
import { gradeTokenOfFlags, classFlagsToSave, raceClassOf, isConditionRace } from "../functions/api/_lib/race-classification.js";

// レースのグレードの取り込み(2026-12-15。docs/design/results-import.md「レースのグレード」)
const { jraGradeTokenOf } = loadClassic(["public/jra-result-html.js"], ["jraGradeTokenOf"]);
const { nkGradeTokenOfText } = loadClassic(["public/netkeiba-html.js"], ["nkGradeTokenOfText"]);

test("JRA公式: グレードのアイコンの alt・画像の名前からグレードの語", () => {
  assert.equal(jraGradeTokenOf("GⅠ"), "G1");
  assert.equal(jraGradeTokenOf("GⅡ"), "G2");
  assert.equal(jraGradeTokenOf("GⅢ"), "G3");
  assert.equal(jraGradeTokenOf("J・GⅠ"), "J・G1");
  assert.equal(jraGradeTokenOf("L"), "リステッド");
  assert.equal(jraGradeTokenOf("./x/icon_grade_g2.png"), "G2");
  assert.equal(jraGradeTokenOf("./x/icon_grade_jg3.png"), "J・G3");
  assert.equal(jraGradeTokenOf(""), "");
});

test("netkeiba: 見出し・タイトルの括弧書きからグレードの語", () => {
  assert.equal(nkGradeTokenOfText("第2回アイルランドT(GII)"), "G2");
  assert.equal(nkGradeTokenOfText("天皇賞(秋)(G1) 出馬表"), "G1");
  assert.equal(nkGradeTokenOfText("中山大障害(J.G1)"), "J・G1");
  assert.equal(nkGradeTokenOfText("〇〇ステークス(L)"), "リステッド");
  assert.equal(nkGradeTokenOfText("3歳一二三(3歳二)"), "");
});

test("取り込みで保存する条件: JRA公式は置き換え(グレードの無い値なら今のグレードを残す)、netkeiba はグレードだけ足す", () => {
  assert.equal(gradeTokenOfFlags("3歳以上 オープン (国際)牝(指) G2"), "G2");
  assert.equal(gradeTokenOfFlags("障害3歳以上 オープン J・G1"), "J・G1");
  assert.equal(gradeTokenOfFlags("3歳以上 1勝クラス"), "");
  // JRA公式
  assert.equal(classFlagsToSave("3歳以上 オープン", "3歳以上 オープン G1", true), "3歳以上 オープン G1");
  assert.equal(classFlagsToSave("3歳以上 オープン G1", "3歳以上 オープン", true), "3歳以上 オープン G1");
  assert.equal(classFlagsToSave("x", null, true), null);
  // netkeiba
  assert.equal(classFlagsToSave(null, "3歳以上 オープン G2", false), "3歳以上 オープン G2");
  assert.equal(classFlagsToSave("3歳以上 オープン (国際)(指)", "3歳以上 オープン G2", false), "3歳以上 オープン (国際)(指) G2");
  assert.equal(classFlagsToSave("3歳以上 オープン G2", "3歳以上 オープン G3", false), null);
  assert.equal(classFlagsToSave("3歳以上 1勝クラス", "3歳以上 1勝クラス", false), null);
  // グレードの語を足しても、クラスの判定・条件戦の判定は変わらない
  assert.equal(raceClassOf({ class_flags: "3歳以上 オープン G1" }), "open");
  assert.equal(isConditionRace("3歳以上 オープン G1"), false);
});

test("1着の本賞金(万円): 数にできる正の値だけ", async () => {
  const { prizeOf } = await import("../functions/api/_lib/race-classification.js");
  assert.equal(prizeOf(150), 150);
  assert.equal(prizeOf("4400"), 4400);
  assert.equal(prizeOf(37.555), 37.56);
  assert.equal(prizeOf(0), null);
  assert.equal(prizeOf(null), null);
  assert.equal(prizeOf(""), null);
  assert.equal(prizeOf("abc"), null);
  assert.equal(prizeOf(100000), null);
});
