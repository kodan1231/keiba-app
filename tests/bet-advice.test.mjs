import { test } from "node:test";
import assert from "node:assert/strict";
import { betAdviceOf, adviceBetCombos } from "../public/bet-advice.js";

test("betAdviceOf: 表が無ければ全18組とも中央は単勝+3連単・地方は単勝+馬単(◎が軸)で、過去の成績は出さない(2026-12-31)", () => {
  for (const local of [false, true]) for (const level of ["硬", "", "荒"]) for (const c of ["高", "", "低"]) {
    const a = betAdviceOf({ local, rough: { level, overlap: 2 }, confidence: { level: c } });
    assert.equal(a.area, local ? "地方" : "中央");
    assert.equal(a.sig, level);
    assert.equal(a.conf, c);
    assert.deepEqual(a.bets, [{ text: "単勝 ◎", ret: null, points: 1, kind: "tanPick" }, local
      ? { text: "馬単 ◎→〇▲☆", ret: null, points: 3, kind: "umatanPick" } : { text: "3連単 ◎1着→仮想上位4頭", ret: null, points: 12, kind: "stPick" }]);
    assert.equal(a.races, null);
    assert.equal(a.plan, null);
    assert.deepEqual(a.shares, [0.7, 0.3]);
  }
  // 前の版の表(仮想1位を軸に選んだもの)は使わない
  assert.equal(betAdviceOf({ local: false, rough: { level: "" }, confidence: { level: "" }, table: { v: 1, jra: { "|": { n: 500, bets: [["fuku", 90, 1]] } }, nar: {} } }).bets[0].kind, "tanPick");
});

test("betAdviceOf: 目印か自信度が無ければ null", () => {
  assert.equal(betAdviceOf({ local: false, rough: null, confidence: { level: "高" } }), null);
  assert.equal(betAdviceOf({ local: false, rough: { level: "硬", overlap: 4 }, confidence: null }), null);
});

