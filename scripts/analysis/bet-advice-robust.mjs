// おすすめの買い目の選び方の試算(2026-12-31 ユーザー要望「回収率を優先・複勝がなるべくおすすめにならない・揺れに強い選び方」)。
// 入力は bet-advice-diff.mjs の rows が作る JSON(公開のレースだけ)。何も保存しない。
// 使い方: node bet-advice-robust.mjs <後.json> <前.json>(前 = 式が変わったときに選択がどれだけ入れ替わるかの確認だけに使う)
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const [, , FB, FA] = process.argv;
const src = new URL("../../public/bet-advice.js", import.meta.url), tmp = new URL(`../../public/.eval-bar-${process.pid}.mjs`, import.meta.url);
fs.writeFileSync(tmp, `${fs.readFileSync(src, "utf8")}\nexport { choosePortfolio };\n`);
let ba;
try { ba = await import(tmp.href); } finally { fs.unlinkSync(fileURLToPath(tmp)); }
const KINDS = ba.ADVICE_KINDS, K = KINDS.length, FUKU = KINDS.indexOf("fuku"), BOOT = 200;
let seed = 11;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const load = (f) => JSON.parse(fs.readFileSync(f, "utf8")).map((r) => ({
  area: r.local ? "地方" : "中央", cell: `${r.local ? "地方" : "中央"} ${r.sig || "無"}×${r.conf || "中"}`, date: String(r.date),
  v: KINDS.map((k) => { const x = r.returns[k]; return x?.pts > 0 ? (Number(x.ret) || 0) / (x.pts * 100) : null; }),
})).sort((a, b) => a.date.localeCompare(b.date));
const NEW = load(FB), OLD = FA ? load(FA) : null;
const group = (rows, f) => { const m = new Map(); for (const r of rows) { const k = f(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };

// 候補: 1つ(全額)か2つ(80:20・60:40・50:50。今と同じ)
const CANDS = [];
for (let i = 0; i < K; i++) CANDS.push([[i, 1]]);
for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) if (i !== j) for (const s of ba.ADVICE_SHARE_STEPS) if (s !== 0.5 || i < j) CANDS.push([[i, s], [j, 1 - s]]);
const FUKU_OK = {
  可: () => true,
  "2つ目だけ": (c) => !c.some(([k, s]) => k === FUKU && (c.length === 1 || s >= 0.5)),
  なし: (c) => !c.some(([k]) => k === FUKU),
};
const txt = (c) => (c ? c.map(([k, s]) => `${KINDS[k]}${c.length > 1 ? Math.round(s * 100) : ""}`).join("+") : "—");
const kindsKey = (c) => (c ? c.map(([k]) => k).sort((a, b) => a - b).join(",") : "");
const value = (r, c) => { let v = 0; for (const [k, s] of c) { if (r.v[k] == null) return null; v += s * r.v[k]; } return v; };
const meanOf = (rows) => { const s = new Float64Array(K), n = new Float64Array(K); for (const r of rows) for (let k = 0; k < K; k++) if (r.v[k] != null) { s[k] += r.v[k]; n[k]++; } return { m: Array.from(s, (x, k) => (n[k] ? x / n[k] : NaN)), n: Math.max(...n) }; };
function bootMeans(rows) { // 引き直しごとの、買い目の種類の回収率
  const out = [];
  for (let b = 0; b < BOOT; b++) {
    const s = new Float64Array(K), n = new Float64Array(K);
    for (let i = 0; i < rows.length; i++) { const v = rows[Math.floor(rnd() * rows.length)].v; for (let k = 0; k < K; k++) if (v[k] != null) { s[k] += v[k]; n[k]++; } }
    out.push(Array.from(s, (x, k) => (n[k] ? x / n[k] : NaN)));
  }
  return out;
}
const quant = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * p)]; };
const best = (cs, f) => { let b = null, bs = -Infinity; for (const c of cs) { const s = f(c); if (s > bs) { b = c; bs = s; } } return b; };

// 1つの期間のレースから、方式ごとに組→買い目を決める
function fit(rows) {
  const out = {}, put = (m, cell, c) => { (out[m] ||= new Map()).set(cell, c); };
  const area = new Map([...group(rows, (r) => r.area)].map(([a, l]) => [a, { l, boot: bootMeans(l), mean: meanOf(l).m }]));
  for (const [cell, l] of group(rows, (r) => r.cell)) {
    if (l.length < 20) continue;
    const boot = bootMeans(l), raw = meanOf(l).m, A = area.get(cell.slice(0, 2));
    const toC = (p) => p && p.kinds.map((k, i) => [KINDS.indexOf(k), p.share[i]]);
    const asRows = (drop) => l.map((r) => ({ date: r.date, m: Object.fromEntries(KINDS.map((k, i) => [k, r.v[i]]).filter(([k, v]) => v != null && !(drop && k === "fuku"))) }));
    put("今の選び方|可", cell, toC(ba.choosePortfolio(asRows(false), 0)));
    put("今の選び方|なし", cell, toC(ba.choosePortfolio(asRows(true), 0)));
    for (const [mode, ok] of Object.entries(FUKU_OK)) {
      const cs = CANDS.filter((c) => ok(c) && c.every(([k]) => Number.isFinite(raw[k])));
      const roi = (m) => (c) => c.reduce((t, [k, s]) => t + s * m[k], 0);
      put(`単純に回収率が最高|${mode}`, cell, best(cs, roi(raw)));
      const wins = new Map();
      for (const b of boot) { const w = best(cs, roi(b)); wins.set(w, (wins.get(w) || 0) + 1); }
      put(`引き直し・最多で1位|${mode}`, cell, best([...wins.keys()], (c) => wins.get(c)));
      for (const p of [0.1, 0.25]) put(`引き直し・下から${p * 100}%の回収率|${mode}`, cell, best(cs, (c) => quant(boot.map((b) => roi(b)(c)), p)));
      // 組の回収率を、中央・地方全体の回収率へ頭数に応じて寄せてから、同じく引き直しの下から25%
      for (const H of [500, 2000]) { const w = l.length / (l.length + H); const mix = boot.map((b, i) => b.map((x, k) => w * x + (1 - w) * A.boot[i][k])); put(`引き直し25%・全体へ寄せる${H}|${mode}`, cell, best(cs, (c) => quant(mix.map((b) => roi(b)(c)), 0.25))); }
      put(`中央・地方で1つ(引き直し25%)|${mode}`, cell, (A[mode] ||= best(cs, (c) => quant(A.boot.map((b) => roi(b)(c)), 0.25))));
    }
  }
  return out;
}

