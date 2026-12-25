import { test } from "node:test";
import assert from "node:assert/strict";
import { betAdviceOf, adviceBetCombos } from "../public/bet-advice.js";

test("betAdviceOf: 中央・硬 × 自信度中は 3連単 仮想1位1着→仮想2〜4位(2026-12-22〜 仮想1位軸)", () => {
  const a = betAdviceOf({ local: false, rough: { level: "硬", overlap: 4 }, confidence: { level: "" } });
  assert.equal(a.area, "中央");
  assert.equal(a.sig, "硬");
  assert.equal(a.conf, "");
  assert.equal(a.bets[0].text, "3連単 仮想1位1着→仮想2〜4位");
  assert.equal(a.skip, null);
});

test("betAdviceOf: 中央と地方で買い目が違う", () => {
  const jra = betAdviceOf({ local: false, rough: { level: "荒", overlap: 1 }, confidence: { level: "" } });
  const nar = betAdviceOf({ local: true, rough: { level: "荒", overlap: 1 }, confidence: { level: "" } });
  assert.equal(jra.area, "中央");
  assert.equal(nar.area, "地方");
  assert.notDeepEqual(jra.bets, nar.bets);
});

test("betAdviceOf: 案内のある組は skip を返す(見送り・レースが少ない)", () => {
  assert.ok(betAdviceOf({ local: true, rough: { level: "硬", overlap: 4 }, confidence: { level: "" } }).skip.includes("見送り"));
  assert.ok(betAdviceOf({ local: true, rough: { level: "荒", overlap: 0 }, confidence: { level: "低" } }).skip.includes("少ない"));
  assert.equal(betAdviceOf({ local: false, rough: { level: "", overlap: 2 }, confidence: { level: "" } }).skip, null);
});

test("betAdviceOf: 全18組(中央・地方 × 硬・無印・荒 × 高・中・低)に中身がある", () => {
  for (const local of [false, true]) for (const level of ["硬", "", "荒"]) for (const c of ["高", "", "低"]) {
    const a = betAdviceOf({ local, rough: { level, overlap: 2 }, confidence: { level: c } });
    assert.ok(a && a.races > 0 && (a.skip || a.bets.length), `${local}|${level}|${c}`);
  }
});

test("betAdviceOf: 目印か自信度が無ければ null", () => {
  assert.equal(betAdviceOf({ local: false, rough: null, confidence: { level: "高" } }), null);
  assert.equal(betAdviceOf({ local: false, rough: { level: "硬", overlap: 4 }, confidence: null }), null);
});

test("betAdviceOf: 買い目に種類(kind)が付く(2026-12-23〜 買い目を登録)", () => {
  const a = betAdviceOf({ local: false, rough: { level: "硬", overlap: 4 }, confidence: { level: "" } });
  assert.equal(a.bets[0].kind, "st");
});

test("adviceBetCombos: 3連単 仮想1位1着→仮想2〜4位 は 6点", () => {
  const r = adviceBetCombos("st", { axis: 5, finish24: [3, 8, 1], picks: [5, 3, 9, 2] });
  assert.equal(r.bet_type, "sanrentan");
  assert.equal(r.method, "nagashi");
  assert.equal(r.combos.length, 6);
  assert.ok(r.combos.every((c) => c[0] === 5));
  assert.deepEqual(r.structure, { axis: [5], partners: [1, 3, 8], multi: false, axis_positions: { 1: 5 } }); // かごで「軸」「相手」と出す
});

test("adviceBetCombos: 推奨馬を足すと重なりを除いて相手が増える。馬連は小さい順", () => {
  const r = adviceBetCombos("umarenPicks", { axis: 5, finish24: [3, 8, 1], picks: [5, 3, 9, 2] });
  assert.deepEqual(r.combos, [[3, 5], [5, 8], [1, 5], [5, 9], [2, 5]]);
  const st3 = adviceBetCombos("st3", { axis: 5, finish24: [3, 8, 1], picks: [5, 3, 9, 2] });
  assert.equal(st3.combos.length, 4 * 3); // 相手 3,8,1,9
});

test("adviceBetCombos: 3連複・単勝・軸なし", () => {
  assert.deepEqual(adviceBetCombos("trio", { axis: 5, finish24: [3, 8, 1] }).combos, [[3, 5, 8], [1, 3, 5], [1, 5, 8]]);
  assert.deepEqual(adviceBetCombos("fuku", { axis: 5 }).combos, [[5]]);
  assert.equal(adviceBetCombos("st", { axis: null, finish24: [1, 2] }), null);
});

test("adviceReturnsOf: 払戻と突き合わせる(馬連は順不同・3連単は順番どおり)", async () => {
  const { adviceReturnsOf } = await import("../public/bet-advice.js");
  const pay = { tan: [{ combo: [5], rate: 320 }], fuku: [{ combo: [5], rate: 140 }, { combo: [3], rate: 200 }], umaren: [{ combo: [3, 5], rate: 1500 }], sanrentan: [{ combo: [5, 3, 8], rate: 9000 }] };
  const r = adviceReturnsOf({ axis: 5, finish24: [3, 8, 1], picks: [] }, pay);
  assert.deepEqual(r.tan, { pts: 1, ret: 320 });
  assert.deepEqual(r.umaren, { pts: 3, ret: 1500 });
  assert.deepEqual(r.st, { pts: 6, ret: 9000 });
  assert.equal(r.trio, undefined); // 3連複の払戻が無いレースは数えない
});

