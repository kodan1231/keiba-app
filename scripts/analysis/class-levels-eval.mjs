// 対照表(格の段)と前走中央の加点の試算(2026-12-31 ユーザー要望「試算した結果・精度の差・全ての格」)。
// 夜間の計算の写し(.nightly-snapshot/data.json.gz。公開されているレースと全着順だけ)を読むだけで、D1・秘密情報・アプリの API は使わない。何も保存しない。
// 段・点・式は「学ぶ期間」だけで作り、その後の「試す期間」で比べる(2回)。比率は標準のまま・調教師と父は無し(写しに無いため)。
// GitHub Actions で動かすときは、写しのキャッシュ(nightly-snapshot-v1-)を持ち帰って読む(2026-12-31 の試算の実行設定は消した)。
// 使い方: node scripts/analysis/class-levels-eval.mjs <写し> [出力の一時フォルダ]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readSnapshotFile, SNAP_RACE_COLS, SNAP_RESULT_COLS } from "../lib/d1-snapshot.mjs";
import * as ng from "../../functions/api/_lib/nar-grades.js";
import { condKeyOf, COND_DEFAULTS } from "../../functions/api/_lib/class-levels.js";
import { raceClassOf } from "../../functions/api/_lib/race-classification.js";
import { openGradeStepOf, isOverseasTrack, JRA_TRACKS } from "../../public/race-class.js";
import { timeTextToSeconds } from "../../functions/api/_lib/graded-race-search.js";
import * as jt from "../../functions/api/_lib/jra-transfer.js";
import { pickRecommended } from "../../public/recommend-marks.js";

// アプリのファイルの1か所だけを変えた写しを作って読み込む(試算だけに使い、終わったら消す)
async function variantOf(file, pairs, tag) {
  const src = new URL(`../../functions/api/_lib/${file}`, import.meta.url);
  let s = fs.readFileSync(src, "utf8");
  for (const [a, b] of pairs) { if (s.split(a).length !== 2) throw new Error(`${file}: 変える所が1つでない ${a}`); s = s.replace(a, b); }
  const out = new URL(`../../functions/api/_lib/.eval-${tag}-${process.pid}.js`, import.meta.url);
  fs.writeFileSync(out, s);
  try { return await import(out.href); } finally { fs.unlinkSync(out); }
}
const ngFree = await variantOf("nar-grades.js", [["round1(Math.min(12, Math.max(2, 4 + uOf(k) / beta)))", "round1(4 + uOf(k) / beta)"]], "free");
const [, , FILE, TMP = path.join(os.tmpdir(), "class-eval"), CHILD] = process.argv;
fs.mkdirSync(TMP, { recursive: true });
const { snap, reason } = readSnapshotFile(FILE, Date.parse(process.env.NOW || new Date().toISOString()) - 3 * 86400000);
if (!snap) throw new Error(`写しを使えない: ${reason}`);
const obj = (cols, a) => Object.fromEntries(cols.map((c, i) => [c, a[i]]));
const races = new Map(snap.races.map((a) => obj(SNAP_RACE_COLS, a)).sort((a, b) => a.id - b.id).map((r) => [Number(r.id), r]));
const results = snap.results.map((a) => obj(SNAP_RESULT_COLS, a));
const NAR_ROWS = ng.narGradeRowsOf(null);

// ---- レースの格(全部の格を1つのキーに) ----
const STEP = { 0: "OP", 1: "L", 2: "G3", 3: "G2", 4: "G1", 6: "G1+" };
const keyMemo = new Map();
const keyOf = (r) => {
  const id = Number(r.id);
  if (keyMemo.has(id)) return keyMemo.get(id);
  let k = null;
  const t = String(r.track || "").trim();
  if (!String(r.course_type || "").includes("障")) {
    if (JRA_TRACKS.includes(t)) k = raceClassOf(r) === "open" ? `jra:${STEP[openGradeStepOf(r)] || "OP"}` : condKeyOf(r);
    else if (isOverseasTrack(t)) k = `ovs:${STEP[openGradeStepOf(r)] || "OP"}`;
    else { const g = ng.narGradeKeyOf(r, NAR_ROWS); k = g ? `nar:${g}` : condKeyOf(r); }
  }
  keyMemo.set(id, k);
  return k;
};
const NAMES = { "jra:maiden": "中央 新馬・未勝利", "jra:1win": "中央 1勝", "jra:2win": "中央 2勝", "jra:3win": "中央 3勝" };
const nameOf = (k) => NAMES[k] || k.replace("jra:", "中央 ").replace("nar:", "地方重賞 ").replace("ovs:", "海外 ").replace("S:", "南関東 ").replace("O:", "他地区 ");
const ORDER = ["jra:G1", "jra:G2", "jra:G3", "jra:L", "jra:OP", "jra:3win", "jra:2win", "jra:1win", "jra:maiden", ...ng.NAR_GRADES.map(([g]) => `nar:${g}`), "S:A1", "S:A2", "S:B1", "S:B2", "S:B3", "S:C1", "S:C2", "S:C3", "O:A", "O:B", "O:C"];

