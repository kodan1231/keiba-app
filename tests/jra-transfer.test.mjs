import { test } from "node:test";
import assert from "node:assert/strict";
import { condKeyOf, resolveCondLevels, normalizeCondManual, COND_DEFAULTS, COND_GROUPS, cleanCondLevels, stickyCondLevels, keepCondIfBroken } from "../functions/api/_lib/class-levels.js";
import { computeGradeLevels, narGradesContext, normalizeGradeManual } from "../functions/api/_lib/nar-grades.js";
import { raceClassOf } from "../functions/api/_lib/race-classification.js";
import { createFactorContext, computeRaceFactors, FACTOR_KEYS } from "../functions/api/_lib/race-factors.js";
import { popularityHistoryOf, CLS_UNKNOWN } from "../functions/api/_lib/popularity.js";
import { indexedHorse } from "../public/recommend-marks.js";
import { computeTransfer, transferOf, transferPointsOf, transferUsedOf, transferTargetOf, normalizeTransferManual, cleanTransfer, top3Probs, TRANSFER_GROUPS } from "../functions/api/_lib/jra-transfer.js";

// 条件戦の格付け(対照表)と前走中央の加点(2026-12-30。docs/design/race-class.md)
let seed = 11;
// mulberry32(線形合同法では続けて引いた値どうしに偏りが出て、仕込んだ強さが戻らない)
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296; };
const nrm = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
const race = (track, class_flags, race_name = "", course_type = "ダート") => ({ track, class_flags, race_name, course_type, race_date: "2026-12-01", distance: 1400 });

test("条件戦の区分: 南関東は数字まで、その他は A・B・C、級なし・ばんえい・障害・重賞は null", () => {
  for (const [r, k] of [
    [race("大井", "一般 C1三"), "S:C1"], [race("川崎", "一般 A2B1"), "S:A2"], [race("船橋", "一般 B"), "S:B2"], [race("高知", "一般 C3"), "O:C"], [race("門別", null, "来年も門別でJBC2歳優駿(C1)"), "O:C"],
    [race("東京", "3歳以上 1勝クラス"), "jra:1win"], [race("東京", "2歳 新馬"), "jra:maiden"], [race("東京", "3歳以上 オープン"), null], [race("中山", "障害3歳以上 未勝利", "", "障害"), null],
    [race("帯広", "一般 C1"), null], [race("大井", "3歳"), null], [race("大井", "3歳以上 オープン Jpn1"), null], [race("メイダン（UAE）", "G1"), null],
  ]) assert.equal(condKeyOf(r), k, `${r.track} ${r.class_flags}`);
});

test("使う段は手動 → 自動(30頭以上)→ 既定。中央の OP を直すと一緒に動き、ほかの系統を保存しても消えない", () => {
  const auto = { v: 2, cond: { levels: { "S:C1": { level: 0.8, n: 30 }, "S:C2": { level: 0.3, n: 29 } } } };
  const c = narGradesContext(null, auto, {}, { jra: {}, ovs: {}, cond: { "O:C": -1 } }).cond;
  assert.deepEqual([c["S:C1"], c["S:C2"], c["O:C"], c["jra:1win"]], [0.8, COND_DEFAULTS["S:C2"], -1, COND_DEFAULTS["jra:1win"]]);
  assert.equal(narGradesContext(null, null, {}, { jra: { OP: 4.5 }, ovs: {} }).cond["jra:1win"], Math.round((COND_DEFAULTS["jra:1win"] + 0.5) * 10) / 10);
  assert.deepEqual(resolveCondLevels(null, null), COND_DEFAULTS);
  assert.ok(normalizeCondManual({ "S:Z": 1 }).error);
  assert.deepEqual(normalizeCondManual({ "S:C3": "-12.5" }).manual, { "S:C3": -12.5 }); // 上下限は無い(2026-12-31)
  assert.ok(normalizeCondManual({ "S:C1": "x" }).error);
  assert.deepEqual(normalizeGradeManual({ jra: {}, ovs: {}, cond: { "S:C1": "0.75", "S:C2": "" } }).gm.cond, { "S:C1": 0.8 });
});