// ---- 「三連複・三連単の回収率が高い組はそちらを優先」の試算(2026-12-31 ユーザー要望): node … <後.json> <前.json> santan ----
if (process.argv[4] === "santan") {
  const T3 = ["trio", "st", "st3", "stPicks"].map((k) => KINDS.indexOf(k)), ix = (k) => KINDS.indexOf(k);
  const BASEC = { 中央: [[ix("wide"), 0.6], [FUKU, 0.4]], 地方: [[ix("tan"), 0.6], [FUKU, 0.4]] };
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  const vals = (l, c) => l.map((r) => value(r, c)).filter((v) => v != null);
  const trimmed = (v, n) => { const t = [...v].sort((a, b) => b - a).slice(n); return t.reduce((a, b) => a + b, 0) / v.length; };
  const RULES = [];
  // 過去を日付順に n 個に分けて比べる条件(2026-12-31 ユーザー要望「4期間の方がバランスが取れそう」)。[名前, 三連系と土台の値の列 → 採用なら並べる点・不採用なら null]
  const parts = (v, n) => Array.from({ length: n }, (_, i) => avg(v.slice(Math.floor((v.length * i) / n), Math.floor((v.length * (i + 1)) / n))));
  const low = (a, k) => avg([...a].sort((x, y) => x - y).slice(0, k)), wins = (t, b) => t.filter((x, i) => x > b[i]).length;
  const SPLIT = [["2分割: 低い方 > 土台の低い方(前回)", 2, (t, b) => low(t, 1) > low(b, 1)], ["2分割: どちらの期間も土台より上", 2, (t, b) => wins(t, b) === 2]];
  for (const n of [3, 4, 5, 6]) {
    SPLIT.push([`${n}分割: 最低 > 土台の最低`, n, (t, b) => low(t, 1) > low(b, 1)], [`${n}分割: ${n - 1}期間以上で土台より上`, n, (t, b) => wins(t, b) >= n - 1], [`${n}分割: 全期間で土台より上`, n, (t, b) => wins(t, b) === n]);
    if (n >= 4) SPLIT.push([`${n}分割: 低い半分の平均 > 土台の同じもの`, n, (t, b) => low(t, Math.floor(n / 2)) > low(b, Math.floor(n / 2))]);
  }
  SPLIT.push(["4分割: 中央2つの平均 > 土台の同じもの(最高と最低を除く)", 4, (t, b) => { const m = (a) => avg([...a].sort((x, y) => x - y).slice(1, 3)); return m(t) > m(b); }]);
  for (const [n] of SPLIT) RULES.push([n]);
  const choose = (rows) => { // 組 → 条件 → 選んだ三連系(無ければ null)
    const out = new Map();
    for (const [cell, l] of group(rows, (r) => r.cell)) {
      if (l.length < 150) { out.set(cell, RULES.map(() => null)); continue; } // 「過去のレースが少ない」組は土台のまま(今の ADVICE_MIN_RACES)
      const bv = vals(l, BASEC[cell.slice(0, 2)]), tv = T3.map((k) => vals(l, [[k, 1]]));
      out.set(cell, SPLIT.map(([, n, ok]) => { const b = parts(bv, n); let j = -1, bs = -Infinity; tv.forEach((v, i) => { if (v.length < n) return; const t = parts(v, n), sc = low(t, Math.max(1, Math.floor(n / 2))); if (ok(t, b) && sc > bs) { j = i; bs = sc; } }); return j < 0 ? null : T3[j]; }));
    }
    return out;
  };
  const ds = NEW.map((r) => r.date), q = (p) => ds[Math.floor((ds.length - 1) * p)];
  const F = [[0.4, 0.55], [0.55, 0.7], [0.7, 0.85], [0.85, 1]].map(([a, b]) => [q(a), b === 1 ? "9999" : q(b)]);
  const picks = F.map(([a]) => choose(NEW.filter((r) => r.date < a))), tests = F.map(([a, b]) => NEW.filter((r) => r.date >= a && r.date < b));
  const line = (v) => `${(avg(v) * 100).toFixed(1)} | ${(trimmed(v, 10) * 100).toFixed(1)} | ${(avg(v.map((x) => (x > 0 ? 1 : 0))) * 100).toFixed(1)}`;
  const ci = (d) => { if (!d.length) return "—"; const b = Array.from({ length: 400 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; }); return `${(avg(d) * 100).toFixed(1)}[${quant(b, 0.025).toFixed(1)}〜${quant(b, 0.975).toFixed(1)}]`; };
  const all = tests.flatMap((t, i) => t.map((r) => [r, i]));
  const baseAll = all.map(([r]) => value(r, BASEC[r.area]));
  console.log(`土台(中央 ワイド60+複勝40・地方 単勝60+複勝40): 回収率 | 上位10件を除く | 的中% → ${line(baseAll)}(${all.length}レース)`);
  console.log("\n条件 | 三連系の割合 | 全体の回収率 | 上位10件を除く | 的中% | 期間ごと | 土台との差[95%] || 三連系にしたレースだけ: レース数 | 学ぶ期間での回収率 | 三連系の回収率 | 上位10件を除く | 的中% | 同じレースで土台なら | 期間ごと");
  for (const [share, name] of [[1, "三連系だけ"], [0.6, "三連系60+土台40"]]) RULES.forEach(([rule], ri) => {
    const mix = [], on = [], onB = [], diff = [], per = F.map(() => []), perOn = F.map(() => []);
    all.forEach(([r, i], j) => {
      const k = picks[i].get(r.cell)?.[ri] ?? null, b = baseAll[j], t = k == null ? null : r.v[k], v = t == null ? b : share * t + (1 - share) * b;
      mix.push(v); per[i].push(v); diff.push(v - b);
      if (t != null) { on.push(v); onB.push(b); perOn[i].push(v); }
    });
    const pre = F.flatMap(([a], i) => { const g = group(NEW.filter((r) => r.date < a), (r) => r.cell); return [...picks[i]].filter(([, x]) => x[ri] != null).flatMap(([c, x]) => { const n = tests[i].filter((r) => r.cell === c).length; const v = avg(vals(g.get(c), [[x[ri], 1]])); return [[n, v]]; }); });
    const preAvg = pre.reduce((t, [n, v]) => t + n * v, 0) / pre.reduce((t, [n]) => t + n, 0);
    const pf = (a) => a.map((l) => (l.length ? Math.round(avg(l) * 100) : "—")).join("/");
    console.log(`${name}: ${rule} | ${Math.round((on.length / all.length) * 100)}% | ${line(mix)} | ${pf(per)} | ${ci(diff)} || ${on.length} | ${(preAvg * 100).toFixed(0)} | ${on.length ? line(on) : "— | — | —"} | ${(avg(onB) * 100).toFixed(1)} | ${pf(perOn)}`);
  });
  console.log("\n# 今のデータ全部で選ぶと三連系になる組(条件ごと)");
  const now = choose(NEW), old = OLD ? choose(OLD) : null, N = group(NEW, (r) => r.cell);
  RULES.forEach(([rule], ri) => console.log(`${rule}: ${[...now].filter(([, x]) => x[ri] != null).sort().map(([c, x]) => { const v = vals(N.get(c), [[x[ri], 1]]); return `${c}(${v.length}) ${KINDS[x[ri]]} ${(avg(v) * 100).toFixed(0)}%/${(avg(v.map((y) => (y > 0 ? 1 : 0))) * 100).toFixed(0)}%`; }).join("、") || "なし"}${old ? ` ‖ 式の変更前なら: ${[...old].filter(([, x]) => x[ri] != null).sort().map(([c, x]) => `${c} ${KINDS[x[ri]]}`).join("、") || "なし"}` : ""}`));
  console.log("\n# 4分割の回収率(全期間。古い順): 組 | 土台 | 三連複 | 三連単→2〜4位 | 三連単+◎〇△ | 三連単+推奨馬");
  for (const [c, l] of [...N].sort()) if (l.length >= 150) console.log([`${c}(${l.length})`, ...[BASEC[c.slice(0, 2)], ...T3.map((k) => [[k, 1]])].map((x) => parts(vals(l, x), 4).map((v) => (v * 100).toFixed(0)).join("/"))].join(" | "));
  console.log("\n# 組ごと(全期間): 組 | レース | 土台 | 三連複 | 三連単→2〜4位 | 三連単+◎〇△ | 三連単+推奨馬(回収率% そのまま/上位3件を除く)");
  for (const [c, l] of [...N].sort()) console.log([c, l.length, ...[BASEC[c.slice(0, 2)], ...T3.map((k) => [[k, 1]])].map((x) => { const v = vals(l, x); return v.length ? `${(avg(v) * 100).toFixed(0)}/${(trimmed(v, 3) * 100).toFixed(0)}` : "—"; })].join(" | "));
  process.exit(0);
}