// ---- 馬ごとの走 ----
const runnersOf = new Map();
for (const x of results) {
  if (x.status !== "finished" && x.status !== "stopped") continue;
  if (!runnersOf.has(x.race_id)) runnersOf.set(x.race_id, []);
  runnersOf.get(x.race_id).push(x);
}
const winSec = new Map();
for (const [id, l] of runnersOf) { const w = l.find((x) => Number(x.finish_position) === 1); const t = w && timeTextToSeconds(w.time_text); if (t > 0) winSec.set(id, t); }
const hist = new Map();
for (const [id, l] of runnersOf) {
  const r = races.get(Number(id));
  if (!r?.race_date) continue;
  for (const x of l) {
    if (!x.horse_key) continue;
    if (!hist.has(x.horse_key)) hist.set(x.horse_key, []);
    const n = l.length, f = x.status === "finished" ? Number(x.finish_position) || 0 : 0;
    const t = timeTextToSeconds(x.time_text), w = winSec.get(id);
    const lose = f && t > 0 && w > 0 && t >= w && Number(r.distance) > 0 ? ((t - w) / Number(r.distance)) * 1000 : null; // 勝ち馬との差(1000mあたり秒)
    hist.get(x.horse_key).push({ id: Number(id), d: String(r.race_date), k: keyOf(r), n, f, rank: f && n > 1 && f <= n ? 1 - (f - 1) / (n - 1) : null, lose, pop: Number(x.win_popularity) || 0, h: x.horse_key });
  }
}
const prevRun = new Map(); // `${race}|${馬}` → 前走
for (const [h, l] of hist) { l.sort((a, b) => a.d.localeCompare(b.d) || a.id - b.id); for (let i = 1; i < l.length; i++) prevRun.set(`${l[i].id}|${h}`, l[i - 1]); }

