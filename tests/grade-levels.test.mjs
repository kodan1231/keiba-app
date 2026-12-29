import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveJraOvsLevels, toCentralScale, remapOpenStep, normalizeGradeManual, narGradesContext, resolveNarLevels, NAR_GRADE_DEFAULTS, JRA_LEVEL_DEFAULTS,
} from "../functions/api/_lib/nar-grades.js";
import { normalizeOverseasGradeRows, overseasListGradeOf } from "../functions/api/_lib/overseas-runs.js";

// 重賞の格付け(2026-12-29。docs/design/race-class.md「重賞の格付け」)
test("中央・海外の段: 既定は中央 OP 4〜G1 8、海外は中央と同じで G1+ は中央の G1 の2段上", () => {
  const { jra, ovs } = resolveJraOvsLevels(null);
  assert.deepEqual(jra, JRA_LEVEL_DEFAULTS);
  assert.deepEqual(ovs, { "G1+": 10, G1: 8, G2: 7, G3: 6, L: 5, OP: 4 });
  // 中央の G1 を直すと、海外の G1・G1+ の既定も動く。海外を手で入れればそちら
  const b = resolveJraOvsLevels({ jra: { G1: 8.5 }, ovs: { G2: 7.3 } });
  assert.equal(b.ovs.G1, 8.5);
  assert.equal(b.ovs["G1+"], 10.5);
  assert.equal(b.ovs.G2, 7.3);
});

test("中央の既定の物差しの段を、直した中央の段へ換算する", () => {
  const jra = { ...JRA_LEVEL_DEFAULTS };
  assert.equal(toCentralScale(7.4, jra), 7.4); // 既定のままなら変わらない
  const j2 = { ...jra, G1: 9 };
  assert.equal(toCentralScale(7.5, j2), 8); // G2 7 と G1 の間の真ん中 → 7 と 9 の真ん中
  assert.equal(toCentralScale(8.5, j2), 9.5); // G1 より上は G1 の差だけずらす
  assert.equal(toCentralScale(3.5, { ...jra, OP: 4.5 }), 4); // OP より下は OP の差だけずらす
});

test("地方の自動・既定の段は中央に合わせて換算し、手動の段はそのまま", () => {
  const auto = { auto: { Jpn1: { level: 7.4, n: 100 } } };
  const jra = { ...JRA_LEVEL_DEFAULTS, G2: 7.5, G1: 9 };
  const lv = resolveNarLevels(auto, { Jpn2: 5.5 }, jra);
  assert.equal(lv.Jpn1, 8.1); // 既定の物差しの G2 7〜G1 8 の 0.4 → 直した G2 7.5〜G1 9 の 0.4(7.5 + 0.4 × 1.5)
  assert.equal(lv.Jpn2, 5.5);
  assert.equal(lv.G1, toCentralScale(NAR_GRADE_DEFAULTS.G1, jra));
});

test("オープンの中の格の段を直した段に合わせる(中央・海外だけ。地方・分からない段はそのまま)", () => {
  const g = narGradesContext(null, null, {}, { jra: { G1: 9, L: 5.2 }, ovs: { "G1+": 11.5 } });
  assert.equal(remapOpenStep("東京", 4, g), 5); // 中央 G1 9 → 段 5
  assert.equal(remapOpenStep("東京", 1, g), 1.2);
  assert.equal(remapOpenStep("東京", 0, g), 0);
  assert.equal(remapOpenStep("メイダン（UAE）", 6, g), 7.5);
  assert.equal(remapOpenStep("メイダン（UAE）", 4, g), 5); // 海外の G1 は中央の G1 に合わせる
  assert.equal(remapOpenStep("大井", 4, g), 4); // 地方はそのまま
  assert.equal(remapOpenStep("東京", null, g), null);
  assert.equal(remapOpenStep("東京", 4, null), 4);
});

test("中央・海外が既定のままなら、使い回しのキーは前と同じ形(保存済みの点数を使い続ける)", () => {
  const a = narGradesContext(null, null, {}, null);
  const b = narGradesContext(null, null, {}, { jra: {}, ovs: {} });
  assert.equal(a.sig, JSON.stringify([a.rows, a.levels]));
  assert.equal(b.sig, a.sig);
  const c = narGradesContext(null, null, {}, { jra: { G1: 8.5 }, ovs: {} });
  assert.notEqual(c.sig, a.sig);
});

test("中央・海外の手動の段の検証", () => {
  assert.deepEqual(normalizeGradeManual({ jra: { G1: "8.55", G2: "" }, ovs: { "G1+": 11 } }).gm, { jra: { G1: 8.6 }, ovs: { "G1+": 11 } });
  assert.ok(normalizeGradeManual({ jra: { "G1+": 10 } }).error); // 中央に G1+ は無い
  assert.ok(normalizeGradeManual({ ovs: { G1: 13 } }).error);
  assert.ok(normalizeGradeManual([]).error);
});

// 海外の重賞の一覧(2026-12-29。docs/design/overseas-runs.md「海外の重賞の一覧」)
test("海外の重賞の一覧: 検証と当て方(競馬場・年・含む)", () => {
  const { rows, error } = normalizeOverseasGradeRows([
    { track: "メイダン(UAE)", name: "ドバイワールドカップ", grade: "G1+", from: "", to: "" },
    { track: "", name: "凱旋門賞", grade: "G1", from: 2020, to: null },
  ]);
  assert.equal(error, undefined);
  assert.equal(rows[0].track, "メイダン（UAE）"); // 括弧をそろえる
  assert.equal(overseasListGradeOf({ track: "メイダン（UAE）", race_date: "2026-03-28", race_name: "第30回ドバイワールドカップ" }, rows), "G1+");
  assert.equal(overseasListGradeOf({ track: "キングアブドゥルアジーズ（サウジアラビア）", race_date: "2026-02-20", race_name: "ドバイワールドカップ" }, rows), null);
  assert.equal(overseasListGradeOf({ track: "パリロンシャン（フランス）", race_date: "2025-10-05", race_name: "凱旋門賞" }, rows), "G1");
  assert.equal(overseasListGradeOf({ track: "パリロンシャン（フランス）", race_date: "2019-10-06", race_name: "凱旋門賞" }, rows), null);
  assert.ok(normalizeOverseasGradeRows([{ track: "東京", name: "x", grade: "G1" }]).error); // 括弧の無い競馬場
  assert.ok(normalizeOverseasGradeRows([{ name: "x", grade: "G4" }]).error);
  assert.ok(normalizeOverseasGradeRows([{ name: "x", grade: "G1" }, { name: "x", grade: "G2" }]).error); // 同じ行
});
