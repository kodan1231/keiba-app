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