// ---- 全部の格を同時に解く(class-levels.js の computeCondLevels と同じ変量効果のモデル。重賞も返し、点の種類を選べる) ----
function solve(A, c) {
  const n = c.length, M = A.map((r, i) => [...r, c[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    if (Math.abs(M[p][i]) < 1e-12) return null;
    [M[i], M[p]] = [M[p], M[i]];
    for (let j = i + 1; j < n; j++) { const f = M[j][i] / M[i][i]; if (f) for (let k = i; k <= n; k++) M[j][k] -= f * M[i][k]; }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let k = i + 1; k < n; k++) s -= M[i][k] * x[k]; x[i] = s / M[i][i]; }
  return x;
}
function jointLevels(until, scoreOf) {
  let lists = [...hist.values()].map((l) => l.filter((x) => x.k && x.d < until && scoreOf(x) != null).map((x) => [x.k, scoreOf(x)])).filter((l) => l.length);
  const count = () => { const n = new Map(); for (const l of lists) { const s = new Set(l.map((x) => x[0])); if (s.size > 1) for (const k of s) n.set(k, (n.get(k) || 0) + 1); } return n; };
  const nAll = count();
  let keys = null;
  for (let i = 0; i < 20; i++) { const c = new Set([...count()].filter(([, v]) => v >= 30).map(([k]) => k)); if (keys && keys.size === c.size) break; keys = c; lists = lists.map((l) => l.filter(([k]) => keys.has(k))).filter((l) => l.length); }
  if (!keys.has("jra:OP") || !keys.has("jra:G1")) return { level: {}, n: nAll };
  const pos = new Map([...keys].filter((k) => k !== "jra:OP").map((k, i) => [k, i]));
  const st = new Map([...new Set(lists.map((l) => l[0][0]))].map((k, i) => [k, pos.size + i]));
  const M = pos.size + st.size, N = lists.reduce((a, l) => a + l.length, 0);
  let ratio = 2, u = null;
  for (let it = 0; it < 12; it++) {
    const A = Array.from({ length: M }, () => new Array(M).fill(0)), c = new Array(M).fill(0);
    for (const l of lists) {
      const m = st.get(l[0][0]), w = 1 / (l.length + ratio), cnt = new Map([[m, l.length]]);
      let sum = 0;
      for (const [k, s] of l) { sum += s; A[m][m]++; c[m] += s; const i = pos.get(k); if (i == null) continue; cnt.set(i, (cnt.get(i) || 0) - 1); A[i][i]++; c[i] -= s; A[i][m]--; A[m][i]--; }
      for (const [i, a] of cnt) { c[i] -= w * a * sum; for (const [j, b] of cnt) A[i][j] -= w * a * b; }
    }
    for (let i = 0; i < M; i++) A[i][i] += 1e-6;
    u = solve(A, c);
    let within = 0, between = 0, inv = 0;
    for (const l of lists) { const r = l.map(([k, s]) => s - u[st.get(l[0][0])] + (pos.has(k) ? u[pos.get(k)] : 0)), mean = r.reduce((a, b) => a + b, 0) / r.length; for (const v of r) within += (v - mean) ** 2; between += mean * mean; inv += 1 / r.length; }
    const s2 = within / Math.max(1, N - lists.length), t2 = Math.max(s2 / 100, (between - s2 * inv) / lists.length);
    const next = Math.min(100, Math.max(0.01, s2 / t2));
    const same = Math.abs(next - ratio) < 0.01; ratio = next; if (same) break;
  }
  const beta = u[pos.get("jra:G1")] / 4;
  return { beta, runs: N, n: nAll, level: beta > 0 ? Object.fromEntries([...keys].map((k) => [k, Math.round((4 + (pos.has(k) ? u[pos.get(k)] : 0) / beta) * 100) / 100])) : {} };
}
const RANK = (x) => x.rank;

// ---- 段の組 ----
const until = (d) => ({ races: new Map([...races].filter(([, r]) => String(r.race_date) < d)), results: results.filter((x) => String(races.get(Number(x.race_id))?.race_date) < d) });
function levelSets(cut) {
  const tr = until(cut);
  const cur = ng.computeGradeLevels(tr.races, tr.results, NAR_ROWS, { raceClassOf });
  const jr = jointLevels(cut, RANK);
  const base = ng.narGradesContext(null, cur, {}, null); // アプリの計算そのもの(条件戦は新しい計算・重賞は今のまま)
  const free = ngFree.computeGradeLevels(tr.races, tr.results, NAR_ROWS, { raceClassOf });
  const over = (j) => {
    const f = (sys, o) => Object.fromEntries(Object.entries(o).map(([g, v]) => [g, j.level[`${sys}:${g}`] ?? v]));
    return { ...base, jra: f("jra", base.jra), levels: f("nar", base.levels), ovs: f("ovs", base.ovs), cond: Object.fromEntries(Object.entries(base.cond).map(([k, v]) => [k, j.level[k] ?? v])) };
  };
  return { cur, free, jr, nar: { before: { ...base, cond: null }, joint: over(jr), auto: base, free: { ...ng.narGradesContext(null, free, {}, null), cond: base.cond } } };
}
const LV = (nar, k) => { if (!k) return null; const [s, g] = k.split(":"); if (s === "jra" && nar.jra[g] != null) return nar.jra[g]; if (s === "nar") return nar.levels[g] ?? null; if (s === "ovs") return nar.ovs[g] ?? null; return (nar.cond || {})[k] ?? null; };

const dates = [...races.values()].filter((r) => runnersOf.has(r.id)).map((r) => String(r.race_date)).sort();
const q = (p) => dates[Math.floor((dates.length - 1) * p)];
const FOLDS = [[q(0.5), q(0.75)], [q(0.75), "9999"]];
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);