test("自動の段: 勝って上がる・負けて下がるの偏りがあっても、中央と地方の対照がほぼ出る", () => {
  const L = { "jra:maiden": 0, "jra:1win": 1, "jra:2win": 2, "jra:3win": 3, OP: 4, L: 5, G3: 6, G2: 7, G1: 8, "O:C": -0.5, "O:B": 1, "O:A": 2 };
  const flags = { "jra:maiden": "未勝利", "jra:1win": "1勝クラス", "jra:2win": "2勝クラス", "jra:3win": "3勝クラス", OP: "オープン", L: "オープン リステッド", G3: "オープン G3", G2: "オープン G2", G1: "オープン G1", "O:C": "一般 C", "O:B": "一般 B", "O:A": "一般 A" };
  const up = { "jra:maiden": "jra:1win", "jra:1win": "jra:2win", "jra:2win": "jra:3win", "jra:3win": "OP" };
  const ops = ["OP", "L", "G3", "G2", "G1"];
  const races = new Map(), results = [], sizes = new Map();
  let id = 0;
  for (let h = 0; h < 6000; h++) {
    const strong = h >= 5000; // 物差しの両端(中央の OP・G1)を走る馬
    const a = strong ? 6 + nrm() * 1.5 : 0.3 + nrm() * 2;
    let k = strong ? "OP" : "jra:maiden", bad = 0;
    for (let i = 0; i < 14; i++) {
      const s = Math.max(0, Math.min(1, Math.round((0.5 + 0.09 * (a - L[k]) + nrm() * 0.27) * 11) / 11));
      const r = { ...race(k.startsWith("O:") ? "高知" : "東京", flags[k]), id: ++id, race_date: `20${20 + (i >> 2)}-0${1 + (i % 4) * 2}-10` };
      races.set(id, r);
      sizes.set(id, 12);
      results.push({ race_id: id, horse_key: `h${h}`, status: "finished", finish_position: 12 - Math.round(s * 11) });
      if (s < 0.3) bad++;
      if (up[k] && s >= 1) k = up[k];
      else if (ops.includes(k)) k = ops[Math.max(0, Math.min(4, Math.round(a - 4 + nrm())))];
      else if (k.startsWith("O:")) { if (s >= 1 && rnd() < 0.6) k = { "O:C": "O:B", "O:B": "O:A", "O:A": "O:A" }[k]; else if (bad > 4 && rnd() < 0.4) { k = { "O:A": "O:B", "O:B": "O:C", "O:C": "O:C" }[k]; bad = 0; } }
      else if (bad >= 3 && rnd() < 0.35) { k = k === "jra:maiden" ? "O:C" : k === "jra:1win" ? (rnd() < 0.6 ? "O:C" : "O:B") : "O:A"; bad = 0; }
    }
  }
  const out = computeGradeLevels(races, results, [], { raceClassOf, fieldSizeOf: (x) => sizes.get(x) });
  const lv = out.cond.levels;
  if (process.env.SHOW) console.log(JSON.stringify(out.cond));
  for (const k of ["jra:maiden", "jra:1win", "jra:2win", "jra:3win", "O:A", "O:B", "O:C"]) assert.ok(Math.abs(lv[k].level - L[k]) <= 0.8, `${k} ${lv[k].level}(本当は ${L[k]})`);
  for (const { grades } of COND_GROUPS) { // 上の級が下を下回らない
    const v = grades.map(([k]) => lv[k].level).filter(Number.isFinite);
    v.forEach((x, i) => assert.ok(i === 0 || v[i - 1] >= x));
  }
  assert.equal(lv["S:C1"].level, null);
  assert.deepEqual(cleanCondLevels(out.cond), out.cond);
  const near = structuredClone(out.cond);
  near.levels["O:C"].level += 0.1;
  assert.equal(stickyCondLevels(out.cond, near, 0.2).levels["O:C"].level, near.levels["O:C"].level);
});

