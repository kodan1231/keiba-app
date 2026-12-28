import { test } from "node:test";
import assert from "node:assert/strict";
import { raceClassInfo, classChange } from "../public/race-class.js";

// レースの格(2026-12-15。docs/design/race-class.md)
const info = (track, class_flags, race_name) => {
  const x = raceClassInfo({ track, class_flags, race_name });
  return x && [x.label, x.level, x.fine];
};

test("中央: 条件の文字から格", () => {
  assert.deepEqual(info("東京", "2歳 未勝利 (混合)[指定]"), ["未勝利", 1, null]);
  assert.deepEqual(info("東京", "3歳以上 2勝クラス"), ["2勝", 3, null]);
  assert.deepEqual(info("東京", "3歳以上 オープン (国際)牝(指) G2"), ["G2牝", 8, null]); // 2026-12-23〜 牝馬限定の重賞は「牝」を添える
  assert.deepEqual(info("中山", "障害3歳以上 オープン J・G1"), ["J・G1", 9, null]);
  assert.deepEqual(info("京都", "3歳以上 オープン リステッド"), ["L", 6, null]);
  assert.equal(info("東京", null, null), null);
});

test("地方: A・B・C と数字、重賞、年齢の限定戦", () => {
  assert.deepEqual(info("大井", "一般 C2"), ["C2", 10, 18]);
  assert.deepEqual(info("大井", "一般 C1三"), ["C1", 10, 19]);
  assert.deepEqual(info("大井", "一般 C213"), ["C2", 10, 18]);
  assert.deepEqual(info("川崎", "一般 A2B1"), ["A2", 30, 38]);
  assert.deepEqual(info("川崎", "一般 B2B3"), ["B2", 20, 28]);
  assert.deepEqual(info("名古屋", "一般 B"), ["B", 20, null]);
  assert.deepEqual(info("金沢", "一般 B2特別"), ["B2", 20, 28]);
  assert.deepEqual(info("金沢", "一般 B級"), ["B", 20, null]);
  assert.deepEqual(info("水沢", "3歳 3歳C2"), ["C2", 10, 18]);
  assert.deepEqual(info("川崎", "4歳以上 A14歳"), ["A1", 30, 39]);
  assert.deepEqual(info("園田", "3歳以上 重賞"), ["重賞", 40, null]);
  assert.deepEqual(info("大井", "3歳以上 オープン Jpn1"), ["Jpn1", 53, null]);
  assert.deepEqual(info("大井", "3歳 3歳二"), ["3歳", null, null]);
  assert.deepEqual(info("大井", "2歳"), ["2歳", null, null]);
  assert.equal(info("高知", "(見込)"), null);
});

test("地方: 条件が空ならレース名から", () => {
  assert.deepEqual(info("大井", null, "C1六 七"), ["C1", 10, 19]);
  assert.deepEqual(info("大井", null, "C217 18"), ["C2", 10, 18]);
  assert.deepEqual(info("高知", "(見込)", "Bー3"), ["B3", 20, 27]);
  assert.deepEqual(info("川崎", null, "かわさきジャズ2026開催記念(B1B2)"), ["B1", 20, 29]);
  assert.deepEqual(info("門別", null, "第21回道営スプリント〔H1(重賞)"), ["H1", 43, null]);
  assert.equal(info("大井", null, "桧坂賞競走"), null);
  // 海外(2026-12-28〜): 管理画面「海外の成績」で入れた格を中央と同じ段で読む(以前は null)
  assert.deepEqual(info("パリロンシャン（フランス）", "G1"), ["G1", 9, null]);
});

test("昇級・降級: 同じ競馬場は数字まで、またぐときは A・B・C の段だけ。中央と地方はまたがない", () => {
  const r = (track, class_flags) => ({ track, class_flags });
  assert.equal(classChange(r("大井", "一般 C1"), r("大井", "一般 C2")), "up");
  assert.equal(classChange(r("大井", "一般 C2"), r("大井", "一般 C1")), "down");
  assert.equal(classChange(r("大井", "一般 C1"), r("高知", "一般 C")), null); // 段が同じ
  assert.equal(classChange(r("大井", "一般 B3"), r("高知", "一般 C")), "up");
  assert.equal(classChange(r("東京", "3歳以上 2勝クラス"), r("東京", "3歳以上 1勝クラス")), "up");
  assert.equal(classChange(r("東京", "3歳以上 1勝クラス"), r("大井", "一般 C1")), null);
  assert.equal(classChange(r("大井", "2歳"), r("大井", "一般 C1")), null);
});