// ---- 予算の配分を変える試算(2026-12-31 ユーザー要望「60%40%は固定とせず、回収率を担保しつついい感じの比率に変化させたい」): node … <後.json> <前.json> share ----
if (process.argv[4] === "share") {
  const ix = (k) => KINDS.indexOf(k), MAIN = { 中央: ix("wide"), 地方: ix("tan") };
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  const pair = (k, f) => (f <= 0 ? [[k, 1]] : f >= 1 ? [[FUKU, 1]] : [[k, 1 - f], [FUKU, f]]);
  const vals = (l, c) => l.map((r) => value(r, c)).filter((v) => v != null);
  const back = (v) => avg(v.map((x) => (x >= 0.9999 ? 1 : 0)));
  const ds = NEW.map((r) => r.date), q = (p) => ds[Math.floor((ds.length - 1) * p)];
  const F = [[0.4, 0.55], [0.55, 0.7], [0.7, 0.85], [0.85, 1]].map(([a, b]) => [q(a), b === 1 ? "9999" : q(b)]);
  const tests = F.map(([a, b]) => NEW.filter((r) => r.date >= a && r.date < b)), all = tests.flat();
  const met = (v) => { const m = avg(v); return [m * 100, ([...v].sort((a, b) => b - a).slice(10).reduce((a, b) => a + b, 0) / v.length) * 100, avg(v.map((x) => (x > 0 ? 1 : 0))) * 100, back(v) * 100, Math.sqrt(avg(v.map((x) => (x - m) ** 2)))].map((x, i) => x.toFixed(i === 4 ? 2 : 1)).join(" | "); };
  console.log("# 1. 配分を固定したとき(試す4期間)。複勝の割合 → 回収率% | 上位10件を除く | 的中% | 予算以上戻った% | 揺れ(標準偏差)");
  for (const area of ["中央", "地方"]) for (const k of ["tan", "wide", "umaren", "umatan"]) for (const f of [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]) console.log(`${area} ${k}+複勝${Math.round(f * 100)} | ${met(vals(all.filter((r) => r.area === area), pair(ix(k), f)))}`);

  const UNIT = { "中央・地方": (r) => r.area, "自信度": (r) => `${r.area} 自信度${r.cell.split("×")[1]}`, "硬・荒": (r) => `${r.area} ${r.cell.slice(3).split("×")[0]}`, "18組": (r) => r.cell };
  const GRID = Array.from({ length: 21 }, (_, i) => i / 20);
  const OBJ = {
    回収率が最高: (o) => o.roi,
    "回収率は60:40以上で予算以上戻る率が最高": (o, b) => (o.roi >= b.roi - 1e-9 ? 10 + o.back : o.roi - 10),
    "回収率は60:40以上で揺れが最小": (o, b) => (o.roi >= b.roi - 1e-9 ? 10 - o.sd : o.roi - 1000),
  };
  const CAPS = [0.45, 0.7, 1];
  const plan = (rows) => { // 方式 → 単位 → 複勝の割合
    const out = {};
    for (const [un, uf] of Object.entries(UNIT)) for (const [u, l] of group(rows, uf)) {
      const k = MAIN[u.slice(0, 2)], boot = bootMeans(l);
      const of = (f) => { const v = vals(l, pair(k, f)), m = avg(v); return { f, roi: quant(boot.map((b) => (1 - f) * b[k] + f * b[FUKU]), 0.25), back: back(v), sd: Math.sqrt(avg(v.map((x) => (x - m) ** 2))) }; };
      const base = of(0.4), g = GRID.map(of);
      for (const cap of CAPS) for (const [on, ob] of Object.entries(OBJ)) {
        let bst = base, bs = ob(base, base);
        if (l.length >= 150) for (const o of g) if (o.f <= cap && ob(o, base) > bs + 1e-9) { bst = o; bs = ob(o, base); }
        ((out[`${un} | ${on} | 複勝${Math.round(cap * 100)}%まで`]) ||= new Map()).set(u, bst.f);
      }
    }
    return out;
  };
  const plans = F.map(([a]) => plan(NEW.filter((r) => r.date < a))), now = plan(NEW), old = OLD ? plan(OLD) : null;
  const uOf = (n) => UNIT[n.split(" | ")[0]];
  const run = (n) => tests.map((t, i) => t.map((r) => value(r, pair(MAIN[r.area], n ? plans[i][n].get(uOf(n)(r)) ?? 0.4 : 0.4))));
  const base = run(null);
  const out1 = (label, per, sel) => {
    const v = [], d = [], pf = [];
    per.forEach((l, i) => { const p = []; l.forEach((x, j) => { if (x == null || base[i][j] == null || !sel(tests[i][j])) return; v.push(x); p.push(x); d.push(x - base[i][j]); }); pf.push(Math.round(avg(p) * 100)); });
    const b = Array.from({ length: 300 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; });
    console.log(`${label} | ${met(v)} | ${pf.join("/")} | ${(avg(d) * 100).toFixed(1)}[${quant(b, 0.025).toFixed(1)}〜${quant(b, 0.975).toFixed(1)}]`);
  };
  for (const area of ["全体", "中央", "地方"]) {
    const sel = (r) => area === "全体" || r.area === area;
    console.log(`\n# 2. 配分を過去から決めて、その後で買う(${area})。単位 | 決め方 | 上限 | 回収率% | 上位10件を除く | 的中% | 予算以上戻った% | 揺れ | 期間ごと | 60:40との差[95%]`);
    out1("固定 60:40 | — | —", base, sel);
    for (const n of Object.keys(now)) out1(n, run(n), sel);
  }
  console.log("\n# 3. 今のデータで決まる複勝の割合%(期間を進めたときの割合 → 今 ‖ 式の変更前)");
  for (const n of Object.keys(now)) console.log(`${n}: ${[...now[n]].sort().map(([u, f]) => `${u} ${plans.map((p) => (p[n].has(u) ? Math.round(p[n].get(u) * 100) : "—")).join("/")}→${Math.round(f * 100)}${old ? `‖${Math.round((old[n].get(u) ?? NaN) * 100)}` : ""}`).join("、")}`);
  process.exit(0);
}