// 段は手動で固定する(既定の値を変えても計算の規則だけを確かめられるように)
const FIXED = { "jra:3win": 3, "jra:2win": 2, "jra:1win": 1, "jra:maiden": 0, "S:A1": 3, "S:A2": 2.5, "S:B1": 2, "S:B2": 1.5, "S:B3": 1, "S:C1": 0.5, "S:C2": 0, "S:C3": -0.5, "O:A": 2, "O:B": 1, "O:C": -0.5 };
const nar = narGradesContext(null, null, {}, { jra: {}, ovs: {}, cond: FIXED });
test("加点の対象と使う点(手動 → 自動 × 倍率 → 段の差から)", () => {
  assert.equal(transferTargetOf(race("大井", "一般 C1"), nar), "S:C1");
  assert.equal(transferTargetOf(race("大井", "3歳"), nar), "none");
  assert.equal(transferTargetOf(race("大井", "3歳以上 オープン", "帝王賞"), nar), null);
  assert.equal(transferTargetOf(race("東京", "1勝クラス"), nar), null);
  assert.equal(transferTargetOf(race("帯広", "一般 C1"), nar), null);
  // 自動が無いとき: 1段につき2点・上限6点。級なしは0
  assert.equal(transferUsedOf("O:C|1win", null, null, nar.cond, nar.jra).axis, 3);
  assert.equal(transferUsedOf("S:C1|2win", null, null, nar.cond, nar.jra).axis, 3);
  assert.equal(transferUsedOf("O:C|open", null, null, nar.cond, nar.jra).axis, 6);
  assert.equal(transferUsedOf("S:A1|maiden", null, null, nar.cond, nar.jra).axis, 0);
  assert.equal(transferUsedOf("none|3win", null, null, nar.cond, nar.jra).axis, 0);
  const auto = { ok: true, groups: { "O:C|1win": { axis: 4, partner: 3 } } };
  assert.deepEqual(transferUsedOf("O:C|1win", auto, { rate: 0.5, points: {} }, nar.cond), { axis: 2, partner: 1.5, src: "auto" });
  assert.deepEqual(transferUsedOf("O:C|1win", auto, { rate: 0.5, points: { "O:C|1win": 7 } }, nar.cond), { axis: 7, partner: 7, src: "manual" });
  assert.ok(normalizeTransferManual({ rate: 3 }).error);
  assert.ok(normalizeTransferManual({ points: { x: 1 } }).error);
  assert.ok(normalizeTransferManual({ points: { "O:C|1win": -1 } }).error);
  assert.deepEqual(normalizeTransferManual({ rate: "", points: { "O:C|1win": "2.55", "O:B|1win": "" } }).manual, { rate: 1, points: { "O:C|1win": 2.6 } });
  const t = transferOf(race("高知", "一般 C"), auto, null, nar);
  const pts = transferPointsOf(t, { track: "東京", course_type: "芝" }, { cls: "1win" });
  assert.deepEqual([pts.axis, pts.partner, pts.note], [4, 3, "前走中央 1勝 軸+4・相手+3"]);
  assert.equal(transferPointsOf(t, { track: "大井", course_type: "ダート" }, { cls: null }), null);
  assert.equal(transferPointsOf(t, { track: "東京", course_type: "障害" }, { cls: "maiden" }), null);
});

