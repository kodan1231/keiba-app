// おすすめの買い目の「選び方の確かめ」の的中率が 2026-12-31 の変更(条件戦の段・前走中央の加点)の前後で変わった原因の調査。
// 夜間の計算の写し(公開のレース・全着順)を読むだけ。D1・秘密情報・API は使わず、何も保存しない。比率は標準・調教師と父は無し。
// 使い方: node bet-advice-diff.mjs rows <コードの場所> <写し> <出力.json>   … その版のコードで、レースごとの組と買い目の払戻を作る
//         node bet-advice-diff.mjs compare <前.json> <後.json>              … 組ごとの選択・的中率を比べる
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
const [, , MODE, A1, A2, A3] = process.argv;

if (MODE === "rows") {
  const root = path.resolve(A1);
  const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
  const lib = (f) => imp(`functions/api/_lib/${f}`);
  const { readSnapshotFile, SNAP_RACE_COLS, SNAP_RESULT_COLS } = await imp("scripts/lib/d1-snapshot.mjs");
  const { snap, reason } = readSnapshotFile(A2, Date.now() - 3 * 86400000);
  if (!snap) throw new Error(`写しを使えない: ${reason}`);
  const obj = (cols, a) => Object.fromEntries(cols.map((c, i) => [c, a[i]]));
  const races = new Map(snap.races.map((a) => obj(SNAP_RACE_COLS, a)).sort((a, b) => a.id - b.id).map((r) => [Number(r.id), r]));
  const results = snap.results.map((a) => obj(SNAP_RESULT_COLS, a));
  const { createSqliteD1 } = await imp("tests/helpers/sqlite-d1.mjs");
  const D = createSqliteD1();
  for (const t of (await D.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all()).results) await D.prepare(`DROP TRIGGER ${t.name}`).run();
  const ins = async (table, c, rows) => {
    for (let i = 0; i < rows.length; i += 2000) await D.prepare(`INSERT INTO ${table} (${c.join(",")}) SELECT ${c.map((_, j) => `json_extract(value,'$[${j}]')`).join(",")} FROM json_each(?)`).bind(JSON.stringify(rows.slice(i, i + 2000).map((r) => c.map((k) => r[k] ?? null)))).run();
  };
  const nOf = new Map();
  for (const x of results) nOf.set(x.race_id, (nOf.get(x.race_id) || 0) + 1);
  await ins("races", [...SNAP_RACE_COLS, "entries"], [...races.values()].map((r) => ({ ...r, entries: JSON.stringify(new Array(nOf.get(r.id) || 0).fill(0)) })));
  await ins("race_results", SNAP_RESULT_COLS, results);
  const { getRaceLineups } = await lib("race-lineup-cache.js");
  const { getRaceTimes } = await lib("race-time-cache.js");
  const { createFactorContext } = await lib("race-factors.js");
  const { computeCourseHistory, toCourseHistory } = await lib("course-history.js");
  const { computeCourseBias, courseBiasOf } = await lib("course-bias.js");
  const { loadPaceWeightsResolver } = await lib("pace-score.js");
  const { getPaceScoreSettings } = await lib("pace-settings.js");
  const { computePickStats } = await lib("pick-stats.js");
  const { raceClassOf } = await lib("race-classification.js");
  const { timeTextToSeconds } = await lib("graded-race-search.js");
  const { buildRaceConfidence, raceConfidenceOf } = await lib("race-confidence.js");
  const pop = await lib("popularity.js");
  const ng = await lib("nar-grades.js");
  const ba = await imp("public/bet-advice.js");
  const { isJraGradedRace } = await lib("bet-advice-table.js");
  const jt = fs.existsSync(path.join(root, "functions/api/_lib/jra-transfer.js")) ? await lib("jra-transfer.js") : null;
  // marks <日付>(axis-marks.mjs 用): 格の段・コースの傾向・展開の物差し・式を、その日付より前の結果だけで作る(後の結果を混ぜない)
  const CUT = process.argv[6] === "marks" ? process.argv[7] : "9999";
  // FIT_BEFORE(axis-why.mjs 用): 書き出すレースの範囲とは別に、式などを作る期間の終わりを決める(9999 なら本番の夜間の計算と同じく全部の結果で作る)
  const FIT = process.env.FIT_BEFORE || CUT;
  const allRaces = races, allResults = results;
  const pastRaces = new Map([...allRaces].filter(([, x]) => String(x.race_date) < FIT)), pastResults = allResults.filter((x) => String(allRaces.get(Number(x.race_id))?.race_date) < FIT);
  const nar = ng.narGradesContext(null, ng.computeGradeLevels(pastRaces, pastResults, ng.narGradeRowsOf(null), { raceClassOf }), {}, null);
  const lineups = await getRaceLineups(D), times = await getRaceTimes(D), bias = computeCourseBias(pastResults, pastRaces);
  // 本番の1回目の計算と同じく、自動の加点がまだ無い状態(段の差からの点)で採点する
  const st = computePickStats({
    races, results, ctx: createFactorContext(lineups, times, new Map(), nar), scoreSettings: await getPaceScoreSettings(D, { fresh: true }), courseHistory: toCourseHistory(computeCourseHistory(pastResults, pastRaces)),
    weightsOf: await loadPaceWeightsResolver(D), gradedMap: new Map(), gradedPastOf: () => null, courseBiasFor: (r) => courseBiasOf(bias, {}, r), transferFor: jt ? (r) => jt.transferOf(r, null, null, nar) : null,
  });
  if (process.argv[6] === "marks") {
    const sec = new Map();
    for (const x of results) { const t = timeTextToSeconds(x.time_text); if (t > 0 && x.horse_number) { if (!sec.has(x.race_id)) sec.set(x.race_id, new Map()); sec.get(x.race_id).set(Number(x.horse_number), t); } }
    const tr = st.popularity_rows.filter((r) => r.date < FIT), m = pop.buildPopularityModel(tr);
    m.fin = pop.buildFinishModel(tr, m, { raceOf: (id) => races.get(id), timesOf: (id) => sec.get(id) });
    // ROLE_STATS=1: 本番の推奨馬比較(finishPickStats)と同じ数え方で、日付より後のレースの役割ごとの成績を出す(role-rough.mjs の数字との突き合わせ)
    if (process.env.ROLE_STATS) {
      const { finishPickStats } = await lib("pick-stats.js"), pend = st.pending.filter((p) => p.race.race_date >= CUT), t = Date.now(), fs2 = finishPickStats({ ...st, pending: pend }, m), T = {};
      for (const [k, c] of Object.entries(fs2.cells)) { const a = ["東京", "中山", "阪神", "京都", "中京", "小倉", "福島", "新潟", "札幌", "函館"].includes(k.split("|")[1]) ? "中央" : "地方"; T[a] = c.map((v, i) => v + (T[a]?.[i] || 0)); }
      for (const [a, c] of Object.entries(T)) console.log(`推奨馬比較の数え方 ${a} ${c[0]}レース: ${["◎", "〇", "▲", "☆"].map((mk, i) => { const o = 1 + i * 5; return `${mk} ${c[o]}頭 単勝${((c[o + 1] / c[o]) * 100).toFixed(1)}%/${(c[o + 3] / c[o]).toFixed(1)}% 複勝${((c[o + 2] / c[o]) * 100).toFixed(1)}%/${(c[o + 4] / c[o]).toFixed(1)}%`; }).join(" | ")}(${((Date.now() - t) / 1000).toFixed(1)}秒)`);
    }
    const past = new Set(tr.map((r) => r.id)), mc = buildRaceConfidence(st.confidence_rows.filter((c) => past.has(c.id))), confOf = new Map(st.confidence_rows.map((c) => [c.id, raceConfidenceOf(mc, c)?.level ?? null]));
    const out = [];
    for (const r of st.popularity_rows) {
      // second(second-place.mjs 用): 各馬の材料の並び。日付より前のレースは学習用に着順だけ付けて出す
      const X = process.argv[8] === "second" ? r.horses.map((h) => pop.popularityFeatures(h.input).map((x) => Math.round(x * 1000) / 1000)) : undefined;
      if (r.date < CUT) {
        if (X) { let w = null, all = null; try { all = JSON.parse(races.get(r.id)?.payouts || "null"); w = all?.wide; } catch { w = null; } const od = pop.predictPopularity(m, r.horses.map((h) => h.input), { local: Boolean(r.local) }); out.push({ date: r.date, local: Boolean(r.local), train: 1, X, fin: r.horses.map((h) => h.fin), hn: r.horses.map((h) => h.hn), od: od?.map((o) => o.odds), wide: w || [], sanrenpuku: all?.sanrenpuku || [], sanrentan: all?.sanrentan || [] }); }
        continue;
      }
      let pay = null;
      try { pay = JSON.parse(races.get(r.id)?.payouts || "null"); } catch { pay = null; }
      const ff = pay && pop.predictFinish(m, r.horses.map((h) => h.input), races.get(r.id)), f = ff?.horses;
      if (!f || r.pick_idx.length < 4) continue;
      const pp = pop.predictPopularity(m, r.horses.map((h) => h.input), { local: Boolean(r.local) }); // 予想人気・予想オッズ(value-bets.mjs)
      const v = f.map((h, i) => [h.rank, i]).sort((a, b) => a[0] - b[0]).map((x) => r.horses[x[1]].hn);
      out.push({ date: r.date, local: Boolean(r.local), conf: confOf.get(r.id) ?? null, g: X && !r.local && isJraGradedRace(races.get(r.id), null), f: X && r.horses.map((h) => h.input.f), ap: X && r.horses.map((h) => [h.input.ax, h.input.pa]), v, p: r.pick_idx.map((i) => r.horses[i].hn), pop: Object.fromEntries(r.horses.map((h) => [h.hn, h.pop])), pay, X, fin: X && r.horses.map((h) => h.fin),
        h: r.horses.map((h, i) => [h.hn, h.fin, ff.calc.s[i], h.input.ax + h.input.pa, pp?.[i]?.rank ?? null, pp?.[i]?.odds ?? null]) });
    }
    fs.writeFileSync(A3, JSON.stringify(out));
    console.log(`印と仮想着順を書き出した ${out.length}レース(材料・式は ${FIT} より前の ${tr.length}レースだけ)`);
    process.exit(0);
  }
  // 点差の型の試算用(score-gap.mjs): 仮想着順の式は古い4割のレースだけで作り、残りのレースの点を書き出す
  if (process.argv[6] === "gaps") {
    const secs2 = new Map();
    for (const x of results) { const t = timeTextToSeconds(x.time_text); if (t > 0 && x.horse_number) { if (!secs2.has(x.race_id)) secs2.set(x.race_id, new Map()); secs2.get(x.race_id).set(Number(x.horse_number), t); } }
    const ds = st.popularity_rows.map((r) => r.date).sort(), cut = ds[Math.floor(ds.length * 0.4)], tr = st.popularity_rows.filter((r) => r.date < cut);
    const m = pop.buildPopularityModel(tr);
    m.fin = pop.buildFinishModel(tr, m, { raceOf: (id) => races.get(id), timesOf: (id) => secs2.get(id) });
    const out = [];
    for (const r of st.popularity_rows) {
      let pay = null;
      try { pay = JSON.parse(races.get(r.id)?.payouts || "null"); } catch { pay = null; }
      const f = pay && pop.predictFinish(m, r.horses.map((h) => h.input), races.get(r.id));
      if (f) out.push({ date: r.date, local: r.local, test: r.date >= cut, hn: r.horses.map((h) => h.hn), fin: r.horses.map((h) => h.fin), fs: f.calc.s, pt: r.horses.map((h) => h.input.ax + h.input.pa), pay });
    }
    fs.writeFileSync(A3, JSON.stringify(out));
    console.log(`点を書き出した ${out.length}レース(式は ${cut} より前の ${tr.length}レースで作った)`);
    process.exit(0);
  }
  const cm = buildRaceConfidence(st.confidence_rows);
  const conf = new Map(st.confidence_rows.map((c) => [c.id, raceConfidenceOf(cm, c)?.level ?? null]));
  const model = pop.buildPopularityModel(st.popularity_rows);
  const secs = new Map();
  for (const x of results) { const t = timeTextToSeconds(x.time_text); if (t > 0 && x.horse_number) { if (!secs.has(x.race_id)) secs.set(x.race_id, new Map()); secs.get(x.race_id).set(Number(x.horse_number), t); } }
  model.fin = pop.buildFinishModel(st.popularity_rows, model, { raceOf: (id) => races.get(id), timesOf: (id) => secs.get(id) });
  const rows = [];
  for (const row of st.popularity_rows) {
    const c = conf.get(row.id), race = races.get(row.id);
    if (c == null) continue;
    let pay = null;
    try { pay = JSON.parse(race?.payouts || "null"); } catch { pay = null; }
    if (!pay) continue;
    const fh = pop.predictFinish(model, row.horses.map((h) => h.input), race)?.horses;
    const rough = ba.roughnessOf(row.pick_idx, fh);
    const r = rough && ba.adviceRaceOf(row.pick_idx, fh, row.horses.map((h) => h.hn));
    if (r) rows.push({ id: row.id, local: row.local, graded: false, sig: rough.level, conf: c, date: race.race_date || "", returns: ba.adviceReturnsOf(r, pay) });
  }
  fs.writeFileSync(A3, JSON.stringify(rows));
  console.log(`${A1}: 採点 ${st.races}・買い目を数えた ${rows.length}レース`);
  process.exit(0);
}