test("buildAdviceTable: 回収率の高い順に2つ・150件未満は「少ない」・1位85%未満は見送り", async () => {
  const { buildAdviceTable, betAdviceOf } = await import("../public/bet-advice.js");
  const rows = [];
  for (let i = 0; i < 200; i++) rows.push({ local: false, sig: "硬", conf: "高", returns: { tan: { pts: 1, ret: i % 2 ? 0 : 240 }, fuku: { pts: 1, ret: 110 }, st: { pts: 6, ret: i % 10 ? 0 : 6000 } } });
  for (let i = 0; i < 20; i++) rows.push({ local: true, sig: "", conf: "", returns: { fuku: { pts: 1, ret: 70 } } });
  const t = buildAdviceTable(rows);
  assert.equal(t.races, 220);
  const c = t.jra["硬|高"];
  assert.equal(c.n, 200);
  assert.deepEqual(c.bets.map((b) => b[0]), ["tan", "fuku"]); // 単勝120%・複勝110%・3連単100%
  assert.equal(c.bets[0][1], 120);
  assert.equal(c.skip, null);
  assert.equal(t.nar["|"].skip, "過去のレースが少ない");
  const a = betAdviceOf({ local: false, rough: { level: "硬" }, confidence: { level: "高" }, table: t });
  assert.equal(a.bets[0].text, "単勝 仮想1位");
  assert.equal(a.bets[0].kind, "tan");
  assert.equal(a.races, 200);
  // 表に無い組はおすすめなし、表が無ければ手で集計した表
  assert.equal(betAdviceOf({ local: false, rough: { level: "荒" }, confidence: { level: "" }, table: t }), null);
  assert.ok(betAdviceOf({ local: false, rough: { level: "荒" }, confidence: { level: "" } }).bets.length > 0);
  const thin = buildAdviceTable(Array.from({ length: 160 }, () => ({ local: false, sig: "", conf: "高", returns: { fuku: { pts: 1, ret: 80 } } })));
  assert.match(thin.jra["|高"].skip, /見送り/);
});

test("adviceBetCombos: 9種類すべてが買い目の文どおりの軸・相手・券種になる(2026-12-23 確認)", async () => {
  const { adviceBetCombos, ADVICE_BET_TEXT, ADVICE_KINDS } = await import("../public/bet-advice.js");
  // 画面の例(大井8R): 仮想1位 3、仮想2〜4位 1,7,4、推奨馬 総合3・爆走1・安定7・展開5
  const race = { axis: 3, finish24: [1, 7, 4], picks: [3, 1, 7, 5] };
  const expect = {
    tan: ["tan", null, 1], fuku: ["fuku", null, 1],
    umaren: ["umaren", [1, 4, 7], 3], umarenPicks: ["umaren", [1, 4, 5, 7], 4],
    umatan: ["umatan", [1, 4, 7], 3], trio: ["sanrenpuku", [1, 4, 7], 3],
    st: ["sanrentan", [1, 4, 7], 6], st3: ["sanrentan", [1, 4, 7], 6], stPicks: ["sanrentan", [1, 4, 5, 7], 12],
  };
  assert.deepEqual([...ADVICE_KINDS].sort(), Object.keys(expect).sort());
  for (const kind of ADVICE_KINDS) {
    const r = adviceBetCombos(kind, race);
    const [bt, partners, n] = expect[kind];
    assert.equal(r.bet_type, bt, ADVICE_BET_TEXT[kind]);
    assert.equal(r.combos.length, n, ADVICE_BET_TEXT[kind]);
    assert.deepEqual(r.structure?.partners ?? null, partners, ADVICE_BET_TEXT[kind]);
    if (r.structure) assert.deepEqual(r.structure.axis, [3]);
    // 着順のある券種は軸が1着、順不同の券種は軸を含む
    for (const c of r.combos) assert.ok(bt === "umatan" || bt === "sanrentan" ? c[0] === 3 : c.includes(3), ADVICE_BET_TEXT[kind]);
    assert.equal(new Set(r.combos.map((c) => c.join("-"))).size, n, `${ADVICE_BET_TEXT[kind]} に重複が無い`);
  }
  // 推奨馬が仮想2〜4位と重ならなければ「と◎〇△」は相手が増える
  assert.equal(adviceBetCombos("st3", { axis: 3, finish24: [1, 7, 4], picks: [9, 10, 11, 12] }).combos.length, 6 * 5);
});