test("adviceBetCombos: 単勝 ◎ は推奨馬の先頭の1点。仮想1位が無くても作れ、◎の番号が無ければ別の馬にしない(2026-12-31)", async () => {
  const { adviceRaceOf } = await import("../public/bet-advice.js");
  assert.deepEqual(adviceBetCombos("tanPick", { axis: 5, finish24: [3, 8, 1], picks: [9, 5, 3, 2] }), { bet_type: "tan", method: "normal", combos: [[9]] });
  assert.deepEqual(adviceBetCombos("tanPick", { axis: null, picks: [9] }).combos, [[9]]);
  assert.equal(adviceBetCombos("tanPick", { axis: 5, picks: [] }), null);
  const fh = [1, 2, 3, 4, 5].map((rank) => ({ rank }));
  assert.equal(adviceBetCombos("tanPick", adviceRaceOf([1, 0, 2, 3], fh, [11, null, 13, 14, 15])), null); // ◎の番号なし → 〇を買わない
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

test("buildAdviceTable: 中央は単勝+3連単・地方は単勝+馬単(◎が軸)に固定。150件未満は「少ない」(2026-12-31)", async () => {
  const { buildAdviceTable, betAdviceOf, adviceTableForClient } = await import("../public/bet-advice.js");
  const rows = [];
  for (let i = 0; i < 200; i++) rows.push({ local: false, sig: "硬", conf: "高", returns: { tanPick: { pts: 1, ret: i % 4 ? 0 : i % 8 ? 200 : 400 }, stPick: { pts: 12, ret: i % 8 ? 0 : 4800 }, tan: { pts: 1, ret: i % 2 ? 0 : 240 }, fuku: { pts: 1, ret: 110 }, st: { pts: 6, ret: i % 10 ? 0 : 6000 } } });
  for (let i = 0; i < 20; i++) rows.push({ local: true, sig: "", conf: "", returns: { tanPick: { pts: 1, ret: 70 }, fuku: { pts: 1, ret: 90 } } });
  for (let i = 0; i < 4; i++) rows.push({ local: true, sig: "荒", conf: "高", returns: { tanPick: { pts: 1, ret: 80 } } }); // 前半・後半に分けられない
  const t = buildAdviceTable(rows);
  assert.equal(t.races, 224);
  const c = t.jra["硬|高"];
  assert.equal(c.n, 200);
  assert.deepEqual(c.bets, [["tanPick", 75, 1], ["stPick", 50, 12]]); // 単勝 仮想1位120%・複勝110%の方が高くても、◎を軸にした2つ(単勝は400円25回・200円25回)のまま
  assert.deepEqual(c.share, [0.7, 0.3]);
  assert.deepEqual([c.plan.ret, c.plan.hit, c.plan.x3], [67.5, 25, 12.5]); // 75%×0.7+50%×0.3。3倍以上は単勝400円と3連単2,400円が重なる25回
  assert.equal(c.all.tan[0], 120); // 内訳には全部の種類を残す
  assert.deepEqual(t.nar["荒|高"].bets, [["tanPick", 80, 1], ["umatanPick", null, 3]]);
  assert.equal(t.nar["荒|高"].plan, null);
  assert.equal(c.skip, null);
  assert.equal(t.nar["|"].skip, "過去のレースが少ない");
  const a = betAdviceOf({ local: false, rough: { level: "硬" }, confidence: { level: "高" }, table: t });
  assert.equal(a.bets[0].text, "単勝 ◎");
  assert.equal(a.bets[0].kind, "tanPick");
  assert.equal(a.races, 200);
  assert.equal(a.plan.x3, 12.5);
  // 表に無い組はおすすめなし
  assert.equal(betAdviceOf({ local: false, rough: { level: "荒" }, confidence: { level: "" }, table: t }), null);
  assert.ok(betAdviceOf({ local: false, rough: { level: "荒" }, confidence: { level: "" } }).bets.length > 0);
  const thin = buildAdviceTable(Array.from({ length: 160 }, () => ({ local: false, sig: "", conf: "高", returns: { tanPick: { pts: 1, ret: 80 } } })));
  assert.equal(thin.jra["|高"].skip, null);
  assert.equal(betAdviceOf({ local: false, rough: { level: "" }, confidence: { level: "高" }, table: thin }).pass, false); // 実際の購入が無ければ無印
  assert.equal(adviceTableForClient(t).actual, null);
});

test("adviceBetCombos: 14種類すべてが買い目の文どおりの軸・相手・券種になる(2026-12-23 確認)", async () => {
  const { adviceBetCombos, ADVICE_BET_TEXT, ADVICE_KINDS } = await import("../public/bet-advice.js");
  // 画面の例(大井8R): 仮想1位 3、仮想2〜4位 1,7,4、推奨馬 総合3・爆走1・安定7・展開5
  const race = { axis: 3, finish24: [1, 7, 4], picks: [3, 1, 7, 5], finish26: [1, 7, 4, 8, 9], roles: [3, 1, 6, 2] };
  const expect = {
    tanPick: ["tan", null, 1], stPick: ["sanrentan", [1, 4, 7, 8], 12], umatanPick: ["umatan", [1, 2, 6], 3], tan: ["tan", null, 1], fuku: ["fuku", null, 1],
    umaren: ["umaren", [1, 4, 7], 3], umarenPicks: ["umaren", [1, 4, 5, 7], 4],
    wide: ["wide", [1, 4, 7], 3], wideBox: ["wide", null, 6],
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
    if (kind === "wideBox") {
      assert.equal(r.method, "box");
      assert.deepEqual(r.structure.numbers, [1, 3, 4, 7]);
      assert.deepEqual(r.combos, [[1, 3], [1, 4], [1, 7], [3, 4], [3, 7], [4, 7]]);
      assert.equal(adviceBetCombos(kind, { axis: 3, finish24: [1, 7] }), null); // 4頭そろわなければ作らない
      continue;
    }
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
    ...Array.from({ length: 400 }, () => ({ local: false, graded: false, sig: "硬", conf: "", returns: { tanPick: { pts: 1, ret: 90 }, tan: { pts: 1, ret: 130 }, st: { pts: 6, ret: 300 } } })),
    ...Array.from({ length: 200 }, () => ({ local: false, graded: true, sig: "硬", conf: "", returns: { tan: { pts: 1, ret: 50 }, st: { pts: 6, ret: 1200 } } })),
    ...Array.from({ length: 30 }, () => ({ local: false, graded: true, sig: "荒", conf: "低", returns: { fuku: { pts: 1, ret: 200 } } })),
    ...Array.from({ length: 200 }, () => ({ local: false, graded: false, sig: "荒", conf: "低", returns: { tanPick: { pts: 1, ret: 90 } } })),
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
  assert.equal(few.bets[0].kind, "tanPick"); // 重賞でも組が少なければ中央の「単勝 ◎」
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

test("重賞の表: 相手は仮想2〜6位、選ぶ順は大きい払戻の上位2件を除いた回収率(2026-12-25)", async () => {
  const ba = await import("../public/bet-advice.js");
  // 3連単は1回だけ大当たり(回収率は高いが上位2件を除くと0)、複勝はこつこつ当たる
  const rows = [];
  for (let i = 0; i < 200; i++) {
    const big = i === 0 ? 1000000 : 0;
    const ret = { tan: { pts: 1, ret: i % 4 === 0 ? 300 : 0 }, fuku: { pts: 1, ret: i % 2 === 0 ? 170 : 0 }, st: { pts: 20, ret: big } };
    rows.push({ local: false, graded: true, sig: "", conf: "", returns: ret, returns_wide: ret });
  }
  const t = ba.buildAdviceTable(rows);
  const g = t.graded["|"];
  assert.equal(g.wide, 5);
  assert.equal(g.trim, 2);
  // 2026-12-29〜 前半・後半の小さい方の回収率+的中率で選ぶ。複勝だけ(85%・的中50%)が単勝との組より上。3連単(後半は0)は選ばない
  assert.deepEqual(g.bets.map((b) => b[0]), ["fuku"]);
  assert.ok(!t.jra["|"].bets.some((b) => b[0] === "st"));
  assert.equal(g.all.st[3], 0);
  // betAdviceOf は wide 5 と「仮想2〜6位」の文を返す。中央の表なら3
  const a = ba.betAdviceOf({ local: false, graded: true, rough: { level: "" }, confidence: { level: "" }, table: { ...t, graded: { "|": { ...g, bets: [["st", 120, 20]] } } } });
  assert.equal(a.wide, 5);
  assert.equal(a.bets[0].text, "3連単 仮想1位1着→仮想2〜6位");
  assert.equal(ba.betAdviceOf({ local: false, rough: { level: "" }, confidence: { level: "" }, table: t }).wide, 3);
  // 画面へ渡す表にも wide が残る
  assert.equal(ba.adviceTableForClient(t).graded["|"].wide, 5);
  assert.equal(ba.adviceTableForClient(t).jra["|"].wide, undefined);
});

test("adviceBetCombos・adviceRaceOf: wide 5 は仮想2〜6位を相手にする(2026-12-25)", async () => {
  const ba = await import("../public/bet-advice.js");
  const fh = [1, 2, 3, 4, 5, 6, 7].map((rank) => ({ rank }));
  const r = ba.adviceRaceOf([0, 1, 2, 3], fh, [11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual(r.finish24, [12, 13, 14]);
  assert.deepEqual(r.finish26, [12, 13, 14, 15, 16]);
  assert.equal(ba.adviceBetCombos("umaren", r).combos.length, 3);
  const w = ba.adviceBetCombos("umaren", r, 5);
  assert.equal(w.combos.length, 5);
  assert.deepEqual(w.structure.partners, [12, 13, 14, 15, 16]);
  assert.equal(ba.adviceBetCombos("st", r, 5).combos.length, 20);
  // finish26 が無ければ今までどおり
  assert.equal(ba.adviceBetCombos("umaren", { axis: 11, finish24: [12, 13, 14] }, 5).combos.length, 3);
});

test("allocateAdviceBudget: 最低額(全部の買い目の1点100円)以上なら必ず全部買える。予算を増やして買えなくならない(2026-12-25)", async () => {
  const ba = await import("../public/bet-advice.js");
  assert.equal(ba.adviceMinBudget([{ points: 3 }, { points: 6 }]), 900);
  // 以前は 1,000円で上が1点200円になり、下の6点が買えなかった
  assert.deepEqual(ba.allocateAdviceBudget(1000, [{ points: 3 }, { points: 6 }]), [100, 100]);
  assert.deepEqual(ba.allocateAdviceBudget(900, [{ points: 3 }, { points: 6 }]), [100, 100]);
  // 点数・予算の組を総当たりして、最低額以上ならいつも全部買え、予算を超えない
  for (const p1 of [1, 3, 5, 6, 10, 20, 30]) for (const p2 of [1, 3, 5, 6, 10, 20, 42]) for (const single of [false, true]) {
    const bets = [{ points: p1, single: single && p1 === 1 }, { points: p2 }];
    const min = ba.adviceMinBudget(bets);
    for (let b = min; b <= min + 3000; b += 100) {
      const u = ba.allocateAdviceBudget(b, bets);
      assert.ok(u.every((x) => x >= 100), `${p1}/${p2} ${b}円`);
      assert.ok(u[0] * p1 + u[1] * p2 <= b, `${p1}/${p2} ${b}円 超過`);
    }
  }
  // 足りなければ上から買えるものだけ
  assert.deepEqual(ba.allocateAdviceBudget(500, [{ points: 3 }, { points: 6 }]), [100, 0]);
});

test("buildAdviceTable: 重賞の表は前半・後半の両方で回収率を保つ組み合わせと配分を選ぶ(◎の単勝は候補にしない)・確かめ(2026-12-29・12-31)", async () => {
  const ba = await import("../public/bet-advice.js");
  // 前半は単勝だけ、後半は複勝だけがよい。1つだけでは小さい方の期間が60%、半々なら両方で110%
  const rows = Array.from({ length: 200 }, (_, i) => {
    const early = i < 100;
    return { local: false, graded: true, sig: "硬", conf: "高", date: `2026-${String(1 + Math.floor(i / 20)).padStart(2, "0")}-${String(1 + (i % 20)).padStart(2, "0")}`,
      returns: { tanPick: { pts: 1, ret: 500 }, stPick: { pts: 12, ret: 0 }, tan: { pts: 1, ret: early ? 160 : 60 }, fuku: { pts: 1, ret: early ? 60 : 160 } } };
  });
  const t = ba.buildAdviceTable([...rows].reverse()); // 並びが逆でも日付で分ける
  const c = t.graded["硬|高"];
  assert.deepEqual(t.jra["硬|高"].bets, [["tanPick", 500, 1], ["stPick", 0, 12]]); // 中央の表は同じレースでも◎を軸にした買い目
  assert.deepEqual(c.bets.map((b) => b[0]), ["fuku", "tan"]);
  assert.deepEqual(c.share, [0.5, 0.5]);
  assert.equal(c.plan.a, 110);
  assert.equal(c.plan.b, 110);
  assert.ok(Math.abs(c.plan.hit - 100) < 1); // 重賞の表の的中率は、除いた大きい払戻の件数が分母から抜ける分だけ少し高く出る(前からの値のまま)
  assert.equal(c.skip, null);
  // betAdviceOf・画面へ渡す表にも配分が入る
  const a = ba.betAdviceOf({ local: false, graded: true, rough: { level: "硬" }, confidence: { level: "高" }, table: ba.adviceTableForClient(t) });
  assert.deepEqual(a.shares, [0.5, 0.5]);
  assert.equal(a.plan.ret, 110);
  // 確かめ: 日付の後半で買ったときの、前の選び方(仮想1位を軸に前半で選ぶ)と今の買い目(500%×0.7)
  assert.equal(t.check.races, 100);
  assert.equal(t.check.new.ret, 350);
  assert.equal(t.check.old.ret, 60); // 前半だけよかった単勝 仮想1位
  assert.deepEqual(t.check.axis, { races: 100, v: 60, pick: 500 }); // 軸だけの比べ
  // 配分が無い表(前の版)は 6:4、1つなら全部
  assert.deepEqual(ba.adviceSharesOf({ bets: [["tan"], ["fuku"]] }, 2), [0.6, 0.4]);
  assert.deepEqual(ba.adviceSharesOf({ bets: [["tan"]] }, 1), [1]);
});

test("allocateAdviceBudget: 配分を渡せばその割合で分ける(2026-12-29)", async () => {
  const { allocateAdviceBudget: a } = await import("../public/bet-advice.js");
  assert.deepEqual(a(1000, [{ points: 1, single: true }, { points: 1, single: true }], [0.8, 0.2]), [800, 200]);
  assert.deepEqual(a(1000, [{ points: 3 }, { points: 1, single: true }], [0.5, 0.5]), [100, 700]); // ワイド3点300円・残りは複勝
  assert.deepEqual(a(1000, [{ points: 1, single: true }, { points: 1, single: true }], [1]), [600, 400]); // 数が合わなければ 6:4
});

test("adviceActualOf・betAdviceOf: 実際の購入の回収率が90%以上は推、80%未満は非推奨、その間・購入なしは無印(2026-12-29)", async () => {
  const ba = await import("../public/bet-advice.js");
  const cell = { n: 500, skip: null, bets: [["fuku", 90, 1]] };
  const actual = { cells: { "jra|荒|": { n: 34, a: 154000, p: 300100, hit: 5 }, "jra||": { n: 374, a: 1122000, p: 890000, hit: 37 }, "nar||": { n: 364, a: 1092000, p: 920000, hit: 233 } } };
  const table = { v: ba.BET_ADVICE_VERSION, races: 1, jra: { "荒|": cell, "|": cell, "硬|": cell }, nar: { "|": cell }, graded: { "荒|": { ...cell, wide: 5 } }, actual };
  assert.deepEqual(ba.adviceActualOf(actual, "jra", "荒", ""), { n: 34, ret: 194.9, hit: 14.7, few: false, status: null }); // 中央は回収率で推にしない(2027-01-01)
  assert.equal(ba.adviceActualOf(actual, "jra", "", "").status, "ng"); // 79.3%
  assert.equal(ba.adviceActualOf(actual, "nar", "", "").status, null); // 84.2%
  assert.equal(ba.adviceActualOf(actual, "jra", "硬", ""), null);
  assert.equal(ba.adviceActualOf(null, "jra", "荒", ""), null);
  // 30レース未満は回収率にかかわらず無印(2026-12-31)
  const one = (n, p) => ba.adviceActualOf({ cells: { "nar|荒|": { n, a: 1000, p, hit: 1 } } }, "nar", "荒", "");
  assert.deepEqual([one(29, 3000).status, one(29, 100).status, one(29, 3000).few], [null, null, true]);
  assert.deepEqual([one(30, 3000).status, one(30, 100).status, one(30, 3000).few], ["push", "ng", false]);
  const of = (local, sig, graded = false, pushed = true) => ba.betAdviceOf({ local, graded, rough: { level: sig }, confidence: { level: "" }, table, pushed });
  assert.equal(of(false, "荒", false, false).push, false);
  assert.equal(of(false, "").push, false); // 非推奨が先
  assert.deepEqual(of(false, "荒").bets.map((b) => b.kind), ["umaren"]);
  // 過去の成績は、今の買い目で数えた値だけ出す
  const planOf = (kind) => ba.betAdviceOf({ local: false, rough: { level: "荒" }, confidence: { level: "" }, table: { ...table, push: { check: { kind, races: 10, hit: 46.7, ret: 91.5, a: 1, b: 2 } } }, pushed: true }).plan;
  assert.equal(planOf("umaren").hit, 46.7);
  assert.equal(planOf(undefined), null);
  assert.equal(of(false, "荒").push, true);
  assert.equal(of(false, "荒").pass, false);
  assert.equal(of(false, "").pass, true);
  assert.equal(of(true, "").push, false);
  assert.equal(of(true, "").pass, false);
  assert.equal(of(false, "硬").actual, null);
  assert.equal(of(false, "荒", true).push, true); // 中央の重賞も中央の組で数える
  // 画面へ渡す表にも actual が入り、画面で出し直しても同じ
  const c = ba.adviceTableForClient(table);
  assert.equal(ba.betAdviceOf({ local: false, rough: { level: "荒" }, confidence: { level: "" }, table: c, pushed: true }).push, true);
});

test("adviceBetCombos: 3連単 ◎1着→仮想上位4頭・馬単 ◎→〇▲☆ は◎を軸にし、相手から◎を除く(2026-12-31)", async () => {
  const ba = await import("../public/bet-advice.js");
  const fh = [3, 1, 2, 4, 5, 6].map((rank) => ({ rank })); // ◎は1頭目(仮想3位)
  const r = ba.adviceRaceOf([0, 1, 2, 3], fh, [11, 12, 13, 14, 15, 16], { roles: [0, 1, 4, 3] });
  assert.deepEqual(r.roles, [11, 12, 15, 14]);
  const st = ba.adviceBetCombos("stPick", r);
  assert.deepEqual(st.structure, { axis: [11], partners: [12, 13, 14, 15], multi: false, axis_positions: { 1: 11 } }); // ◎が仮想4位以内でも相手は4頭
  assert.equal(new Set(st.combos.map((c) => c.join("-"))).size, 12);
  assert.ok(st.combos.every((c) => c[0] === 11 && c[1] !== c[2] && !c.slice(1).includes(11)));
  assert.deepEqual(ba.adviceBetCombos("umatanPick", r).combos, [[11, 12], [11, 15], [11, 14]]);
  assert.deepEqual(ba.adviceBetCombos("umatanPick", { ...r, roles: [11, 12, null, 14] }).combos, [[11, 12], [11, 14]]); // 該当なしの印は詰める
  assert.equal(ba.adviceBetCombos("umatanPick", { ...r, roles: [11, null, null, null] }), null);
  // ◎が仮想1位なら相手は仮想2〜5位。◎の番号・印が無ければ作らない
  assert.deepEqual(ba.adviceBetCombos("stPick", { axis: 5, finish26: [1, 2, 3, 4, 6], picks: [5] }).structure.partners, [1, 2, 3, 4]);
  assert.equal(ba.adviceBetCombos("stPick", { axis: 5, finish26: [1, 2, 3], picks: [] }), null);
  assert.equal(ba.adviceBetCombos("umatanPick", { axis: 5, picks: [5] }), null);
  // 払戻は着順どおりの組だけ
  const pay = { tan: [{ combo: [11], rate: 500 }], sanrentan: [{ combo: [11, 13, 12], rate: 24000 }], umatan: [{ combo: [11, 13], rate: 3000 }] };
  assert.deepEqual(ba.adviceReturnsOf(r, pay).stPick, { pts: 12, ret: 24000 });
  assert.deepEqual(ba.adviceReturnsOf(r, pay).umatanPick, { pts: 3, ret: 0 });
});

test("おすすめの買い目 4,000円: 中央は単勝2,800円+3連単12点×100円、地方は単勝2,800円+馬単3点×400円(2026-12-31)", async () => {
  const { allocateAdviceBudget: a, adviceMinBudget, ADVICE_MAIN } = await import("../public/bet-advice.js");
  const of = (area, yen, n = ADVICE_MAIN[area].points[1]) => a(yen, [{ points: 1, single: true }, { points: n }], ADVICE_MAIN[area].share);
  assert.deepEqual(of("jra", 4000), [2800, 100]);
  assert.deepEqual(of("nar", 4000), [2800, 400]);
  assert.deepEqual(of("jra", 1300), [100, 100]); // 最低額
  assert.equal(adviceMinBudget([{ points: 1 }, { points: 12 }]), 1300);
  assert.deepEqual(of("jra", 4000, 6), [2800, 200]); // 取消などで相手が3頭になったとき
});

test("重賞の表の候補に、◎を軸にした買い目は入れない(2026-12-31)", async () => {
  const ba = await import("../public/bet-advice.js");
  const ret = { tanPick: { pts: 1, ret: 900 }, stPick: { pts: 12, ret: 9000 }, umatanPick: { pts: 3, ret: 9000 }, fuku: { pts: 1, ret: 90 } };
  const t = ba.buildAdviceTable(Array.from({ length: 200 }, () => ({ local: false, graded: true, sig: "", conf: "", returns: ret, returns_wide: ret })));
  assert.deepEqual(t.graded["|"].bets.map((b) => b[0]), ["fuku"]);
});

test("buildAdviceTable: 画面に出さない裏の4頭を使う買い目は、よく当たっても選ばず表にも出さない(2027-01-01)", async () => {
  const ba = await import("../public/bet-advice.js");
  const rows = Array.from({ length: 200 }, (_, i) => {
    const returns = { fuku: { pts: 1, ret: 80 }, umarenPicks: { pts: 6, ret: 3000 }, st3: { pts: 6, ret: 9000 }, stPicks: { pts: 12, ret: 9000 } };
    return { local: false, graded: true, sig: "", conf: "高", date: `2026-${String(1 + (i % 12)).padStart(2, "0")}-01`, returns, returns_wide: returns };
  });
  const c = ba.buildAdviceTable(rows).graded["|高"];
  assert.deepEqual(c.bets.map((b) => b[0]), ["fuku"]);
  assert.deepEqual(Object.keys(c.all), ["fuku"]);
});
