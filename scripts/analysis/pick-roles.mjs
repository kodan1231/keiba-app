// 推奨馬を「単勝(◎)・相手・入れておきたい穴馬」の3つの役割で出すときの、相手と穴馬の選び方の試算(2026-12-31 ユーザー要望)。◎は変えない。
// 入力は bet-advice-diff.mjs rows … marks <日付> second の JSON(式などはその日付より前だけで作ったもの)。使い方: node pick-roles.mjs <印.json>
import fs from "node:fs";
const ALL = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).sort((a, b) => a.date.localeCompare(b.date));
let seed = 31;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const sum = (a) => a.reduce((x, y) => x + y, 0), avg = (a) => (a.length ? sum(a) / a.length : NaN), pc = (x) => (x * 100).toFixed(1);
const ci = (d) => { const bt = Array.from({ length: 300 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; }).sort((a, b) => a - b); return `${pc(avg(d))}[${bt[7].toFixed(1)}〜${bt[292].toFixed(1)}]`; };
const D = ALL[0].X[0].length, PACE = 0, TIME = 3; // PACE_FACTOR_KEYS の並び
// 3着内の式: 1着→2着→3着の順に、残りから選ばれる形(3段の条件付きロジット)。ニュートン法・リッジ20(second-place.mjs と同じ)
const fit = (rows) => {
  const data = [];
  for (const r of rows) { let id = r.fin.map((_, i) => i); for (const k of [1, 2, 3]) { const c = id.find((i) => r.fin[i] === k); if (c == null || id.length < 2) break; data.push([id.map((i) => r.X[i]), id.indexOf(c)]); id = id.filter((i) => i !== c); } }
  let w = new Float64Array(D);
  for (let it = 0; it < 6; it++) {
    const g = Float64Array.from(w, (x) => -20 * x), H = Array.from({ length: D }, (_, a) => { const h = new Float64Array(D); h[a] = 20; return h; });
    for (const [X, c] of data) {
      const s = X.map((x) => { let t = 0; for (let a = 0; a < D; a++) t += x[a] * w[a]; return t; }), m = Math.max(...s), e = s.map((x) => Math.exp(x - m)), Z = sum(e), mu = new Float64Array(D);
      X.forEach((x, i) => { for (let a = 0; a < D; a++) mu[a] += (e[i] / Z) * x[a]; });
      for (let a = 0; a < D; a++) g[a] += X[c][a] - mu[a];
      X.forEach((x, i) => { const p = e[i] / Z; for (let a = 0; a < D; a++) { const da = (x[a] - mu[a]) * p; if (da) for (let b = a; b < D; b++) H[a][b] += da * (x[b] - mu[b]); } });
    }
    const A = H.map((h, a) => { const r = Array.from(h); for (let b = 0; b < a; b++) r[b] = H[b][a]; r.push(g[a]); return r; });
    for (let c = 0; c < D; c++) for (let r = 0; r < D; r++) if (r !== c) { const f = A[r][c] / A[c][c]; if (f) for (let j = c; j <= D; j++) A[r][j] -= f * A[c][j]; }
    w = w.map((x, i) => x + A[i][D] / A[i][i]);
  }
  return w;
};
const rate = (r, bet, c) => { const k = [...c].sort((x, y) => x - y).join("-"); return Number((r.pay[bet] || []).find((x) => (x.combo || []).map(Number).sort((a, b) => a - b).join("-") === k)?.rate) || 0; };
const top = (l, f) => l.reduce((b, x) => (b == null || f(x) > f(b) ? x : b), null);
for (const area of ["中央", "地方"]) {
  const A = ALL.filter((r) => r.local === (area === "地方")), w = fit(A.filter((r) => r.train)), T0 = A.filter((r) => !r.train && r.pay.tan?.length && r.pay.fuku?.length && r.pay.wide?.length && r.h.length >= 8);
  const R = T0.map((r) => {
    const hs = r.h.map((x, i) => ({ hn: x[0], fin: Number(x[1]) || 99, tot: x[3], pr: x[4] ?? 99, odds: x[5], ax: r.ap[i][0], pa: r.ap[i][1], pace: Number(r.f[i]?.[PACE] ?? -1), time: r.f[i]?.[TIME], v: r.v.indexOf(x[0]) + 1, s: r.X[i].reduce((t, y, a) => t + y * w[a], 0), pop: r.pop[x[0]] || 99 }));
    const by = new Map(hs.map((h) => [h.hn, h])), hon = by.get(r.p[0]);
    return { r, hs, hon, cur: r.p.map((n) => by.get(n)) };
  }).filter((x) => x.hon && x.cur.every(Boolean));
  const stat = (name, pick, ref) => {
    const v = [], d = [];
    let none = 0;
    for (const x of R) {
      const h = pick(x); if (!h) { none++; continue; }
      v.push({ t3: +(h.fin <= 3), t2: +(h.fin <= 2), w: +(h.fin === 1), beat: +(h.fin < x.hon.fin), s: x.hon.fin === 1 ? +(h.fin === 2) : null, l3: x.hon.fin !== 1 ? +(h.fin <= 3) : null, both: +(h.fin <= 3 && x.hon.fin <= 3), pop: h.pop, tan: rate(x.r, "tan", [h.hn]) / 100, fuku: rate(x.r, "fuku", [h.hn]) / 100, wide: rate(x.r, "wide", [x.hon.hn, h.hn]) / 100 });
      if (ref) { const o = ref(x); if (o) d.push(+(h.fin <= 3) - +(o.fin <= 3)); }
    }
    const c = (k) => pc(avg(v.map((y) => y[k]).filter((y) => y != null))), f = v.map((y) => y.fuku), q = [0, 1, 2, 3].map((i) => Math.round(avg(v.slice(Math.floor((v.length * i) / 4), Math.floor((v.length * (i + 1)) / 4)).map((y) => y.t3)) * 100));
    console.log(`${name} | ${none ? `なし${none}` : ""} | ${c("t3")} | ${c("t2")} | ${c("w")} | ${c("beat")} | ${c("s")} | ${c("l3")} | ${c("both")} | ${avg(v.map((y) => y.pop)).toFixed(1)} | ${pc(avg(v.map((y) => +(y.pop >= 6))))} | ${c("tan")} | ${c("fuku")}(除${pc(sum([...f].sort((a, b) => b - a).slice(10)) / f.length)}) | ${c("wide")} | ${q.join("/")} | ${ref ? ci(d) : "基準"}`);
  };
  console.log(`\n##### ${area} ${R.length}レース(8頭以上)\n# 選び方 | 該当なし | 3着内 | 2着内 | 1着 | ◎より先着 | ◎1着のとき2着 | ◎が負けたとき3着内 | ◎と両方3着内 | 平均人気 | 6番人気以下 | 単勝回収 | 複勝回収 | ◎とのワイド回収 | 3着内の4期間 | 3着内の差`);
  const oth = (x) => x.hs.filter((h) => h !== x.hon);
  console.log("## 今の印"); ["◎総合", "〇爆走", "△安定", "★展開"].forEach((n, i) => stat(n, (x) => x.cur[i]));
  console.log("## 相手(◎以外から1頭)。差は今の〇と");
  const O = { "合計(軸+相手)2位": (h) => h.tot, "相手指数1位(今の〇)": (h) => h.pa, "軸指数1位": (h) => h.ax, "仮想着順の最上位": (h) => -h.v, "予想人気の最上位": (h) => -h.pr, "3着内の式1位": (h) => h.s };
  for (const [n, f] of Object.entries(O)) stat(n, (x) => top(oth(x), f), (x) => x.cur[1]);
  const mateOf = (x) => top(oth(x), O["仮想着順の最上位"]);
  console.log("## 穴馬(◎と相手〈仮想着順の最上位〉以外で、予想人気が線以下)。差は今の★と");
  const timeOk = (h) => h.time == null || h.time >= 40;
  for (const k of [5, 6, 7, 8]) {
    const pool = (x) => { const m = mateOf(x); return x.hs.filter((h) => h !== x.hon && h !== m && h.pr >= k); };
    const n = (f) => (x) => top(pool(x), f);
    console.log(`- 予想${k}番人気以下。適当に選ぶ 3着内 ${pc(avg(R.map((x) => { const p = pool(x); return p.length ? avg(p.map((h) => +(h.fin <= 3))) : null; }).filter((y) => y != null)))}`);
    for (const [name, f] of Object.entries({ 展開の点: (h) => h.pace + h.tot / 1e4, "展開の点(補正タイム40以上)": (h) => (timeOk(h) ? 1e3 : 0) + h.pace + h.tot / 1e4, 相手指数: (h) => h.pa, 仮想着順: (h) => -h.v, "3着内の式": (h) => h.s })) stat(`  ${name}`, n(f), (x) => x.cur[3]);
    // 展開の点が上位3分の1(出走馬の中)の馬に限り、3着内の式の最上位
    stat("  展開上位3分の1の中で3着内の式", (x) => { const c = [...x.hs].sort((a, b) => b.pace - a.pace)[Math.floor(x.hs.length / 3) - 1].pace; return top(pool(x).filter((h) => h.pace >= c), (h) => h.s); }, (x) => x.cur[3]);
    stat("  展開上位3分の1の中で仮想着順", (x) => { const c = [...x.hs].sort((a, b) => b.pace - a.pace)[Math.floor(x.hs.length / 3) - 1].pace; return top(pool(x).filter((h) => h.pace >= c), (h) => -h.v); }, (x) => x.cur[3]);
  }
}