test("allocateAdviceBudget: 上6割・下4割、買い目の中は同じ額、残りは単勝・複勝へ、予算を超えない(2026-12-23)", async () => {
  const { allocateAdviceBudget: a } = await import("../public/bet-advice.js");
  const sum = (b, u) => b.reduce((s, x, i) => s + x.points * u[i], 0);
  const st6fuku = [{ points: 6 }, { points: 1, single: true }];
  assert.deepEqual(a(1000, st6fuku), [100, 400]); // 3連単 600円(6点×100)・複勝は残りも入れて400円
  assert.deepEqual(a(3000, [{ points: 6 }, { points: 3 }]), [300, 400]); // 1800+1200 = 3000
  assert.deepEqual(a(1000, [{ points: 1, single: true }, { points: 1, single: true }]), [600, 400]);
  assert.deepEqual(a(2000, [{ points: 3 }]), [600]); // 1つだけなら全部(1800円。100円単位で同じ額)
  assert.deepEqual(a(500, st6fuku), [0, 500]); // 3連単6点は買えない
  for (const [b, bets] of [[1000, [{ points: 12 }, { points: 4 }]], [700, st6fuku], [10000, [{ points: 10 }, { points: 3 }]]]) {
    assert.ok(sum(bets, a(b, bets)) <= b);
  }
  assert.deepEqual(a(0, st6fuku), [0, 0]);
});

test("buildAdviceTable・betAdviceOf: 中央の重賞は重賞だけの表、組が150件未満なら中央の表(2026-12-25)", async () => {
  const { buildAdviceTable, betAdviceOf, adviceTableForClient } = await import("../public/bet-advice.js");
  // 平場 400 件は単勝がよく、重賞 200 件(硬・中)は 3連単 がよい。重賞 30 件(荒・低)は少ない
  const rows = [
    ...Array.from({ length: 400 }, () => ({ local: false, graded: false, sig: "硬", conf: "", returns: { tan: { pts: 1, ret: 130 }, st: { pts: 6, ret: 300 } } })),
    ...Array.from({ length: 200 }, () => ({ local: false, graded: true, sig: "硬", conf: "", returns: { tan: { pts: 1, ret: 50 }, st: { pts: 6, ret: 1200 } } })),
    ...Array.from({ length: 30 }, () => ({ local: false, graded: true, sig: "荒", conf: "低", returns: { fuku: { pts: 1, ret: 200 } } })),
    ...Array.from({ length: 200 }, () => ({ local: false, graded: false, sig: "荒", conf: "低", returns: { tan: { pts: 1, ret: 90 } } })),
  ];
  const t = buildAdviceTable(rows);
  assert.equal(t.races, 830);
  assert.equal(t.graded_races, 230);
  assert.equal(t.graded["硬|"].n, 200);
  assert.equal(t.jra["硬|"].n, 600); // 重賞は中央にも入る
  const rough = { level: "硬" }, conf = { level: "" };
  const g = betAdviceOf({ local: false, graded: true, rough, confidence: conf, table: t });
  assert.equal(g.area, "中央の重賞");
  assert.equal(g.bets[0].kind, "st");
  assert.equal(g.graded_note, null);
  const flat = betAdviceOf({ local: false, graded: false, rough, confidence: conf, table: t });
  assert.equal(flat.area, "中央");
  assert.equal(flat.races, 600);
  // 少ない組は中央の表+案内
  const few = betAdviceOf({ local: false, graded: true, rough: { level: "荒" }, confidence: { level: "低" }, table: t });
  assert.equal(few.area, "中央");
  assert.equal(few.races, 230);
  assert.match(few.graded_note, /30件/);
  // 地方は graded を見ない。表に graded が無い(前の版)なら中央の表
  assert.equal(betAdviceOf({ local: true, graded: true, rough, confidence: conf, table: t }), null);
  const old = { ...t, graded: undefined };
  assert.equal(betAdviceOf({ local: false, graded: true, rough, confidence: conf, table: old }).area, "中央");
  // 画面へ渡す形にも graded が入る(all は除く)
  const c = adviceTableForClient(t);
  assert.equal(c.graded["硬|"].n, 200);
  assert.equal(c.graded["硬|"].all, undefined);
  assert.equal(betAdviceOf({ local: false, graded: true, rough, confidence: conf, table: { ...c, v: t.v } }).area, "中央の重賞");
});

test("isJraGradedRace: 中央の G1〜G3 だけ(条件に G が無い昔の重賞は重賞一覧で当てる)", async () => {
  const { isJraGradedRace } = await import("../functions/api/_lib/bet-advice-table.js");
  assert.equal(isJraGradedRace({ track: "中山", race_name: "有馬記念", class_flags: "3歳以上 オープン (国際)(指定) 定量 G1" }, null), true);
  assert.equal(isJraGradedRace({ track: "東京", race_name: "アイルランドT", class_flags: "3歳以上 オープン (国際)(特指) 別定 G2" }, null), true);
  assert.equal(isJraGradedRace({ track: "中山", race_name: "ディセンバーS", class_flags: "3歳以上 オープン (国際)(特指) 別定 L" }, null), false);
  assert.equal(isJraGradedRace({ track: "中山", race_name: "3歳以上2勝クラス", class_flags: "3歳以上 2勝クラス" }, null), false);
  assert.equal(isJraGradedRace({ track: "大井", race_name: "東京大賞典", class_flags: "G1" }, null), false);
});