// ================= 子: 1つの段の組 × 1つの期間で採点し、式を作って試す =================
if (CHILD) {
  const [variant, fi] = CHILD.split(",");
  const [cut, end] = FOLDS[Number(fi)];
  const nar = levelSets(cut).nar[variant];
  const { createSqliteD1 } = await import("../../tests/helpers/sqlite-d1.mjs");
  const D = createSqliteD1();
  const raw = await D.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all();
  for (const t of raw.results) await D.prepare(`DROP TRIGGER ${t.name}`).run();
  const ins = async (table, c, rows) => { // 1文でまとめて入れる(手元の SQLite だけ)
    for (let i = 0; i < rows.length; i += 2000) await D.prepare(`INSERT INTO ${table} (${c.join(",")}) SELECT ${c.map((_, j) => `json_extract(value,'$[${j}]')`).join(",")} FROM json_each(?)`).bind(JSON.stringify(rows.slice(i, i + 2000).map((r) => c.map((k) => r[k] ?? null)))).run();
  };
  // 集計用キャッシュは「結果の頭数 >= entries の頭数 > 0」のレースだけを使う。写しに entries は無いので、結果の頭数だけ入れる
  const nOf = new Map();
  for (const x of results) nOf.set(x.race_id, (nOf.get(x.race_id) || 0) + 1);
  await ins("races", [...SNAP_RACE_COLS, "entries"], [...races.values()].map((r) => ({ ...r, entries: JSON.stringify(new Array(nOf.get(r.id) || 0).fill(0)) })));
  await ins("race_results", SNAP_RESULT_COLS, results);
  const { getRaceLineups } = await import("../../functions/api/_lib/race-lineup-cache.js");
  const { getRaceTimes } = await import("../../functions/api/_lib/race-time-cache.js");
  const { createFactorContext } = await import("../../functions/api/_lib/race-factors.js");
  const { computeCourseHistory, toCourseHistory } = await import("../../functions/api/_lib/course-history.js");
  const { computeCourseBias, courseBiasOf } = await import("../../functions/api/_lib/course-bias.js");
  const { loadPaceWeightsResolver } = await import("../../functions/api/_lib/pace-score.js");
  const { getPaceScoreSettings } = await import("../../functions/api/_lib/pace-settings.js");
  const { computePickStats } = await import("../../functions/api/_lib/pick-stats.js");
  const pop = await import("../../functions/api/_lib/popularity.js");
  const lineups = await getRaceLineups(D), times = await getRaceTimes(D);
  if (lineups.filter((l) => l.flat).length < runnersOf.size * 0.8) throw new Error(`集計用のデータが足りない ${lineups.filter((l) => l.flat).length}/${runnersOf.size}`);
  const tr = until(cut);
  const bias = computeCourseBias(tr.results, tr.races);
  // 1回目: 加点なしで採点(材料)。加点は学ぶ期間だけから出す
  const transferRows = [];
  const inRange = new Map([...races].filter(([, r]) => String(r.race_date) < end));
  const run = async (transferFor, onScored) => computePickStats({
    races: inRange, results, ctx: createFactorContext(lineups, times, new Map(), nar), scoreSettings: await getPaceScoreSettings(D, { fresh: true }), courseHistory: toCourseHistory(computeCourseHistory(tr.results, tr.races)),
    weightsOf: await loadPaceWeightsResolver(D), gradedMap: new Map(), gradedPastOf: () => null, courseBiasFor: (r) => courseBiasOf(bias, {}, r), transferFor, onScored,
  });
  let auto = null;
  if (variant !== "before") {
    await run((r) => { const t = jt.transferTargetOf(r, nar); return t ? { target: t, points: Object.fromEntries(jt.TRANSFER_PREVS.map(([p]) => [p, [0, 0]])) } : null; },
      (r, horses) => { const target = jt.transferTargetOf(r, nar); if (target && String(r.race_date) < cut) transferRows.push({ date: r.race_date, target, horses }); });
    auto = jt.computeTransfer(transferRows, { cond: nar.cond, jra: nar.jra });
  }
  const idx = [];
  const st = await run(variant === "before" ? (r) => { const t = jt.transferTargetOf(r, nar); return t ? { target: t, points: Object.fromEntries(jt.TRANSFER_PREVS.map(([p]) => [p, [0, 0]])) } : null; } : (r) => jt.transferOf(r, auto, null, nar),
    variant === "before" ? (r, horses) => idx.push([r.id, jt.transferTargetOf(r, nar), horses.map((h) => [Math.round(h.ax * 100) / 100, Math.round(h.pa * 100) / 100, h.prev, h.fin])]) : null);
  const rows = st.popularity_rows, train = rows.filter((r) => r.date < cut), test = rows.filter((r) => r.date >= cut && r.date < end);
  const model = pop.buildPopularityModel(train);
  const secs = new Map();
  for (const x of results) { const t = timeTextToSeconds(x.time_text); if (t > 0 && x.horse_number) { if (!secs.has(x.race_id)) secs.set(x.race_id, new Map()); secs.get(x.race_id).set(Number(x.horse_number), t); } }
  model.fin = pop.buildFinishModel(train, model, { raceOf: (id) => races.get(id), timesOf: (id) => secs.get(id) });
  const out = [];
  for (const r of test) {
    const inputs = r.horses.map((h) => h.input), race = races.get(r.id);
    const p = pop.predictPopularity(model, inputs, { local: r.local }), f = pop.predictFinish(model, inputs, race)?.horses;
    if (!p || !f) continue;
    out.push([r.id, r.local ? 1 : 0, r.tan, r.horses.map((h, i) => [h.hn, p[i].rank, h.pop, f[i].rank, h.fin, Math.max(0.001, f[i].win)])]);
  }
  fs.writeFileSync(path.join(TMP, `${variant}-${fi}.json`), JSON.stringify({ out, idx, auto, train: train.length }));
  console.log(`  採点 ${variant} ${cut}〜: 学ぶ ${train.length}・試す ${out.length}レース`);
  process.exit(0);
}

// ================= 親 =================
const pct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "—");
const f2 = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : "—");
console.log(`写し: ${snap.saved_at} レース${races.size}件・着順${results.length}行・${dates[0]}〜${dates[dates.length - 1]}`);