// ---- 比べる ----
const src = new URL("../../public/bet-advice.js", import.meta.url), tmp = new URL(`../../public/.eval-ba-${process.pid}.mjs`, import.meta.url);
fs.writeFileSync(tmp, `${fs.readFileSync(src, "utf8")}\nexport { choosePortfolio, evalPortfolio, portfolioReturn };\n`);
let ba;
try { ba = await import(tmp.href); } finally { fs.unlinkSync(fileURLToPath(tmp)); }
const load = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const V = { 前: load(A1), 後: load(A2) };
const cellsOf = (rows) => {
  const m = new Map();
  for (const r of rows) {
    const k = `${r.local ? "地方" : "中央"} ${r.sig || "無"}×${r.conf || "中"}`;
    const o = {};
    for (const [kind, v] of Object.entries(r.returns)) if (v.pts > 0) o[kind] = (Number(v.ret) || 0) / (v.pts * 100);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push({ id: r.id, date: String(r.date), m: o });
  }
  for (const l of m.values()) l.sort((a, b) => a.date.localeCompare(b.date));
  return m;
};
const C = { 前: cellsOf(V.前), 後: cellsOf(V.後) };
const buy = (list, p) => { let a = 0, ret = 0, hit = 0; if (p) for (const r of list) { const v = ba.portfolioReturn(r.m, p.kinds, p.share); if (v == null) continue; a++; ret += v; if (v > 0) hit++; } return { a, ret, hit }; };
const txt = (p) => (p ? p.kinds.map((k, i) => `${k}${p.kinds.length > 1 ? Math.round(p.share[i] * 100) : ""}`).join("+") : "—");
const rate = (o) => `${((o.hit / o.a) * 100).toFixed(1)}%/${((o.ret / o.a) * 100).toFixed(1)}%`;
const add = (t, o) => { t.a += o.a; t.ret += o.ret; t.hit += o.hit; };
const zero = () => ({ a: 0, ret: 0, hit: 0 });
const halves = (l) => { const h = Math.floor(l.length / 2); return [l.slice(0, h), l.slice(h)]; };
const keys = [...new Set([...C.前.keys(), ...C.後.keys()])].sort();

