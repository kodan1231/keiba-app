import { test } from "node:test";
import assert from "node:assert/strict";
import { narGradeKeyOf, narGradeRowsOf, normalizeNarGradeRows, normalizeNarManual, resolveNarLevels, narGradesContext, narOpenStepOf, computeNarGradeLevels, NAR_GRADE_DEFAULTS, NAR_LEVEL_MIN_N } from "../functions/api/_lib/nar-grades.js";
import { raceClassOf } from "../functions/api/_lib/race-classification.js";

// 地方の重賞の格(2026-12-28。docs/design/race-class.md「地方の重賞の格」)
test("一覧で地方の重賞を当てる。条件・レース名の格の語が先、競馬場・年・トライアルを見る", () => {
  const rows = [
    { track: "", name: "東京大賞典", grade: "G1", from: null, to: null },
    { track: "船橋", name: "かしわ記念", grade: "Jpn1", from: null, to: null },
    { track: "", name: "テスト杯", grade: "Jpn3", from: null, to: 2024 },
    { track: "", name: "テスト杯", grade: "Jpn2", from: 2025, to: null },
  ];
  assert.equal(narGradeKeyOf({ track: "大井", race_date: "2026-12-29", race_name: "第72回東京大賞典競走", class_flags: "3歳以上" }, rows), "G1");
  assert.equal(narGradeKeyOf({ track: "大井", race_date: "2026-05-05", race_name: "かしわ記念", class_flags: "" }, rows), null); // 競馬場が違う
  assert.equal(narGradeKeyOf({ track: "船橋", race_date: "2026-05-05", race_name: "かしわ記念", class_flags: "" }, rows), "Jpn1");
  assert.equal(narGradeKeyOf({ track: "川崎", race_date: "2024-06-01", race_name: "テスト杯", class_flags: "" }, rows), "Jpn3");
  assert.equal(narGradeKeyOf({ track: "川崎", race_date: "2025-06-01", race_name: "テスト杯", class_flags: "" }, rows), "Jpn2");
  assert.equal(narGradeKeyOf({ track: "川崎", race_date: "2025-06-01", race_name: "テスト杯トライアル", class_flags: "" }, rows), null);
  // 途中で切れたレース名(2026-12-28)。4文字未満の切れ端は当てない
  const ng = [{ track: "", name: "名古屋グランプリ", grade: "Jpn2", from: null, to: null }];
  assert.equal(narGradeKeyOf({ track: "名古屋", race_date: "2026-12-23", race_name: "第26回名古屋グラン", class_flags: "" }, ng), "Jpn2");
  assert.equal(narGradeKeyOf({ track: "名古屋", race_date: "2026-12-23", race_name: "名古屋", class_flags: "" }, ng), null);
  // 条件の語が先
  assert.equal(narGradeKeyOf({ track: "大井", race_date: "2026-12-29", race_name: "東京大賞典", class_flags: "Jpn1" }, rows), "Jpn1");
  assert.equal(narGradeKeyOf({ track: "大井", race_date: "2026-01-01", race_name: "テスト記念 S2", class_flags: "" }, rows), "R2");
  // 中央・海外は当てない
  assert.equal(narGradeKeyOf({ track: "東京", race_date: "2026-12-29", race_name: "東京大賞典", class_flags: "" }, rows), null);
  assert.equal(narGradeKeyOf({ track: "メイダン（UAE）", race_date: "2026-03-28", race_name: "東京大賞典", class_flags: "" }, rows), null);
  // 保存していなければ既定の一覧
  assert.ok(narGradeRowsOf(null).some((r) => r.name === "東京大賞典" && r.grade === "G1"));
  assert.deepEqual(narGradeRowsOf({ rows: [] }), []);
  // 一覧でオープンにする(raceClassOf は条件・名前の語と既定の一覧だけ。一覧で当てるのは採点の準備〈ctx.narStepOf〉)
  assert.equal(raceClassOf({ track: "大井", race_name: "第72回東京大賞典競走", class_flags: "" }), "open");
});