// ---- 上振れを残す配分の試算(2026-12-31 ユーザー要望「複勝は安定するが上振れに期待できない。多少上振れの可能性は残したい」): node … <後.json> <前.json> upside ----
if (process.argv[4] === "upside") {
  const ix = (k) => KINDS.indexOf(k), avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN), BIG = [3, 5, 10];
  const BASEC = { 中央: [[ix("wide"), 0.6], [FUKU, 0.4]], 地方: [[ix("tan"), 0.6], [FUKU, 0.4]] };
  const ds = NEW.map((r) => r.date), q = (p) => ds[Math.floor((ds.length - 1) * p)];
  const F = [[0.4, 0.55], [0.55, 0.7], [0.7, 0.85], [0.85, 1]].map(([a, b]) => [q(a), b === 1 ? "9999" : q(b)]);
  const tests = F.map(([a, b]) => NEW.filter((r) => r.date >= a && r.date < b)), all = tests.flat();
  const HEAD = "回収率% | 上位10件を除く | 的中% | 予算以上 | 3倍以上 | 5倍以上 | 10倍以上戻った%";
  const met = (v) => [avg(v), [...v].sort((a, b) => b - a).slice(10).reduce((a, b) => a + b, 0) / v.length, avg(v.map((x) => (x > 0 ? 1 : 0))), ...[1, ...BIG].map((t) => avg(v.map((x) => (x >= t - 1e-4 ? 1 : 0))))].map((x) => (x * 100).toFixed(1)).join(" | ");
  const vals = (l, c) => l.map((r) => value(r, c)).filter((v) => v != null);
  // 候補: 1〜3つの買い目、10%刻み
  const C3 = [];
  for (let i = 0; i < K; i++) { C3.push([[i, 1]]); for (let j = i + 1; j < K; j++) for (let a = 1; a < 10; a++) { C3.push([[i, a / 10], [j, 1 - a / 10]]); for (let k = j + 1; k < K; k++) for (let b = 1; a + b < 10; b++) C3.push([[i, a / 10], [j, b / 10], [k, (10 - a - b) / 10]]); } }
  const T3 = new Set(["trio", "st", "st3", "stPicks"].map(ix)), fukuOf = (c) => c.find(([k]) => k === FUKU)?.[1] || 0, t3Of = (c) => c.reduce((t, [k, s]) => t + (T3.has(k) ? s : 0), 0);
  const label = (c) => [...c].sort((a, b) => b[1] - a[1]).map(([k, s]) => `${KINDS[k]}${Math.round(s * 100)}`).join("+");
  console.log(`# 1. 配分を固定したとき(試す4期間)。買い方 → ${HEAD}`);
  const mk = (o) => Object.entries(o).map(([k, s]) => [ix(k), s / 100]);
  const FIX = { 中央: [{ wide: 60, fuku: 40 }, { tan: 60, fuku: 40 }, { wide: 50, fuku: 40, umaren: 10 }, { wide: 50, fuku: 30, umaren: 20 }, { wide: 40, fuku: 40, trio: 20 }, { wide: 50, fuku: 30, trio: 20 }, { wide: 60, trio: 40 }, { wide: 80, trio: 20 }, { fuku: 50, trio: 50 }, { fuku: 70, trio: 30 }, { fuku: 80, trio: 20 }, { fuku: 80, umaren: 20 }, { fuku: 80, stPicks: 20 }, { tan: 40, fuku: 40, trio: 20 }, { wide: 100 }, { trio: 100 }],
    地方: [{ tan: 60, fuku: 40 }, { wide: 60, fuku: 40 }, { tan: 50, fuku: 40, umaren: 10 }, { tan: 50, fuku: 30, umatan: 20 }, { tan: 40, fuku: 40, umatan: 20 }, { tan: 30, fuku: 40, umatan: 30 }, { tan: 80, fuku: 20 }, { tan: 80, umatan: 20 }, { fuku: 50, umatan: 50 }, { fuku: 70, umatan: 30 }, { fuku: 80, umatan: 20 }, { fuku: 80, stPicks: 20 }, { tan: 40, fuku: 40, trio: 20 }, { tan: 40, fuku: 40, stPicks: 20 }, { tan: 100 }, { umatan: 100 }] };
  for (const [area, l] of Object.entries(FIX)) for (const o of l) { const c = mk(o); console.log(`${area} ${label(c)} | ${met(vals(all.filter((r) => r.area === area), c))}`); }

  const UNIT = { "中央・地方": (r) => r.area, "自信度": (r) => `${r.area} 自信度${r.cell.split("×")[1]}`, "18組": (r) => r.cell };
  const NAMES = [];
  for (const u of Object.keys(UNIT)) for (const g of [3, 5]) for (const cap of ["複勝50%まで", "複勝50%まで・三連系なし", "複勝30%まで"]) NAMES.push([u, g, cap]);
  const okCap = { "複勝50%まで": (c) => fukuOf(c) <= 0.5001, "複勝50%まで・三連系なし": (c) => fukuOf(c) <= 0.5001 && t3Of(c) === 0, "複勝30%まで": (c) => fukuOf(c) <= 0.3001 };
  const plan = (rows) => {
    const out = new Map(NAMES.map((n) => [n.join(" | "), new Map()]));
    for (const [un, uf] of Object.entries(UNIT)) for (const [u, l] of group(rows, uf)) {
      const base = BASEC[u.slice(0, 2)], full = l.filter((r) => r.v.every((x) => x != null)), boot = bootMeans(l);
      const roi = (c) => quant(boot.map((b) => c.reduce((t, [k, s]) => t + s * b[k], 0)), 0.25), need = roi(base);
      const good = l.length >= 150 ? C3.filter((c) => fukuOf(c) <= 0.5001 && roi(c) >= need - 1e-9) : [];
      const flat = Float64Array.from(full.flatMap((r) => r.v)), n = full.length;
      const big = good.map((c) => { let a = 0, b = 0, h = 0; for (let i = 0; i < n; i++) { let v = 0; for (const [k, s] of c) v += s * flat[i * K + k]; if (v > 0) h++; if (v >= 3 - 1e-4) a++; if (v >= 5 - 1e-4) b++; } return { c, h, 3: a, 5: b }; });
      for (const [nu, g, cap] of NAMES) if (nu === un) { let w = null; for (const x of big) if (okCap[cap](x.c) && (!w || x[g] > w[g] || (x[g] === w[g] && x.h > w.h))) w = x; out.get([nu, g, cap].join(" | ")).set(u, w ? w.c : base); }
    }
    return out;
  };
  const plans = F.map(([a]) => plan(NEW.filter((r) => r.date < a))), now = plan(NEW), old = OLD ? plan(OLD) : null;
  const base = tests.map((t) => t.map((r) => value(r, BASEC[r.area])));
  const show = (name, per, sel) => {
    const v = [], d = [], pf = [];
    per.forEach((l, i) => { const p = []; l.forEach((x, j) => { if (x == null || !sel(tests[i][j])) return; v.push(x); p.push(x); if (base[i][j] != null) d.push(x - base[i][j]); }); pf.push(Math.round(avg(p) * 100)); });
    const b = Array.from({ length: 300 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; });
    console.log(`${name} | ${met(v)} | ${pf.join("/")} | ${(avg(d) * 100).toFixed(1)}[${quant(b, 0.025).toFixed(1)}〜${quant(b, 0.975).toFixed(1)}]`);
  };
  for (const area of ["全体", "中央", "地方"]) {
    const sel = (r) => area === "全体" || r.area === area;
    console.log(`\n# 2. 回収率(引き直しの下から25%)を60:40以上に保ち、何倍以上戻る率を最高にするか(${area})。単位 | 何倍 | 条件 | ${HEAD} | 期間ごと | 60:40との差[95%]`);
    show("固定 60:40 | — | —", base, sel);
    for (const n of now.keys()) { const uf = UNIT[n.split(" | ")[0]]; show(n, tests.map((t, i) => t.map((r) => value(r, plans[i].get(n).get(uf(r)) || BASEC[r.area]))), sel); }
  }
  console.log("\n# 3. 選ばれた配分(期間を進めたとき → 今 ‖ 式の変更前)");
  for (const [n, m2] of now) if (!n.startsWith("18組")) for (const [u, c] of [...m2].sort()) console.log(`${n} | ${u}: ${plans.map((p) => (p.get(n).has(u) ? label(p.get(n).get(u)) : "—")).join(" / ")} → ${label(c)} ‖ ${old?.get(n).has(u) ? label(old.get(n).get(u)) : "—"}`);
  process.exit(0);
}