test("中央: 条件に G の語が無ければ重賞一覧の格(graded)を使う", () => {
  const jc = { track: "東京", race_name: "ジャパンカップ", class_flags: "3歳以上 オープン （国際）（指定）", graded: { grade: "G1", is_jump: false } };
  assert.equal(raceClassInfo(jc).label, "G1");
  assert.equal(raceClassInfo(jc).level, 9);
  assert.equal(raceClassInfo({ ...jc, graded: null }).label, "OP");
  // 条件に G の語があればそちらが先
  assert.equal(raceClassInfo({ ...jc, class_flags: "3歳以上 オープン G2", graded: { grade: "G1" } }).label, "G2");
  assert.equal(raceClassInfo({ track: "中山", race_name: "中山大障害", class_flags: "障害3歳以上 オープン", graded: { grade: "G1", is_jump: true } }).label, "J・G1");
  // 地方は重賞一覧の格を使わない(2026-12-28〜 東京大賞典等の大きな交流重賞はレース名から補う)
  assert.equal(raceClassInfo({ track: "大井", race_name: "テスト記念", class_flags: "", graded: { grade: "G1" } })?.label ?? null, null);
  assert.equal(raceClassInfo({ track: "大井", race_name: "東京大賞典", class_flags: "", graded: null }).label, "G1");
  // 前走のジャパンカップ(G1)から有馬記念(G1)は昇級・降級なし
  assert.equal(classChange({ track: "中山", race_name: "有馬記念", class_flags: "3歳以上 オープン", graded: { grade: "G1" } }, jc), null);
});

test("昇級・降級: 中央のオープン(OP・L・G3〜G1)の中は比べない。3勝クラスからは昇級", () => {
  const arima = { track: "中山", race_name: "有馬記念", class_flags: "3歳以上 オープン", graded: { grade: "G1" } };
  assert.equal(classChange(arima, { track: "東京", race_name: "アルゼンチン共和国杯", class_flags: "3歳以上 オープン G2" }), null);
  assert.equal(classChange(arima, { track: "京都", race_name: "x", class_flags: "3歳以上 オープン G3" }), null);
  assert.equal(classChange(arima, { track: "東京", race_name: "x", class_flags: "3歳以上 オープン" }), null);
  assert.equal(classChange({ track: "東京", race_name: "x", class_flags: "3歳以上 オープン G3" }, arima), null);
  assert.equal(classChange(arima, { track: "東京", race_name: "x", class_flags: "3歳以上 3勝クラス" }), "up");
  assert.equal(classChange({ track: "東京", race_name: "x", class_flags: "3歳以上 3勝クラス" }, arima), "down");
});

test("isFillyOnlyRace: 条件の「牝」・レース名の「牝馬」「レディス」。「牡・牝」は牝馬限定ではない(2026-12-23)", async () => {
  const { isFillyOnlyRace } = await import("../public/race-class.js");
  assert.equal(isFillyOnlyRace({ class_flags: "3歳以上 オープン （国際）牝（指定）" }), true);
  assert.equal(isFillyOnlyRace({ class_flags: "3歳 未勝利牝[指定]" }), true);
  assert.equal(isFillyOnlyRace({ class_flags: "3歳 オープン （国際）牡・牝（指定）" }), false);
  assert.equal(isFillyOnlyRace({ class_flags: "3歳オープン (国際) 牡・牝(指)" }), false);
  assert.equal(isFillyOnlyRace({ class_flags: null, race_name: "3歳 選抜牝馬" }), true);
  assert.equal(isFillyOnlyRace({ class_flags: "3歳以上 3上", race_name: "レディスプレリュード" }), true);
  assert.equal(isFillyOnlyRace({ class_flags: "3歳以上 オープン （国際）（指定）", race_name: "有馬記念" }), false);
});