console.log("\n# 1. 全期間で試算した格の段(本番で使う形。OP=4・G1=8)\n格 | 既定(試算値) | 新(アプリの計算) | 重賞の上下限なし | 前回の表の段 | 馬の数");
{
  const L = levelSets("9999");
  const def = ng.narGradesContext(null, null, {}, null);
  const autoLv = (k, c = L.cur) => { const [s, g] = k.split(":"); return c.cond.levels[k] ? c.cond.levels[k].level : c[s]?.[g]?.level; };
  for (const k of ORDER) console.log([nameOf(k), LV(def, k), autoLv(k) ?? "—", autoLv(k, L.free) ?? "—", L.jr.level[k] ?? "—", L.jr.n.get(k) || 0].join(" | "));
  console.log(`傾き 重賞の組 ${L.cur.beta}・条件戦 ${L.cur.cond.beta}・着順 ${f2(L.jr.beta, 4)}`);
}

console.log("\n# 2. 前走中央 → 今回の地方の級(実績)。前走の着順の上位半分・下位半分ごと。3着内の期待 = 頭数から見た平均\n前走 | 今回 | 上位半分: 頭数・3着内・1〜3番人気 | 下位半分: 頭数・3着内・1〜3番人気 | 期待");
for (const p of ["jra:maiden", "jra:1win", "jra:2win", "jra:3win", "jra:OP"]) for (const t of ORDER.filter((k) => /^[SO]:/.test(k))) {
  const g = { up: [], lo: [] };
  for (const l of hist.values()) for (let i = 1; i < l.length; i++) { const a = l[i - 1], b = l[i]; if (a.k === p && b.k === t && b.n >= 5 && a.rank != null) g[a.rank >= 0.5 ? "up" : "lo"].push(b); }
  const s = (v) => `${v.length}・${pct(mean(v.map((b) => (b.f >= 1 && b.f <= 3 ? 1 : 0))))}・${pct(mean(v.filter((b) => b.pop > 0).map((b) => (b.pop <= 3 ? 1 : 0))))}`;
  if (g.up.length + g.lo.length >= 30) console.log([nameOf(p), nameOf(t), s(g.up), s(g.lo), pct(mean([...g.up, ...g.lo].map((b) => 3 / b.n)))].join(" | "));
}

console.log("\n# 3. 段の表そのものの検証: 前走の着順と段の差から、次走の着順の割合を当てる(試す期間。格が変わった走だけ。説明できた割合 R²。大きいほど良い)");
{
  const CATS = { "全部": () => true, "中央の条件戦の中": (a, b) => /^jra:(maiden|\dwin)/.test(a) && /^jra:(maiden|\dwin)/.test(b), "中央の OP・重賞が絡む": (a, b) => /^jra:(G|L|OP)/.test(a) || /^jra:(G|L|OP)/.test(b), "地方の条件戦の中": (a, b) => /^[SO]:/.test(a) && /^[SO]:/.test(b), "地方の重賞が絡む": (a, b) => /^nar:/.test(a) || /^nar:/.test(b), "中央 → 地方": (a, b) => /^jra/.test(a) && !/^(jra|ovs)/.test(b), "地方 → 中央": (a, b) => !/^(jra|ovs)/.test(a) && /^jra/.test(b), "中央未勝利 → 地方C級": (a, b) => a === "jra:maiden" && /:C/.test(b) };
  const sets = ["none", "joint", "auto", "free", "def"], label = { none: "段なし", joint: "前回の表の段", auto: "新(重賞は今のまま)", free: "新+重賞の上下限なし", def: "既定(試算値)" };
  const err = Object.fromEntries(Object.keys(CATS).map((c) => [c, Object.fromEntries(sets.map((s) => [s, { e: 0, t: [], n: 0 }]))]));
  for (const [cut, end] of FOLDS) {
    const S = levelSets(cut).nar;
    const pairs = [];
    for (const l of hist.values()) for (let i = 1; i < l.length; i++) { const a = l[i - 1], b = l[i]; if (a.k && b.k && a.rank != null && b.rank != null && b.d < end && Date.parse(b.d) - Date.parse(a.d) <= 180 * 864e5) pairs.push([a, b]); }
    // 仮の既定は、重賞も既定の段にする(表そのものを比べる)
    const def = ng.narGradesContext(null, null, {}, null);
    for (const s of sets) {
      const nar = s === "def" ? def : S[s];
      const X = (a, b) => (s === "none" ? [1, a.rank] : [1, a.rank, LV(nar, a.k) - LV(nar, b.k)]);
      const tr = pairs.filter(([, b]) => b.d < cut), te = pairs.filter(([a, b]) => b.d >= cut && a.k !== b.k);
      const m = s === "none" ? 2 : 3, A = Array.from({ length: m }, () => new Array(m).fill(0)), c = new Array(m).fill(0);
      for (const [a, b] of tr) { const x = X(a, b); for (let i = 0; i < m; i++) { c[i] += x[i] * b.rank; for (let j = 0; j < m; j++) A[i][j] += x[i] * x[j]; } }
      const w = solve(A, c);
      for (const [a, b] of te) { const x = X(a, b), e = b.rank - x.reduce((t, v, i) => t + v * w[i], 0); for (const [cn, fn] of Object.entries(CATS)) if (fn(a.k, b.k)) { const o = err[cn][s]; o.e += e * e; o.t.push(b.rank); o.n++; } }
    }
  }
  console.log(`区分 | 走の数 | ${sets.map((s) => label[s]).join(" | ")}`);
  for (const c of Object.keys(CATS)) console.log([c, err[c].none.n, ...sets.map((s) => { const o = err[c][s], m = mean(o.t); return pct(1 - o.e / o.t.reduce((a, v) => a + (v - m) ** 2, 0)); })].join(" | "));
}