// ---- 本線を厚くし複勝を減らせるだけ減らす配分の試算(2026-12-31): 回収率(引き直しの下から25%)が 60:40 より T ポイントを超えて下がらない、いちばん小さい複勝の割合(10〜40%・5%刻み) ----
if (process.argv[4] === "mix") {
  const ix = (k) => KINDS.indexOf(k), avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN), MAIN = { 中央: ix("wide"), 地方: ix("tan") };
  const pair = (k, f) => [[k, 1 - f], [FUKU, f]], ds = NEW.map((r) => r.date), q = (p) => ds[Math.floor((ds.length - 1) * p)];
  const F = [[0.4, 0.55], [0.55, 0.7], [0.7, 0.85], [0.85, 1]].map(([a, b]) => [q(a), b === 1 ? "9999" : q(b)]);
  const tests = F.map(([a, b]) => NEW.filter((r) => r.date >= a && r.date < b)), GRID = [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4];
  const met = (v) => [avg(v), [...v].sort((a, b) => b - a).slice(10).reduce((a, b) => a + b, 0) / v.length, avg(v.map((x) => (x > 0 ? 1 : 0))), ...[1, 2, 3, 5, 10].map((t) => avg(v.map((x) => (x >= t - 1e-4 ? 1 : 0))))].map((x) => (x * 100).toFixed(1)).join(" | ");
  const UNIT = { "中央・地方": (r) => r.area, "自信度": (r) => `${r.area} 自信度${r.cell.split("×")[1]}`, "18組": (r) => r.cell }, TOL = [0, 0.5, 1, 1.5, 2, 3];
  const plan = (rows) => { const o = new Map(); for (const [un, uf] of Object.entries(UNIT)) for (const [u, l] of group(rows, uf)) { const k = MAIN[u.slice(0, 2)], boot = bootMeans(l), roi = (f) => quant(boot.map((b) => (1 - f) * b[k] + f * b[FUKU]), 0.25), b0 = roi(0.4); for (const t of TOL) { const n = `${un} | ${t}`; if (!o.has(n)) o.set(n, new Map()); o.get(n).set(u, l.length < 150 ? 0.4 : GRID.find((f) => roi(f) >= b0 - t / 100 - 1e-9)); } } return o; };
  const plans = F.map(([a]) => plan(NEW.filter((r) => r.date < a))), now = plan(NEW), old = OLD ? plan(OLD) : null;
  const base = tests.map((t) => t.map((r) => value(r, pair(MAIN[r.area], 0.4))));
  const show = (name, f, sel) => {
    const v = [], d = [], pf = [];
    tests.forEach((l, i) => { const p = []; l.forEach((r, j) => { if (!sel(r)) return; const x = value(r, pair(MAIN[r.area], f(r, i))); if (x == null) return; v.push(x); p.push(x); if (base[i][j] != null) d.push(x - base[i][j]); }); pf.push(Math.round(avg(p) * 100)); });
    const b = Array.from({ length: 300 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; });
    console.log(`${name} | ${met(v)} | ${pf.join("/")} | ${(avg(d) * 100).toFixed(1)}[${quant(b, 0.025).toFixed(1)}〜${quant(b, 0.975).toFixed(1)}]`);
  };
  for (const area of ["全体", "中央", "地方"]) {
    const sel = (r) => area === "全体" || r.area === area;
    console.log(`\n# 配分(${area})。単位 | 許す低下 | 回収率% | 上位10件を除く | 的中% | 予算以上 | 2倍以上 | 3倍以上 | 5倍以上 | 10倍以上 | 期間ごと | 60:40との差[95%]`);
    for (const f of [0.4, 0.3, 0.2, 0.1]) show(`固定 複勝${Math.round(f * 100)} | —`, () => f, sel);
    for (const n of now.keys()) { const uf = UNIT[n.split(" | ")[0]]; show(n, (r, i) => plans[i].get(n).get(uf(r)) ?? 0.4, sel); }
  }
  console.log("\n# 決まる複勝の割合%(期間を進めたとき → 今 ‖ 式の変更前)");
  for (const [n, m2] of now) console.log(`${n}: ${[...m2].sort().map(([u, f]) => `${u} ${plans.map((p) => Math.round((p.get(n).get(u) ?? 0.4) * 100)).join("/")}→${Math.round(f * 100)}‖${old ? Math.round((old.get(n).get(u) ?? 0.4) * 100) : "—"}`).join("、")}`);
  process.exit(0);
}