console.log("\n# 1. 買い目を固定して全レースで買ったとき(予想そのものが悪くなったかの確認)。的中率/回収率\n範囲 | 買い目 | 前 | 後");
for (const area of ["中央", "地方"]) for (const kind of ba.ADVICE_KINDS) {
  const o = Object.fromEntries(["前", "後"].map((v) => { const t = zero(); for (const [k, l] of C[v]) if (k.startsWith(area)) add(t, buy(l, { kinds: [kind], share: [1] })); return [v, t]; }));
  if (o.前.a && o.後.a) console.log(`${area} | ${kind} | ${rate(o.前)} | ${rate(o.後)}`);
}
console.log("\n# 2. 選び方の確かめ(前半で選び後半で買う)の組ごと。的中率/回収率は後半\n組 | 後半のレース 前→後 | 前の選択 | 後の選択 | 前 | 後 | 後のデータで前の選択を買う | 前のデータで後の選択を買う | 後の前半での点の差(後の選択−前の選択)");
const T = { 前: zero(), 後: zero(), 後に前の選択: zero(), 前に後の選択: zero() };
for (const k of keys) {
  const [a0, a1] = halves(C.前.get(k) || []), [b0, b1] = halves(C.後.get(k) || []);
  if (a0.length + a1.length < 20 || b0.length + b1.length < 20) continue;
  const p = ba.choosePortfolio(a0, 0), q = ba.choosePortfolio(b0, 0);
  const r = [buy(a1, p), buy(b1, q), buy(b1, p), buy(a1, q)];
  add(T.前, r[0]); add(T.後, r[1]); add(T.後に前の選択, r[2]); add(T.前に後の選択, r[3]);
  const pInB = p && ba.evalPortfolio(b0, p.kinds, p.share, 0);
  console.log([k, `${a1.length}→${b1.length}`, txt(p), txt(q), ...r.map((x) => (x.a ? rate(x) : "—")), pInB && q ? (q.score - pInB.score).toFixed(1) : "—"].join(" | "));
}
console.log(`合計 | | | | ${rate(T.前)} | ${rate(T.後)} | ${rate(T.後に前の選択)} | ${rate(T.前に後の選択)}`);