// ---- レースの予想での比較 ----
const VARS = ["before", "joint", "auto", "free"];
const VL = { before: "変更前", joint: "前回の表の段", auto: "新(重賞は今のまま)", free: "新+重賞の上下限なし" };
const jobs = VARS.flatMap((v) => FOLDS.map((_, i) => `${v},${i}`));
const par = Number(process.env.PAR) || 3;
console.log("");
await Promise.all(Array.from({ length: par }, async () => {
  for (let j; (j = jobs.shift());) await new Promise((ok, ng2) => spawn(process.execPath, ["--max-old-space-size=4500", fileURLToPath(import.meta.url), FILE, TMP, j], { stdio: "inherit", env: { ...process.env, NODE_NO_WARNINGS: "1" } }).on("exit", (c) => (c ? ng2(new Error(`${j} が失敗`)) : ok())));
}));
const load = (v, i) => JSON.parse(fs.readFileSync(path.join(TMP, `${v}-${i}.json`), "utf8"));
const data = Object.fromEntries(VARS.map((v) => [v, FOLDS.map((_, i) => load(v, i))]));
let seed = 7;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const diffCi = (a, b) => { // レース単位で引き直した差の95%の幅
  const d = a.map((v, i) => v - b[i]), n = d.length, m = [];
  for (let k = 0; k < 400; k++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(rnd() * n)]; m.push(s / n); }
  m.sort((x, y) => x - y);
  return [mean(d), m[10], m[389]];
};
const isJraPrev = (id, hn) => { const x = runnersOf.get(id)?.find((y) => Number(y.horse_number) === hn); return x ? prevRun.get(`${id}|${x.horse_key}`) : null; };
const horseKind = (id, hn) => { const p = isJraPrev(id, hn); return p ? [p.k, keyOf(races.get(id)), p.rank] : [null, null, null]; };
const fmtCi = ([d, lo, hi], s = 1, dg = 2) => `${d >= 0 ? "+" : ""}${(d * s).toFixed(dg)}[${(lo * s).toFixed(dg)}〜${(hi * s).toFixed(dg)}]`;