// ---- 複勝を使わない配分の試算(2026-12-31 ユーザー要望): 複勝以外の2つの組み合わせごとに、当たりやすい側(保険)の割合を「回収率(引き直しの下から25%)が最高の割合より T ポイントを超えて下がらない、いちばん小さい割合」にする(10〜90%・10%刻み) ----
if (process.argv[4] === "nofuku") {
  const ix = (k) => KINDS.indexOf(k), avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  const ds = NEW.map((r) => r.date), q = (p) => ds[Math.floor((ds.length - 1) * p)];
  const F = [[0.4, 0.55], [0.55, 0.7], [0.7, 0.85], [0.85, 1]].map(([a, b]) => [q(a), b === 1 ? "9999" : q(b)]);
  const tests = F.map(([a, b]) => NEW.filter((r) => r.date >= a && r.date < b)), trains = F.map(([a]) => NEW.filter((r) => r.date < a));
  const HEAD = "回収率% | 上位10件を除く | 的中% | 予算以上 | 2倍以上 | 3倍以上 | 5倍以上 | 10倍以上 | 期間ごと";
  const met = (v) => [avg(v), [...v].sort((a, b) => b - a).slice(10).reduce((a, b) => a + b, 0) / v.length, avg(v.map((x) => (x > 0 ? 1 : 0))), ...[1, 2, 3, 5, 10].map((t) => avg(v.map((x) => (x >= t - 1e-4 ? 1 : 0))))].map((x) => (x * 100).toFixed(1)).join(" | ");
  const GRID = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], TOL = [0, 0.5, 1], MIN = 150;
  const UN = { "中央・地方": (r) => r.area, "自信度": (r) => `${r.area} 自信度${r.cell.split("×")[1]}` };
  const ORDER = ["wide", "umarenPicks", "tan", "umaren", "trio", "umatan", "stPicks", "st3", "st"].map(ix); // 当たりやすい順(どちらを保険にするか)
  const mixOf = (a, b, f) => [[a, f], [b, 1 - f]];
  const fitUnits = (rows) => Object.fromEntries(Object.entries(UN).map(([n, f]) => [n, new Map([...group(rows, f)].map(([u, l]) => [u, { n: l.length, boot: bootMeans(l) }]))]));
  const tr = trains.map(fitUnits), nowF = fitUnits(NEW), oldF = OLD ? fitUnits(OLD) : null;
  const roiQ = (boot, c) => quant(boot.map((b) => c.reduce((t, [k, s]) => t + s * b[k], 0)), 0.25);
  const ratio = (fit, unit, u, a, b, t) => { const x = fit[unit].get(u); if (!x || x.n < MIN) return 0.5; const g = GRID.map((f) => roiQ(x.boot, mixOf(a, b, f))), top = Math.max(...g); return GRID.find((_, i) => g[i] >= top - t / 100 - 1e-9); };
  const run = (area, pick) => { const per = tests.map((l, i) => l.filter((r) => r.area === area).map((r) => value(r, pick(r, i))).filter((v) => v != null)); return { v: per.flat(), pf: per.map((l) => Math.round(avg(l) * 100)).join("/") }; };
  const line = (n, o) => console.log(`${n} | ${met(o.v)} | ${o.pf}`);
  // 前に出した案(複勝あり・自信度ごと・0.5ポイント)と、固定の比較
  const MAIN = { 中央: ix("wide"), 地方: ix("tan") }, FG = [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4];
  const fukuShare = (fit, r) => { const u = UN["自信度"](r), x = fit["自信度"].get(u), k = MAIN[r.area]; if (!x || x.n < MIN) return 0.4; const roi = (f) => roiQ(x.boot, mixOf(FUKU, k, f)), b0 = roi(0.4); return FG.find((f) => roi(f) >= b0 - 0.005 - 1e-9); };
  const totals = {};
  for (const area of ["中央", "地方"]) {
    console.log(`\n# ${area}。買い方 | ${HEAD}`);
    const memo = new Map(), fs = (r, i) => { const k = `${i}|${r.cell}`; if (!memo.has(k)) memo.set(k, fukuShare(tr[i], r)); return memo.get(k); };
    const prev = run(area, (r, i) => mixOf(FUKU, MAIN[area], fs(r, i)));
    line("前の案(複勝あり・自信度ごと)", prev); (totals["前の案(複勝あり)"] ||= []).push(...prev.v);
    for (const k of ORDER) line(`固定 ${KINDS[k]}100`, run(area, () => [[k, 1]]));
    for (let i = 0; i < ORDER.length; i++) for (let j = i + 1; j < ORDER.length; j++) {
      const a = ORDER[i], b = ORDER[j], nm = `${KINDS[a]}+${KINDS[b]}`;
      if (["stPicks", "st3", "st"].includes(KINDS[a])) continue;
      line(`${nm} 固定50:50`, run(area, () => mixOf(a, b, 0.5)));
      for (const unit of Object.keys(UN)) for (const t of TOL) {
        if (unit === "中央・地方" && t !== 0.5) continue;
        const m = new Map(), f = (r, p) => { const u = UN[unit](r), k = `${p}|${u}`; if (!m.has(k)) m.set(k, ratio(tr[p], unit, u, a, b, t)); return m.get(k); };
        const o = run(area, (r, p) => mixOf(a, b, f(r, p)));
        const us = [...nowF[unit].keys()].filter((u) => u.startsWith(area)).sort();
        line(`${nm} ${unit}・${t}`, o);
        if (t === 0.5) console.log(`   ${KINDS[a]}の割合: ${us.map((u) => `${u} ${tr.map((x) => Math.round(ratio(x, unit, u, a, b, t) * 100)).join("/")}→${Math.round(ratio(nowF, unit, u, a, b, t) * 100)}‖${oldF ? Math.round(ratio(oldF, unit, u, a, b, t) * 100) : "—"}`).join("、")}`);
        if (t === 0.5 && unit === "自信度") (totals[`${area}|${nm}`] = o.v);
      }
    }
  }
  // 中央・地方の組み合わせを合わせた全体
  console.log(`\n# 全体(自信度ごと・0.5ポイント)。中央 × 地方 | ${HEAD.replace(" | 期間ごと", "")}`);
  console.log(`前の案(複勝あり) | ${met(totals["前の案(複勝あり)"])}`);
  const J = Object.keys(totals).filter((k) => k.startsWith("中央|")), L = Object.keys(totals).filter((k) => k.startsWith("地方|")), roi = (k) => avg(totals[k]);
  for (const j of J.sort((x, y) => roi(y) - roi(x)).slice(0, 5)) for (const l of L.sort((x, y) => roi(y) - roi(x)).slice(0, 5)) console.log(`${j.slice(3)} × ${l.slice(3)} | ${met([...totals[j], ...totals[l]])}`);
  // 組み合わせも過去だけから選ぶ(引き直しの下から25%が最高の組み合わせ。割合は自信度ごと)
  console.log("\n# 組み合わせも過去だけから選んだとき");
  const sel = [], names = [];
  for (const area of ["中央", "地方"]) {
    const best2 = (fit) => { let w = null, ws = -Infinity; const x = fit["中央・地方"].get(area); for (let i = 0; i < ORDER.length; i++) for (let j = i + 1; j < ORDER.length; j++) { const s2 = Math.max(...GRID.map((f) => roiQ(x.boot, mixOf(ORDER[i], ORDER[j], f)))); if (s2 > ws) { ws = s2; w = [ORDER[i], ORDER[j]]; } } return w; };
    const bs = tr.map(best2), m = new Map(), f = (r, p) => { const u = UN["自信度"](r), k = `${p}|${u}`; if (!m.has(k)) m.set(k, ratio(tr[p], "自信度", u, bs[p][0], bs[p][1], 0.5)); return m.get(k); };
    const o = run(area, (r, p) => mixOf(bs[p][0], bs[p][1], f(r, p)));
    line(area, o); sel.push(...o.v); names.push(`${area}: ${bs.map((b) => b.map((k) => KINDS[k]).join("+")).join(" / ")} → 今 ${best2(nowF).map((k) => KINDS[k]).join("+")}${oldF ? ` ‖ ${best2(oldF).map((k) => KINDS[k]).join("+")}` : ""}`);
  }
  console.log(`全体 | ${met(sel)}\n${names.join("\n")}`);
  process.exit(0);
}