test("自動の点: 仕込んだ強さ(指数で何点分)がほぼ戻り、前走が中央の馬が足りなければ段の差からにする", () => {
  const gumbel = () => -Math.log(-Math.log(rnd()));
  const make = (n, bonus) => Array.from({ length: n }, (_, i) => {
    const horses = Array.from({ length: 10 }, () => ({ ax: 50 + nrm() * 6, pa: 50 + nrm() * 6, prev: rnd() < 0.12 ? (rnd() < 0.5 ? "1win" : "maiden") : null }));
    horses.forEach((h) => { h.pa = h.ax; });
    const st = horses.map((h, j) => [(h.ax + (h.prev ? bonus[h.prev] : 0)) * 0.12 + gumbel(), j]).sort((a, b) => b[0] - a[0]);
    st.forEach(([, j], rank) => { horses[j].fin = rank + 1; });
    return { date: `2026-01-${String(1 + (i % 28)).padStart(2, "0")}`, target: "O:C", horses };
  });
  const rows = make(3000, { "1win": 6, maiden: -4 });
  const t0 = Date.now();
  const out = computeTransfer(rows, { cond: nar.cond, jra: nar.jra });
  assert.ok(Date.now() - t0 < 20000);
  if (process.env.SHOW) console.log(Date.now() - t0, JSON.stringify(out.per_step), JSON.stringify([out.groups["O:C|1win"], out.groups["O:C|maiden"]]));
  assert.ok(out.ok);
  const g = out.groups["O:C|1win"];
  assert.ok(Math.abs(g.axis - 6) < 1.5 && Math.abs(g.partner - 6) < 1.5, JSON.stringify(g));
  assert.ok(g.act > g.exp);
  assert.equal(out.groups["O:C|maiden"].axis, 0); // 減点はしない
  assert.ok(out.groups["O:C|maiden"].raw_axis < -2);
  assert.equal(out.groups["none|1win"].axis, 0); // 馬がいない級なしは0
  assert.ok(Math.abs(out.groups["O:C|2win"].axis - Math.min(10, Math.max(0, out.per_step.axis * 2.5))) < 0.3); // 馬がいない組は 1段あたり × 段の差
  assert.deepEqual(cleanTransfer(JSON.parse(JSON.stringify(out))), out);
  // 揺れ止め
  const prev = structuredClone(out);
  prev.groups["O:C|1win"].axis = g.axis + 0.4;
  assert.equal(computeTransfer(rows, { cond: nar.cond, jra: nar.jra, prevAuto: prev }).groups["O:C|1win"].axis, prev.groups["O:C|1win"].axis);
  const few = computeTransfer(make(20, { "1win": 6, maiden: 0 }), { cond: nar.cond, jra: nar.jra });
  assert.equal(few.ok, false);
  assert.equal(few.groups["O:C|1win"].axis, null);
  assert.equal(TRANSFER_GROUPS.length, 60);
});

test("3着以内の見込みの合計は3", () => {
  assert.ok(Math.abs(top3Probs([0, 1, 2, 0.5, -1]).reduce((a, b) => a + b, 0) - 3) < 1e-9);
});

test("採点: 前走が中央の馬だけに足し、予想人気の材料は中央1勝 → 高知C級が降級になる", () => {
  const flat = Array.from({ length: 10 }, (_, i) => [i + 1, 0, i < 3 ? i + 1 : 0, 0, 0, 0, 0, i + 1]).flat();
  const run = (id, track, race_class, extra = {}) => ({ id, race_date: "2026-11-01", track, course_type: "ダート", distance: 1400, flat, dict: ["騎手"], size: 10, win_time: 90, track_condition: "良", race_class, filly: 0, og: null, race_name: null, class_flags: null, ...extra });
  const lineups = [run(1, "東京", "1win"), run(2, "高知", null, { race_name: "一般", class_flags: "一般 B" }), run(3, "門別", "open", { race_name: "来年も門別でJBC2歳優駿(C1)", og: 4 })];
  const ctx = createFactorContext(lineups, [], new Map(), nar);
  const past = (id, track) => [{ horse_key: "x", race_id: id, race_date: "2026-11-01", race_number: 1, status: "finished", finish_position: 10, win_popularity: 10, time_text: "1:32.0", track, course_type: "ダート", distance: 1400, jockey: "騎手" }];
  const runs = new Map([["a", past(1, "東京")], ["b", past(2, "高知")], ["c", past(3, "門別")]]);
  const r = { ...race("高知", "一般 C"), id: 99 };
  const runners = ["a", "b", "c", "d"].map((key, i) => ({ key, horse_number: i + 1, jockey: "騎手" }));
  const rf = computeRaceFactors(ctx, r, runners, runs, { transfer: transferOf(r, null, null, nar) });
  assert.deepEqual([...rf.transfers.keys()], ["a"]);
  assert.deepEqual(rf.totalAdjust.get("a"), { value: 3, partner_value: 3, note: "前走中央 1勝+3" });
  assert.equal(rf.totalAdjust.get("b").value, 0);
  assert.equal(computeRaceFactors(ctx, r, runners, runs, {}).totalAdjust.size, 0);
  const h = (k) => popularityHistoryOf(runs.get(k), r, "騎手", ctx);
  assert.deepEqual([h("a").cls, h("a").prev[0][4]], [-0.5, 1]);
  assert.equal(h("b").prev[0][4], 1);
  assert.equal(h("c").prev[0][4], -0.5); // 誤って Jpn1 で保存された走も C級として読む
  assert.equal(popularityHistoryOf([], race("高知", "3歳"), null, ctx).cls, CLS_UNKNOWN);
  const f = Object.fromEntries(FACTOR_KEYS.map((k) => [k, { score: 50 }]));
  const x = indexedHorse(f, { value: 4, partner_value: 3 }, { w_pace: 1 }, { w_time: 1 });
  assert.deepEqual([x.axis, x.partner], [54, 53]);
});