console.log("\n# 3. 画面に出る選択(全期間で選ぶ)。的中率/回収率は全期間\n組 | レース 前→後 | 前の選択 | 後の選択 | 前 | 後 | 後のデータで前の選択 | 点の差");
const U = { 前: zero(), 後: zero(), x: zero() };
for (const k of keys) {
  const a = C.前.get(k) || [], b = C.後.get(k) || [], p = ba.choosePortfolio(a, 0), q = ba.choosePortfolio(b, 0);
  if (!p || !q) continue;
  const r = [buy(a, p), buy(b, q), buy(b, p)];
  add(U.前, r[0]); add(U.後, r[1]); add(U.x, r[2]);
  const pInB = ba.evalPortfolio(b, p.kinds, p.share, 0);
  console.log([k, `${a.length}→${b.length}`, txt(p), txt(q), ...r.map(rate), pInB ? (q.score - pInB.score).toFixed(1) : "—"].join(" | "));
}
console.log(`合計 | | | | ${rate(U.前)} | ${rate(U.後)} | ${rate(U.x)}`);

console.log("\n# 4. 偶然でどれだけ動くか: 前半のレースを引き直して(復元抽出 40回)選び、後半で買う。的中率・回収率の幅");
let seed = 7;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
for (const v of ["前", "後"]) {
  const hits = [], rets = [], byCell = new Map();
  for (let i = 0; i < 40; i++) {
    const t = zero();
    for (const [k, l] of C[v]) {
      if (l.length < 20) continue;
      const [h0, h1] = halves(l);
      const p = ba.choosePortfolio(h0.map(() => h0[Math.floor(rnd() * h0.length)]).sort((x, y) => x.date.localeCompare(y.date)), 0);
      add(t, buy(h1, p));
      if (!byCell.has(k)) byCell.set(k, new Map());
      const s = (p?.kinds || []).join("+"); byCell.get(k).set(s, (byCell.get(k).get(s) || 0) + 1);
    }
    hits.push((t.hit / t.a) * 100); rets.push((t.ret / t.a) * 100);
  }
  const f = (a) => { const s = [...a].sort((x, y) => x - y); return `最小 ${s[0].toFixed(1)}・中央 ${s[20].toFixed(1)}・最大 ${s[39].toFixed(1)}`; };
  console.log(`${v}: 的中率 ${f(hits)} / 回収率 ${f(rets)}`);
  for (const [k, m] of [...byCell].sort()) console.log(`  ${k}: ${[...m].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([s, n]) => `${s} ${n}回`).join("、")}`);
}