const dates = NEW.map((r) => r.date), at = (p) => dates[Math.floor((dates.length - 1) * p)];
const FOLDS = [[0.4, 0.55], [0.55, 0.7], [0.7, 0.85], [0.85, 1]].map(([a, b]) => [at(a), b === 1 ? "9999" : at(b)]);
console.log(`レース ${NEW.length}・${dates[0]}〜${dates[dates.length - 1]}・試す期間 ${FOLDS.map((f) => f.join("〜")).join(" / ")}`);
const fits = FOLDS.map(([a]) => fit(NEW.filter((r) => r.date < a)));
const tests = FOLDS.map(([a, b]) => NEW.filter((r) => r.date >= a && r.date < b));
const full = fit(NEW), fullOld = OLD ? fit(OLD) : null;
const names = Object.keys(full);
// 比べる土台: 1つの買い目を全レースで買う
const fixed = KINDS.map((k, i) => [`固定: ${k}`, [[i, 1]]]);
const perRace = new Map();
for (const n of [...names, ...fixed.map((f) => f[0])]) {
  const fx = fixed.find((f) => f[0] === n)?.[1];
  perRace.set(n, tests.map((t, i) => t.map((r) => { const c = fx || fits[i][n].get(r.cell); return c ? value(r, c) : null; })));
}
const stat = (n, sel) => {
  const per = perRace.get(n).map((l, i) => l.filter((v, j) => v != null && sel(tests[i][j])));
  const all = per.flat(), sum = all.reduce((a, b) => a + b, 0), top = [...all].sort((a, b) => b - a).slice(0, 10).reduce((a, b) => a + b, 0);
  return { roi: (sum / all.length) * 100, trim: ((sum - top) / all.length) * 100, hit: (all.filter((v) => v > 0).length / all.length) * 100, folds: per.map((l) => Math.round((l.reduce((a, b) => a + b, 0) / l.length) * 100)) };
};
const same = (A, B) => (n) => { let s = 0, t = 0; const N = group(NEW, (r) => r.cell); for (const [c, x] of B[n]) { const w = N.get(c)?.length || 0; if (!A[n].has(c)) continue; t += w; if (kindsKey(A[n].get(c)) === kindsKey(x)) s += w; } return t ? Math.round((s / t) * 100) : NaN; };
const BASE = "今の選び方|可", baseV = perRace.get(BASE);
const diffCI = (n, sel) => { // 今の選び方との回収率の差(同じレースどうし)の95%の幅
  const d = []; perRace.get(n).forEach((l, i) => l.forEach((v, j) => { if (v != null && baseV[i][j] != null && sel(tests[i][j])) d.push(v - baseV[i][j]); }));
  const b = []; for (let i = 0; i < 300; i++) { let s = 0; for (let j = 0; j < d.length; j++) s += d[Math.floor(rnd() * d.length)]; b.push((s / d.length) * 100); }
  return `${((d.reduce((a, x) => a + x, 0) / d.length) * 100).toFixed(1)}[${quant(b, 0.025).toFixed(1)}〜${quant(b, 0.975).toFixed(1)}]`;
};
for (const [label, sel] of [["全体", () => true], ["中央", (r) => r.area === "中央"], ["地方", (r) => r.area === "地方"]]) {
  console.log(`\n# ${label}(${tests.flat().filter(sel).length}レース。過去だけで選び、その後で買う×4期間)\n選び方|複勝 | 回収率% | 払戻上位10件を除く | 的中% | 期間ごとの回収率 | 今の選び方との差[95%]${label === "全体" ? " | 選択が同じ割合%: 期間が進んだとき・式が変わったとき" : ""}`);
  for (const n of perRace.keys()) {
    const s = stat(n, sel), fx = n.startsWith("固定");
    let line = `${n} | ${s.roi.toFixed(1)} | ${s.trim.toFixed(1)} | ${s.hit.toFixed(1)} | ${s.folds.join("/")} | ${diffCI(n, sel)}`;
    if (label === "全体" && !fx) line += ` | ${Math.round([0, 1, 2].reduce((t, i) => t + same(fits[i], fits[i + 1])(n), 0) / 3)}・${fullOld ? same(fullOld, full)(n) : "—"}`;
    console.log(line);
  }
}
console.log("\n# 全期間で選ぶと出るおすすめ(組ごと。回収率/的中率は全期間 = 選んだのと同じデータなので高めに出る)");
const show = names.filter((n) => !n.startsWith("単純") && !n.endsWith("|可") || n === BASE);
const N = group(NEW, (r) => r.cell);
for (const n of show) {
  console.log(`## ${n}`);
  for (const [cell, c] of [...full[n]].sort()) { const v = c ? N.get(cell).map((r) => value(r, c)).filter((x) => x != null) : []; console.log(`${cell} | ${N.get(cell).length} | ${txt(c)} | ${((v.reduce((a, b) => a + b, 0) / v.length) * 100).toFixed(0)}% / ${((v.filter((x) => x > 0).length / v.length) * 100).toFixed(0)}%`); }
}