test("管理API・夜間の保存: 手動の点と条件戦の手動の段が残り、夜間の保存で上書きされない", async () => {
  const { createSqliteD1 } = await import("./helpers/sqlite-d1.mjs");
  const adm = await import("../functions/api/admin/jra-transfer.js");
  const gl = await import("../functions/api/admin/grade-levels.js");
  const cron = await import("../functions/api/cron/jra-transfer.js");
  const glCron = await import("../functions/api/cron/nar-grade-levels.js");
  const DB = createSqliteD1();
  const ctx = (body, data = { isAdmin: true, userId: 1 }) => ({ env: { DB }, data, request: new Request("https://x/", { method: "POST", body: JSON.stringify(body) }) });
  assert.equal((await adm.onRequestGet(ctx({}, { userId: 2 }))).status, 403);
  let d = await (await adm.onRequestGet(ctx({}))).json();
  assert.equal(d.auto, null);
  assert.deepEqual(d.used["O:C|1win"], { axis: 6, partner: 6, src: "default" }); // 既定の段で8段差 → 上限の6点
  d = await (await adm.onRequestPost(ctx({ rate: 0.5, points: { "O:C|2win": 8 } }))).json();
  assert.deepEqual([d.used["O:C|2win"].axis, d.used["O:C|1win"].axis], [8, 3]);
  assert.equal((await adm.onRequestPost(ctx({ rate: 9 }))).status, 400);
  const auto = computeTransfer([], { cond: nar.cond, jra: nar.jra });
  auto.ok = true;
  auto.groups["O:C|1win"].axis = 4;
  auto.groups["O:C|1win"].partner = 2;
  assert.equal((await cron.onRequestPost(ctx({ transfer: auto }))).status, 403);
  assert.equal((await cron.onRequestPost(ctx({ transfer: { v: 0 } }, { isCron: true }))).status, 400);
  assert.equal((await cron.onRequestPost(ctx({ transfer: auto }, { isCron: true }))).status, 200);
  d = await (await adm.onRequestGet(ctx({}))).json();
  assert.deepEqual(d.used["O:C|1win"], { axis: 2, partner: 1, src: "auto" });
  assert.equal(d.used["O:C|2win"].axis, 8);
  // 条件戦の段
  let g = await (await gl.onRequestPost(ctx({ cond: { "O:C": -1 } }))).json();
  assert.equal(g.cond.levels["O:C"], -1);
  g = await (await gl.onRequestPost(ctx({ jra: { G3: 6.2 } }))).json();
  assert.deepEqual([g.cond.levels["O:C"], g.jra.levels.G3], [-1, 6.2]);
  const levels = computeGradeLevels(new Map(), [], [], { raceClassOf });
  levels.cond.levels["S:C1"] = { level: 0.9, n: 50 };
  assert.equal((await glCron.onRequestPost(ctx({ levels }, { isCron: true }))).status, 200);
  g = await (await gl.onRequestGet(ctx({}))).json();
  assert.deepEqual([g.cond.levels["S:C1"], g.cond.levels["O:C"], g.cond.auto["S:C1"].n], [0.9, -1, 50]);
});

test("条件戦の段: 下に離れた格も丸めず、計算がおかしい晩は前の段を使う(2026-12-31)", () => {
  const good = { beta: 0.03, runs: 9, levels: { "S:C3": { level: -8.9, n: 600 } } };
  assert.equal(cleanCondLevels(good).levels["S:C3"].level, -8.9);
  const broken = { beta: null, runs: 9, levels: { "S:C3": { level: null, n: 600 } } };
  assert.deepEqual(keepCondIfBroken(broken, good), { cond: good, kept: true });
  assert.equal(keepCondIfBroken(good, good).kept, false);
  assert.deepEqual(keepCondIfBroken(broken, null), { cond: broken, kept: false });
});