console.log("\n# 4. 予想人気・仮想着順の精度(試す期間。[ ] は変更前との差の95%の幅)");
const raceSet = (v) => new Map(data[v].flatMap((x) => x.out).map((r) => [r[0], r]));
const maps = Object.fromEntries(VARS.map((v) => [v, raceSet(v)]));
const common = [...maps.before.keys()].filter((id) => VARS.every((v) => maps[v].has(id)));
const kinds = new Map(common.map((id) => [id, maps.before.get(id)[3].map((h) => horseKind(id, h[0]))]));
const movedAll = (id) => kinds.get(id).some(([a, b]) => a && b && a !== b);
const SUB = { "全レース": () => true, "中央": (id) => !maps.before.get(id)[1], "地方": (id) => maps.before.get(id)[1], "地方で前走中央の馬がいるレース": (id) => maps.before.get(id)[1] && kinds.get(id).some(([a]) => a?.startsWith("jra:")), "格が変わった馬がいるレース": movedAll, "地方の重賞が絡む馬がいるレース": (id) => kinds.get(id).some(([a, b]) => /^nar/.test(a || "") || /^nar/.test(b || "")) };
const M = {
  "予想人気のずれ(番。小さいほど良い)": [(r) => mean(r[3].map((h) => Math.abs(h[1] - h[2]))), 1, 3],
  "1番人気の的中%": [(r) => (r[3].some((h) => h[1] === 1 && h[2] === 1) ? 1 : 0), 100, 2],
  "仮想1位の勝率%": [(r) => (r[3].some((h) => h[3] === 1 && h[4] === 1) ? 1 : 0), 100, 2],
  "仮想1位の3着内率%": [(r) => (r[3].some((h) => h[3] === 1 && h[4] >= 1 && h[4] <= 3) ? 1 : 0), 100, 2],
  "勝ち馬の見込みの対数損失(小さいほど良い)": [(r) => { const w = r[3].find((h) => h[4] === 1); return w ? -Math.log(w[5]) : 0; }, 1, 4],
};
for (const [sn, sf] of Object.entries(SUB)) {
  const ids = common.filter(sf);
  if (ids.length >= 30) console.log(`\n### ${sn}: 前回の表の段との差(新 / 新+重賞の上下限なし)\n` + Object.entries(M).map(([mn, [mf, s, dg]]) => { const b = ids.map((id) => mf(maps.joint.get(id))); return `${mn}: ${["auto", "free"].map((v) => fmtCi(diffCi(ids.map((id) => mf(maps[v].get(id))), b), s, dg)).join(" / ")}`; }).join("\n"));
  console.log(`\n## ${sn}(${ids.length}レース)\n指標 | ${VARS.map((v) => VL[v]).join(" | ")}`);
  if (ids.length < 30) continue;
  for (const [mn, [mf, s, dg]] of Object.entries(M)) {
    const val = Object.fromEntries(VARS.map((v) => [v, ids.map((id) => mf(maps[v].get(id)))]));
    console.log([mn, ...VARS.map((v) => `${(mean(val[v]) * s).toFixed(dg)}${v === "before" ? "" : ` ${fmtCi(diffCi(val[v], val.before), s, dg)}`}`)].join(" | "));
  }
}
console.log("\n# 5. 馬ごとの予想のずれ(格の動きの種類ごと)。人気 = 予想人気 − 実際の人気、着順 = 仮想着順 − 実際の着順。+ は低く見すぎ。( )は大きさの平均\n動き | 頭数 | " + VARS.map((v) => VL[v]).join(" | "));
{
  const K = {
    "中央未勝利 → C級 大敗(下位半分)": (a, b, r) => a === "jra:maiden" && /:C/.test(b) && r < 0.5, "中央未勝利 → C級 上位半分": (a, b, r) => a === "jra:maiden" && /:C/.test(b) && r >= 0.5,
    "中央1勝 → C級 大敗": (a, b, r) => a === "jra:1win" && /:C/.test(b) && r < 0.5, "中央1勝 → B級以上": (a, b) => a === "jra:1win" && /:[AB]/.test(b), "中央2勝以上 → 地方の条件戦": (a, b) => /^jra:(2win|3win|OP|L|G)/.test(a) && /^[SO]:/.test(b),
    "中央 → 地方の重賞": (a, b) => /^jra/.test(a) && /^nar/.test(b), "地方の条件戦 → 地方の重賞": (a, b) => /^[SO]/.test(a) && /^nar/.test(b), "地方の重賞 → 地方の条件戦": (a, b) => /^nar/.test(a) && /^[SO]/.test(b),
    "地方の中で上の級へ": (a, b) => /^[SO]/.test(a) && /^[SO]/.test(b) && a[0] === b[0] && a.slice(2) > b.slice(2), "地方の中で下の級へ": (a, b) => /^[SO]/.test(a) && /^[SO]/.test(b) && a[0] === b[0] && a.slice(2) < b.slice(2),
    "地方 → 中央": (a, b) => /^([SO]|nar)/.test(a) && /^jra/.test(b), "中央の昇級(未勝利〜3勝 → 上)": (a, b) => { const o = ["jra:maiden", "jra:1win", "jra:2win", "jra:3win"]; return o.includes(a) && /^jra/.test(b) && (o.indexOf(b) > o.indexOf(a) || !o.includes(b)); },
    "中央の重賞・OP の中で格が変わった": (a, b) => /^jra:(G|L|OP)/.test(a) && /^jra:(G|L|OP)/.test(b) && a !== b, "格が同じ": (a, b) => a === b,
  };
  for (const [kn, fn] of Object.entries(K)) {
    const sel = [];
    for (const id of common) kinds.get(id).forEach(([a, b, r], i) => { if (a && b && r != null && fn(a, b, r)) sel.push([id, i]); });
    if (sel.length < 30) { console.log(`${kn} | ${sel.length} | 少ない`); continue; }
    console.log([kn, sel.length, ...VARS.map((v) => { const h = sel.map(([id, i]) => maps[v].get(id)[3][i]); const fin = h.filter((x) => x[4] > 0); return `人気 ${f2(mean(h.map((x) => x[1] - x[2])))}(${f2(mean(h.map((x) => Math.abs(x[1] - x[2]))))}) 着順 ${f2(mean(fin.map((x) => x[3] - x[4])))}(${f2(mean(fin.map((x) => Math.abs(x[3] - x[4]))))})`; })].join(" | "));
  }
}