test("牝馬限定の重賞: 格の表示に「牝」。昇級・降級は付けない(2026-12-23)", async () => {
  const { raceClassInfo, classChange } = await import("../public/race-class.js");
  const eliz = { track: "京都", class_flags: "3歳以上 オープン （国際）牝（指定） G1", race_name: "エリザベス女王杯" };
  const arima = { track: "中山", class_flags: "3歳以上 オープン （国際）（指定） G1", race_name: "有馬記念" };
  const win3f = { track: "中山", class_flags: "3歳以上 3勝クラス 牝［指定］", race_name: "" };
  assert.equal(raceClassInfo(eliz).label, "G1牝");
  assert.equal(raceClassInfo(win3f).label, "3勝"); // 条件戦は下げない
  assert.equal(classChange(arima, eliz), null);
  assert.equal(classChange(eliz, arima), null);
  assert.equal(classChange(eliz, win3f), "up"); // 3勝 → 牝馬限定のオープンも昇級
  const nar = { track: "大井", class_flags: "3歳以上 Jpn1", race_name: "JBCレディスクラシック" };
  const narMix = { track: "大井", class_flags: "3歳以上 Jpn1", race_name: "東京大賞典" };
  assert.equal(raceClassInfo(nar).label, "Jpn1牝");
  assert.equal(classChange(narMix, nar), null);
});

test("オープンの中の格の段(openGradeStepOf。2026-12-24): OP 0・L 1・G3 2・G2 3・G1 4。重賞一覧の格・地方の Jpn・地方重賞", async () => {
  const { openGradeStepOf } = await import("../public/race-class.js");
  assert.equal(openGradeStepOf({ track: "中山", class_flags: "3歳以上 オープン （国際）（指定） G1", race_name: "有馬記念" }), 4);
  assert.equal(openGradeStepOf({ track: "東京", class_flags: "3歳以上 オープン G2", race_name: "" }), 3);
  assert.equal(openGradeStepOf({ track: "東京", class_flags: "3歳以上 オープン", race_name: "ジャパンカップ", graded: { grade: "G1", is_jump: false } }), 4);
  assert.equal(openGradeStepOf({ track: "京都", class_flags: "3歳以上 オープン (L)", race_name: "" }), 1);
  assert.equal(openGradeStepOf({ track: "京都", class_flags: "3歳以上 オープン", race_name: "" }), 0);
  assert.equal(openGradeStepOf({ track: "大井", class_flags: "", race_name: "東京大賞典(Jpn1)" }) >= 0, true);
  assert.equal(openGradeStepOf(null), 0);
});

test("海外の「国内G1より上」は段 11・オープンの中の段 6、地方の大きな交流重賞はレース名から格を補う(2026-12-28)", async () => {
  const { raceClassInfo, openGradeStepOf, narGradeByName } = await import("../public/race-class.js");
  const top = { track: "メイダン（UAE）", class_flags: "G1 国内G1より上", race_name: "ドバイワールドカップ" };
  assert.deepEqual([raceClassInfo(top).label, raceClassInfo(top).level, openGradeStepOf(top)], ["G1", 11, 6]);
  assert.equal(openGradeStepOf({ track: "メイダン（UAE）", class_flags: "G1", race_name: "ドバイシーマクラシック" }), 4);
  assert.equal(openGradeStepOf({ track: "東京", class_flags: "G1", race_name: "ジャパンカップ" }), 4);
  const tokyo = { track: "大井", class_flags: "3歳以上 3上", race_name: "第71回東京大賞典競走" };
  assert.deepEqual([raceClassInfo(tokyo).label, raceClassInfo(tokyo).level, openGradeStepOf(tokyo)], ["G1", 53, 4]);
  assert.equal(narGradeByName("東京ダービートライアル"), null);
  assert.equal(narGradeByName("黎明賞"), null);
  assert.equal(narGradeByName("JBCクラシック").label, "Jpn1");
  const { raceClassOf } = await import("../functions/api/_lib/race-classification.js");
  assert.equal(raceClassOf(tokyo), "open");
});