test("一覧・手動の段の検証と、使う段(手動 → 自動〈頭数が足りるとき〉→ 既定)", () => {
  assert.ok(normalizeNarGradeRows([{ name: "", grade: "G1" }]).error);
  assert.ok(normalizeNarGradeRows([{ name: "a", grade: "G9" }]).error);
  assert.ok(normalizeNarGradeRows([{ name: "a", grade: "G1", from: 2026, to: 2025 }]).error);
  assert.ok(normalizeNarGradeRows([{ name: "a", grade: "G1" }, { name: "a", grade: "Jpn1" }]).error);
  assert.deepEqual(normalizeNarGradeRows([{ track: " 大井 ", name: "東京大賞典", grade: "G1", from: "", to: "2030" }]).rows, [{ track: "大井", name: "東京大賞典", grade: "G1", from: null, to: 2030 }]);
  assert.deepEqual(normalizeNarManual({ Jpn2: "5.25", Jpn3: "" }).manual, { Jpn2: 5.3 });
  assert.ok(normalizeNarManual({ Jpn2: 13 }).error); // 上限 12(2026-12-29。以前は 10)
  const auto = { auto: { Jpn1: { level: 6.2, n: NAR_LEVEL_MIN_N }, Jpn2: { level: 4.4, n: NAR_LEVEL_MIN_N - 1 } } };
  const lv = resolveNarLevels(auto, { Jpn3: 4.5 });
  assert.equal(lv.Jpn1, 6.2);
  assert.equal(lv.Jpn2, NAR_GRADE_DEFAULTS.Jpn2); // 頭数が足りない
  assert.equal(lv.Jpn3, 4.5);
  assert.equal(lv.G1, NAR_GRADE_DEFAULTS.G1);
  const nar = narGradesContext({ rows: [{ track: "", name: "帝王賞", grade: "Jpn1", from: null, to: null }] }, auto, {});
  assert.equal(narOpenStepOf({ track: "大井", race_date: "2026-06-24", race_name: "帝王賞", class_flags: "" }, nar), 2.2);
  assert.equal(narOpenStepOf({ track: "大井", race_date: "2026-06-24", race_name: "黎明賞", class_flags: "" }, nar), null);
});

test("自動の段: 地方の重賞から来た馬の中央の次走の着順を、中央の OP〜G1 から来た馬と比べる", () => {
  const races = new Map();
  const results = [];
  let id = 0;
  let horse = 0;
  const addRace = (track, date, name, flags, ct = "ダート") => {
    const r = { id: ++id, race_date: date, track, course_type: ct, race_name: name, class_flags: flags };
    races.set(r.id, r);
    return r;
  };
  // 次走は中央のダートの G3(10頭)。前走の格ごとに、次走の着順を決める(段が高いほど上の着順)
  // 中央の OP(段4)→ 8着前後、G3(6)→ 5着前後、G1(8)→ 2着前後、地方の Jpn2 → 7着前後(段 4.5 前後のはず)
  const finOf = { J4: 8, J6: 5, J8: 2, Jpn2: 7 };
  const prevOf = {
    J4: () => addRace("東京", "2026-01-10", "テストS", "4歳以上 オープン"),
    J6: () => addRace("東京", "2026-01-10", "テストG3", "4歳以上 オープン G3"),
    J8: () => addRace("東京", "2026-01-10", "テストG1", "4歳以上 オープン G1"),
    Jpn2: () => addRace("大井", "2026-01-10", "テスト盃", "Jpn2"),
  };
  for (let k = 0; k < 40; k++) {
    const next = addRace("中山", "2026-03-01", `次走${k}`, "4歳以上 オープン G3");
    const used = new Set();
    for (const key of Object.keys(finOf)) {
      const prev = prevOf[key]();
      const h = `h${++horse}`;
      results.push({ race_id: prev.id, horse_key: h, status: "finished", finish_position: 1 });
      results.push({ race_id: prev.id, horse_key: `x${horse}`, status: "finished", finish_position: 2 });
      const fin = finOf[key];
      used.add(fin);
      results.push({ race_id: next.id, horse_key: h, status: "finished", finish_position: fin });
    }
    for (let f = 1; f <= 10; f++) if (!used.has(f)) results.push({ race_id: next.id, horse_key: `o${k}_${f}`, status: "finished", finish_position: f });
  }
  const out = computeNarGradeLevels(races, results, [], { raceClassOf });
  assert.equal(out.auto.Jpn2.n, 40);
  assert.ok(out.auto.Jpn2.level > 4 && out.auto.Jpn2.level < 6, `Jpn2 ${out.auto.Jpn2.level}`);
  assert.equal(out.jra["4"].n, 40);
  assert.equal(out.auto.G1.n, 0);
  assert.equal(out.auto.G1.level, null);
});