console.log("\n# 6. ◎〇△★の指数への加点(試す期間・地方。加点は学ぶ期間だけから)");
{
  const SHRINKS = [0, 30, 60, 120, 240];
  const jtOf = Object.fromEntries(await Promise.all(SHRINKS.map(async (v) => [v, await variantOf("jra-transfer.js", [["export const SHRINK = 60;", `export const SHRINK = ${v};`]], `shrink${v}`)])));
  const V = Object.fromEntries(["加点なし", "計算前の点(新しい既定の段で1段2点・上限6)", ...SHRINKS.map((v) => `自動・寄せる強さ${v}${v === 60 ? "(今)" : ""}`)].map((k) => [k, []]));
  const NV = Object.keys(V);
  const rowsAll = [];
  FOLDS.forEach(([cut, end], fi) => {
    const S = levelSets(cut).nar.auto;
    const all = data.before[fi].idx.filter((r) => r[1]).map(([id, target, hs]) => {
      const run = (runnersOf.get(id) || []).filter((x) => x.horse_number != null);
      return { id, target, date: String(races.get(id).race_date), run, horses: hs.map(([ax, pa, prev, fin]) => ({ ax, pa, prev, fin })) };
    });
    const tr = all.filter((r) => r.date < cut);
    const o = { cond: S.cond, jra: S.jra };
    const A = Object.fromEntries(SHRINKS.map((v) => [v, jtOf[v].computeTransfer(tr, o)]));
    if (fi === FOLDS.length - 1) {
      console.log(`組 | 頭数・実際/見込みの3着内 | 計算値 | ${SHRINKS.map((v) => `強さ${v}`).join(" | ")}(軸の点)`);
      for (const k of jt.TRANSFER_GROUPS) { const g = A[60].groups[k]; if (g.n >= 30) console.log([k, `${g.n}・${pct(g.act)}/${pct(g.exp)}`, g.raw_axis, ...SHRINKS.map((v) => A[v].groups[k].axis)].join(" | ")); }
      console.log(`1段あたり(軸の点): ${A[60].per_step.axis}`);
    }
    const used = (k, au, cond, jra) => { const u = jt.transferUsedOf(k, au, null, cond, jra); return [u.axis, u.partner]; };
    const bonus = [() => [0, 0], (k) => used(k, null, COND_DEFAULTS, ng.JRA_LEVEL_DEFAULTS), ...SHRINKS.map((v) => (k) => used(k, A[v], S.cond, S.jra))];
    for (const r of all.filter((x) => x.date >= cut && x.date < end && x.horses.some((h) => h.prev))) {
      let pay = {}; try { pay = JSON.parse(races.get(r.id).payouts) || {}; } catch { /* 払戻なし */ }
      const rate = (t, n) => (pay[t] || []).filter((p) => p.combo?.length === 1 && Number(p.combo[0]) === Number(n)).reduce((a, p) => a + (Number(p.rate) || 0), 0);
      rowsAll.push(r.id);
      bonus.forEach((bf, vi) => {
        const hs = r.horses.map((h, i) => { const [a, p] = h.prev ? bf(`${r.target}|${h.prev}`) : [0, 0]; return { horse_number: r.run[i].horse_number, axis: h.ax + a, partner: h.pa + p, fin: h.fin }; });
        const top = pickRecommended(hs)[0].x, tot = hs.map((h) => h.axis + h.partner), a = 0.05, mx = Math.max(...tot), e = tot.map((t) => Math.exp((t - mx) * a)), Z = e.reduce((x, y) => x + y, 0), w = hs.findIndex((h) => h.fin === 1);
        V[NV[vi]].push([top.fin === 1 ? 1 : 0, top.fin >= 1 && top.fin <= 3 ? 1 : 0, rate("tan", top.horse_number) / 100, rate("fuku", top.horse_number) / 100, w >= 0 ? -Math.log(e[w] / Z) : 0]);
      });
    }
  });
  console.log(`\n前走中央の馬がいる地方のレース ${rowsAll.length}\n${["", "◎の勝率", "◎の3着内率", "◎の単勝回収率", "◎の複勝回収率", "勝ち馬の対数損失(小さいほど良い)"].join(" | ")}`);
  for (const n of NV) console.log([n, ...[0, 1, 2, 3, 4].map((i) => { const x = V[n].map((r) => r[i]), b = V[NV[0]].map((r) => r[i]), s = i < 4 ? 100 : 1, dg = i < 4 ? 2 : 4; return `${(mean(x) * s).toFixed(dg)}${n === NV[0] ? "" : ` ${fmtCi(diffCi(x, b), s, dg)}`}`; })].join(" | "));
}
