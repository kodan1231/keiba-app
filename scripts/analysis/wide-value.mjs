// 中央のワイドで期待値を上げられるかの試算(2026-12-31 ユーザー要望「中央はワイドでも期待値を上げる方法を検討してみて欲しい」)。
// 当たる見込み: 1着・2着・3着それぞれの式(条件付きロジット)から2頭とも3着内に入る見込みを出す。払戻の見込み: 過去の当たったワイドの払戻を、予想オッズから見た見込みと頭数で説明する式。
// 期待値 = 当たる見込み × 払戻の見込み。式も見送りの線も、確かめる期間より前のレースだけで作る。入力は bet-advice-diff.mjs rows … marks <日付> second の JSON。使い方: node wide-value.mjs <印.json>
import fs from "node:fs";
import { allocateAdviceBudget } from "../../public/bet-advice.js";
const ALL = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).filter((r) => !r.local).sort((a, b) => a.date.localeCompare(b.date));
let seed = 19;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const sum = (a) => a.reduce((x, y) => x + y, 0), avg = (a) => (a.length ? sum(a) / a.length : NaN), q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * p)]; };
const T0 = Date.now(), D = ALL[0].X[0].length, sec = () => ((Date.now() - T0) / 1000).toFixed(0);
const solve = (A, n) => { for (let c = 0; c < n; c++) for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c] / A[c][c]; if (f) for (let j = c; j <= n; j++) A[r][j] -= f * A[c][j]; } return A.map((r, i) => r[n] / r[i]); };
// k着を選ぶ式(上の着順の馬を除いた残りから)
const fit = (rows, k, ridge = 20) => {
  const data = []; for (const r of rows) { const o = [1, 2, 3].slice(0, k).map((f) => r.fin.indexOf(f)); if (o.some((i) => i < 0)) continue; const id = r.fin.map((_, i) => i).filter((i) => !o.slice(0, -1).includes(i)); if (id.length > 1) data.push({ X: id.map((i) => r.X[i]), c: id.indexOf(o[k - 1]) }); }
  let w = new Array(D).fill(0);
  for (let it = 0; it < 6; it++) {
    const g = w.map((x) => -ridge * x), H = Array.from({ length: D }, (_, a) => { const h = new Float64Array(D); h[a] = ridge; return h; });
    for (const { X, c } of data) {
      const s = X.map((x) => { let t = 0; for (let a = 0; a < D; a++) t += x[a] * w[a]; return t; }), m = Math.max(...s), e = s.map((x) => Math.exp(x - m)), Z = sum(e), mu = new Float64Array(D);
      for (let i = 0; i < X.length; i++) for (let a = 0; a < D; a++) mu[a] += (e[i] / Z) * X[i][a];
      for (let a = 0; a < D; a++) g[a] += X[c][a] - mu[a];
      for (let i = 0; i < X.length; i++) { const p = e[i] / Z, x = X[i]; for (let a = 0; a < D; a++) { const da = (x[a] - mu[a]) * p; if (da) { const h = H[a]; for (let b = a; b < D; b++) h[b] += da * (x[b] - mu[b]); } } }
    }
    const st = solve(H.map((h, a) => { const r = Array.from(h); for (let b = 0; b < a; b++) r[b] = H[b][a]; r.push(g[a]); return r; }), D);
    w = w.map((x, i) => x + st[i]); if (st.every((x) => Math.abs(x) < 1e-4)) break;
  }
  return w;
};
// 各着の強さ → 2頭とも3着内の見込み(n×n)
const pairProb = (e1, e2, e3) => {
  const n = e1.length, P = new Float64Array(n * n), Z1 = sum(e1), Z2 = sum(e2), Z3 = sum(e3), add = (a, b, v) => { P[a < b ? a * n + b : b * n + a] += v; };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (j !== i) { const a = ((e1[i] / Z1) * e2[j]) / (Z2 - e2[i]), z = Z3 - e3[i] - e3[j]; for (let k = 0; k < n; k++) if (k !== i && k !== j) { const v = (a * e3[k]) / z; add(i, j, v); add(i, k, v); add(j, k, v); } }
  return P;
};
const ex = (X, w) => { const s = X.map((x) => { let t = 0; for (let a = 0; a < D; a++) t += x[a] * w[a]; return t; }), m = Math.max(...s); return s.map((x) => Math.exp(x - m)); };
for (const r of ALL) { if (!r.train) { r.hn = r.h.map((x) => x[0]); r.od = r.h.map((x) => x[5]); r.wide = r.pay.wide || []; r.tan = Number((r.pay.tan || []).find((x) => Number(x.combo?.[0]) === r.p[0])?.rate) || 0; } r.ok = r.od?.every((x) => x > 0) && r.wide.length >= 1 && r.hn.length >= 5; }
const comb = (r) => r.wide.map((x) => [(x.combo || []).map((c) => r.hn.indexOf(Number(c))).sort((a, b) => a - b), Number(x.rate) || 0]).filter(([c, y]) => c.length === 2 && c[0] >= 0 && y > 0);
const feat = (m, n) => [1, Math.log(m + 1e-9), Math.log(m + 1e-9) ** 2 / 10, Math.log(n)];
for (const r of ALL) if (r.ok) { const mk = r.od.map((o) => 1 / o); r.M = pairProb(mk, mk, mk); r.W = comb(r); }
const payFit = (rows) => { const A = Array.from({ length: 4 }, () => new Array(5).fill(0)); let res = []; for (const r of rows) for (const [[a, b], y] of r.W) { const f = feat(r.M[a * r.hn.length + b], r.hn.length); for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) A[i][j] += f[i] * f[j]; A[i][4] += f[i] * Math.log(y); } } for (let i = 0; i < 4; i++) A[i][i] += 1e-6; const b = solve(A, 4); res = rows.flatMap((r) => r.W.map(([[a, c], y]) => y / Math.exp(sum(feat(r.M[a * r.hn.length + c], r.hn.length).map((x, i) => x * b[i]))))); return { b, k: avg(res) }; };
const tr = ALL.filter((r) => r.train), L = ALL.filter((r) => !r.train && r.ok), Q = [0, 1, 2, 3, 4].map((i) => Math.floor((L.length * i) / 4)), note = [];
for (let i = 0; i < 4; i++) {
  const past = [...tr, ...L.slice(0, Q[i])], w = [1, 2, 3].map((k) => fit(past, k)), pf = payFit(past.filter((r) => r.ok)); note.push(`${past.length}`);
  for (const r of L.slice(Q[i], Q[i + 1])) { const n = r.hn.length, P = pairProb(...w.map((x) => ex(r.X, x))); r.i = i; r.c = []; const win = new Map(r.W.map(([[a, b], y]) => [a * n + b, y])); for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) { const k = a * n + b, y = Math.max(100, Math.exp(sum(feat(r.M[k], n).map((x, j) => x * pf.b[j]))) * pf.k); r.c.push({ a: r.hn[a], b: r.hn[b], p: P[k], y, e: (P[k] * y) / 100, r: win.get(k) || 0 }); } }
}
console.log(`中央 ${L.length}レース(${L[0].date}〜${L.at(-1).date})。学習 ${note.join("/")}レース ${sec()}秒`);
// 見込みは合っているか
const C = L.flatMap((r) => r.c), dec = (key, list) => { const s = [...list].sort((a, b) => a[key] - b[key]); return [0, .5, .7, .8, .9, .95, .98, .99, .995].map((t, i, T) => { const g = s.slice(Math.floor(s.length * t), Math.floor(s.length * (T[i + 1] ?? 1))); return `${(t * 100).toFixed(1)}%〜(${g.length}組): 期待値の見込み ${(avg(g.map((x) => x.e)) * 100).toFixed(0)}%・実際の回収率 ${avg(g.map((x) => x.r)).toFixed(0)}%・当たる見込み ${(avg(g.map((x) => x.p)) * 100).toFixed(1)}%・実際 ${(avg(g.map((x) => +(x.r > 0))) * 100).toFixed(1)}%`; }); };
console.log("# 全組を期待値の低い順に並べた帯ごと"); dec("e", C).forEach((x) => console.log(x));
console.log("# 当たる見込み5%以上の組だけ"); dec("e", C.filter((x) => x.p >= 0.05)).forEach((x) => console.log(x));
console.log("# 払戻の見込みの帯ごと: 全組 | そのうち期待値が帯の上位10%"); for (const [lo, hi] of [[0, 300], [300, 600], [600, 1000], [1000, 2000], [2000, 4000], [4000, 1e9]]) { const g = C.filter((x) => x.y >= lo && x.y < hi), t = q(g.map((x) => x.e), 0.9), h = g.filter((x) => x.e >= t); console.log(`${lo}〜${hi === 1e9 ? "" : hi}円 (${g.length}組) 回収率 ${avg(g.map((x) => x.r)).toFixed(0)}% | (${h.length}組) ${avg(h.map((x) => x.r)).toFixed(0)}%`); }
// 買い方
const top = (k, key, f = () => true) => (r) => r.c.filter((x) => f(x, r)).sort((x, y) => y[key] - x[key]).slice(0, k), hon = (x, r) => x.a === r.p[0] || x.b === r.p[0], has = (l) => (x) => l.includes(x.a) && l.includes(x.b), ax = (h, l) => (r) => { const o = l(r).filter((x) => x !== h(r)).slice(0, 3); return r.c.filter((x) => (x.a === h(r) && o.includes(x.b)) || (x.b === h(r) && o.includes(x.a))); };
const ix = (r) => [...r.h].sort((a, b) => b[3] - a[3]).map((x) => x[0]);
const B = { "ワイド仮想1→仮想2〜4": ax((r) => r.v[0], (r) => r.v), "ワイド◎→印": ax((r) => r.p[0], (r) => r.p), "ワイド◎→仮想上位3": ax((r) => r.p[0], (r) => r.v), "ワイド◎→指数上位3": ax((r) => r.p[0], ix), "印4頭BOX": (r) => r.c.filter(has(r.p)), "仮想3頭BOX": (r) => r.c.filter(has(r.v.slice(0, 3))) };
for (const k of [1, 2, 3, 5]) { B[`当たる見込み順 ${k}点`] = top(k, "p"); for (const m of [0, 0.05, 0.1, 0.15]) B[`期待値順(見込み${m * 100}%以上) ${k}点`] = top(k, "e", (x) => x.p >= m); if (k <= 3) { B[`◎から見込み順 ${k}点`] = top(k, "p", hon); for (const m of [0, 0.05, 0.1]) B[`◎から期待値順(見込み${m * 100}%以上) ${k}点`] = top(k, "e", (x, r) => hon(x, r) && x.p >= m); } }
const val = (r, l) => (l.length ? sum(l.map((x) => x.r)) / (l.length * 100) : null);
const show = (n, rs, v) => { const ok = rs.map((r, j) => [r, v[j]]).filter((x) => x[1] != null), y = ok.map((x) => x[1]), d = ok.map(([r, x]) => x - r.tan / 100), bt = Array.from({ length: 200 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; }); console.log(`${n} | ${y.length} | ${(avg(y) * 100).toFixed(1)} | ${((sum([...y].sort((a, b) => b - a).slice(10)) / y.length) * 100).toFixed(1)} | ${(avg(y.map((x) => +(x > 0))) * 100).toFixed(1)} | ${[1, 3, 5].map((t) => (avg(y.map((x) => +(x >= t - 1e-6))) * 100).toFixed(1)).join(" | ")} | ${[0, 1, 2, 3].map((i) => Math.round(avg(ok.filter(([r]) => r.i === i).map((x) => x[1])) * 100)).join("/")} | ${(avg(ok.map(([r]) => r.tan)) || 0).toFixed(1)} | ${(avg(d) * 100).toFixed(1)}[${q(bt, 0.025).toFixed(1)}〜${q(bt, 0.975).toFixed(1)}]`); };
console.log("# 買い方 | レース | 回収率% | 上位10件を除く | 的中% | 予算以上% | 3倍以上% | 5倍以上% | 4期間 | 同じレースの単勝◎ | 単勝◎との差[95%]");
show("単勝◎", L, L.map((r) => r.tan / 100));
const VV = {}; for (const [n, f] of Object.entries(B)) { VV[n] = L.map((r) => val(r, f(r))); show(n, L, VV[n]); }
const names = Object.keys(B), cap = (n, i) => avg(L.map((r, j) => (r.i < i && VV[n][j] != null ? Math.min(VV[n][j], 10) : null)).filter((x) => x != null)), pk = [1, 2, 3].map((i) => [...names].sort((a, b) => cap(b, i) - cap(a, i))[0]);
console.log(`過去の期間だけで選んだ買い方: ${pk.join(" / ")}`); { const rs = L.filter((r) => r.i > 0); show("過去だけで選ぶ(期間2〜4)", rs, rs.map((r) => val(r, B[pk[r.i - 1]](r)))); }
console.log("# 見送り: 1番手の組の期待値の見込みが、前の期間の上位◯に入るレースだけ買う(期間2〜4)");
for (const [n, f] of [["期待値順(5%以上)1点", B["期待値順(見込み5%以上) 1点"]], ["期待値順(10%以上)1点", B["期待値順(見込み10%以上) 1点"]], ["◎から期待値順(5%以上)1点", B["◎から期待値順(見込み5%以上) 1点"]], ["期待値順(10%以上)3点", B["期待値順(見込み10%以上) 3点"]]]) for (const t of [0.5, 0.7, 0.9]) { const e = (r) => f(r)[0]?.e ?? 0, cut = [0, 1, 2, 3].map((i) => (i ? q(L.filter((r) => r.i < i).map(e), t) : 0)), rs = L.filter((r) => r.i > 0 && e(r) >= cut[r.i]); show(`${n} 上位${Math.round((1 - t) * 100)}%`, rs, rs.map((r) => val(r, f(r)))); }
console.log("# 4,000円を単勝◎と分ける(100円単位)");
for (const n of ["ワイド◎→仮想上位3", "期待値順(見込み5%以上) 1点", "期待値順(見込み10%以上) 1点", "期待値順(見込み10%以上) 2点", "期待値順(見込み10%以上) 3点", "◎から期待値順(見込み5%以上) 1点", "◎から期待値順(見込み10%以上) 2点"]) for (const s of [0.7, 0.5]) show(`単勝${s * 100}+${n}`, L, L.map((r) => { const l = B[n](r); if (!l.length) return r.tan / 100; const u = allocateAdviceBudget(4000, [{ points: 1, single: true }, { points: l.length, single: l.length === 1 }], [s, Math.round((1 - s) * 10) / 10]); return (r.tan * u[0] + sum(l.map((x) => x.r)) * u[1]) / 100 / (u[0] + u[1] * l.length); }));
console.log(`${sec()}秒`);
