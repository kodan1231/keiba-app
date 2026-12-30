import { test } from "node:test";
import assert from "node:assert/strict";
import { narGradeKeyOf, narGradeRowsOf, normalizeNarGradeRows, normalizeNarManual, resolveNarLevels, narGradesContext, narOpenStepOf, computeGradeLevels, stickyGradeLevels, GRADE_PAIR_MIN, NAR_GRADE_DEFAULTS, NAR_LEVEL_MIN_N } from "../functions/api/_lib/nar-grades.js";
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

test("自動の段(版2): 同じ馬が別の格を続けて走ったときの着順の差から、中央・地方・海外を1つの物差しで推し量る", () => {
  const races = new Map();
  const results = [];
  let id = 0;
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  // 本当の段(中央 OP 4〜G1 8・地方 Jpn2 5.5・海外 G1+ 10)と、その格のレース
  const cls = {
    "jra:OP": [4, "東京", "4歳以上 オープン"], "jra:L": [5, "東京", "4歳以上 オープン リステッド"], "jra:G3": [6, "東京", "4歳以上 オープン G3"],
    "jra:G2": [7, "東京", "4歳以上 オープン G2"], "jra:G1": [8, "東京", "4歳以上 オープン G1"], "nar:Jpn2": [5.5, "大井", "Jpn2"],
    "ovs:G1+": [10, "メイダン（UAE）", "G1 国内G1より上"],
  };
  const keys = Object.keys(cls);
  const ovsSize = new Map();
  const run = (key, date, h, ability) => {
    const [L, track, flags] = cls[key];
    const r = { id: ++id, race_date: date, track, course_type: "ダート", race_name: `テスト${id}`, class_flags: flags };
    races.set(r.id, r);
    const s = Math.min(1, Math.max(0, 0.5 + 0.08 * (ability - L) + (rnd() - 0.5) * 0.1));
    const fin = Math.round(1 + (1 - s) * 9);
    results.push({ race_id: r.id, horse_key: h, status: "finished", finish_position: fin });
    if (track.includes("（")) ovsSize.set(r.id, 10); // 海外は日本の馬だけ(頭数は races.field_size)
    else for (let f = 1; f <= 9; f++) results.push({ race_id: r.id, horse_key: `f${r.id}_${f}`, status: "finished", finish_position: f });
  };
  for (let i = 0; i < 1400; i++) {
    const a = 3 + rnd() * 8;
    const k1 = keys[Math.floor(rnd() * keys.length)];
    let k2 = keys[Math.floor(rnd() * keys.length)];
    if (k2 === k1) k2 = keys[(keys.indexOf(k1) + 1) % keys.length];
    run(k1, "2026-01-10", `h${i}`, a);
    run(k2, "2026-02-20", `h${i}`, a);
  }
  // 障害・牝馬限定は使わない
  const jump = { id: ++id, race_date: "2026-01-10", track: "中山", course_type: "障害", race_name: "J", class_flags: "障害 オープン G1" };
  races.set(jump.id, jump);
  const out = computeGradeLevels(races, results, [{ track: "", name: "テスト", grade: "Jpn2", from: null, to: null }], { raceClassOf, fieldSizeOf: (rid) => ovsSize.get(rid) });
  assert.equal(out.v, 2);
  assert.equal(out.jra.OP.level, 4);
  assert.equal(out.jra.G1.level, 8);
  const near = (v, want, tol = 0.5) => assert.ok(Math.abs(v - want) <= tol, `${v} は ${want} 前後のはず`);
  near(out.jra.L.level, 5);
  near(out.jra.G3.level, 6);
  near(out.jra.G2.level, 7);
  near(out.nar.Jpn2.level, 5.5);
  near(out.ovs["G1+"].level, 10, 0.8);
  assert.ok(out.nar.Jpn2.n >= GRADE_PAIR_MIN);
  assert.equal(out.nar.Jpn1.level, null); // 組が無い
  assert.ok(out.beta > 0);
  // 使う段: 中央の自動の段が使われ、地方・海外の自動の段もそのまま(中央を直していない)
  const ctx = narGradesContext({ rows: [] }, out, {}, null);
  assert.equal(ctx.jra.G3, out.jra.G3.level);
  assert.equal(ctx.levels.Jpn2, out.nar.Jpn2.level);
  assert.equal(ctx.ovs["G1+"], out.ovs["G1+"].level);
  // 中央の G1 を手で 9 にすると、物差しの上の方の地方・海外も動く
  const ctx2 = narGradesContext({ rows: [] }, out, {}, { jra: { G1: 9 }, ovs: {} });
  assert.ok(ctx2.ovs["G1+"] > ctx.ovs["G1+"]);
  // 揺れ止め: 差が小さい格は前の段のまま、大きい格は新しい段
  const prev = { ...out, jra: { ...out.jra, G3: { level: out.jra.G3.level + 0.1, n: 1 } }, nar: { ...out.nar, Jpn2: { level: out.nar.Jpn2.level + 0.5, n: 1 } } };
  const st = stickyGradeLevels(out, prev);
  assert.equal(st.jra.G3.level, out.jra.G3.level + 0.1);
  assert.equal(st.nar.Jpn2.level, out.nar.Jpn2.level);
  assert.equal(stickyGradeLevels(out, { v: 1 }), out);
});

test("自動の段: 物差しの両端(中央の OP・G1)の組が無ければ段は出さない", () => {
  const out = computeGradeLevels(new Map(), [], [], { raceClassOf });
  assert.equal(out.beta, null);
  assert.equal(out.jra.G3.level, null);
});

test("名前の照合は末尾の一致で、A・B・C の級があるレースには当てない(2026-12-30)", async () => {
  const { raceClassInfo } = await import("../public/race-class.js");
  const rows = narGradeRowsOf(null);
  const r = (race_name, class_flags, track = "門別") => ({ track, race_date: "2026-11-01", race_name, class_flags });
  for (const x of [r("来年も門別でJBC2歳優駿(C1)", null), r("来年も門別でJBC2歳優駿(C1)", "3歳以上 C1"), r("来年も門別でJBC2(C1)", null), r("来年も門別でJBC2歳優駿", "3歳以上 C1")]) {
    assert.equal(raceClassInfo(x).label, "C1");
    assert.equal(narGradeKeyOf(x, rows), null);
    assert.equal(raceClassOf(x), null);
  }
  assert.equal(narGradeKeyOf(r("帝王賞ウィーク特別", "3歳以上"), rows), null);
  assert.equal(narGradeKeyOf(r("東京盃(JBCスプリント指定競走)", "", "大井"), rows), null);
  for (const [n, g] of [["第49回農林水産大臣賞典 帝王賞", "Jpn1"], ["帝王賞農林水産大臣賞典", "Jpn1"], ["第38回マイルチャンピオンシップ南部杯(Jpn1)", "Jpn1"], ["第71回東京大賞典競走(GI)", "G1"], ["第23回JBCクラシック競走", "Jpn1"]]) {
    assert.equal(narGradeKeyOf(r(n, "3歳以上 オープン", "大井"), rows), g, n);
    assert.ok(raceClassInfo(r(n, "3歳以上 オープン", "大井")).level >= 53, n);
  }
  assert.equal(narGradeKeyOf(r("JBC2歳優駿", "2歳 オープン"), rows), "Jpn1");
});
