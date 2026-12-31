// 中央の「もう一本の軸」と三連系の試算し直し(2026-12-31 ユーザー要望「中央について単勝だけではなくもう一本軸が欲しい。三連系についても条件が変わったので試算し直してみて欲しい」)。
// 軸は◎、1レース4,000円、単勝◎と分けて買う。当たる見込みは1着・2着・3着の式(wide-value.mjs と同じ)、払戻の見込みは過去の当たった払戻を予想オッズから説明する式。
// 式も買い方の選択も、確かめる期間より前のレースだけで作る。入力は bet-advice-diff.mjs rows … marks <日付> second の JSON。使い方: node second-pillar.mjs <印.json>
import fs from "node:fs";
const ALL = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).filter((r) => !r.local).sort((a, b) => a.date.localeCompare(b.date)), YEN = 4000;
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
const ex = (X, w) => { const s = X.map((x) => { let t = 0; for (let a = 0; a < D; a++) t += x[a] * w[a]; return t; }), m = Math.max(...s); return s.map((x) => Math.exp(x - m)); };
const TY = ["umatan", "wide", "sanrenpuku", "sanrentan"], ORD = new Set(["umatan", "sanrentan"]), N = 20;
const key = (t, c) => (ORD.has(t) ? c : [...c].sort((a, b) => a - b)).reduce((s, x) => s * N + x, 0);
// 各着の強さ → 券種ごとの組の見込み(組は馬の並び順の番号)
const probs = (e1, e2, e3) => {
  const n = e1.length, Z1 = sum(e1), Z2 = sum(e2), Z3 = sum(e3), o = Object.fromEntries(TY.map((t) => [t, new Map()])), add = (m, k, v) => m.set(k, (m.get(k) || 0) + v), P = new Float64Array(n * n), T = new Float64Array(N ** 3);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (j !== i) { const a = ((e1[i] / Z1) * e2[j]) / (Z2 - e2[i]), z = Z3 - e3[i] - e3[j]; o.umatan.set(i * N + j, a); for (let k = 0; k < n; k++) if (k !== i && k !== j) { const v = (a * e3[k]) / z; o.sanrentan.set((i * N + j) * N + k, v); const lo = Math.min(i, j, k), hi = Math.max(i, j, k), mi = i + j + k - lo - hi; T[(lo * N + mi) * N + hi] += v; P[Math.min(i, j) * n + Math.max(i, j)] += v; P[Math.min(i, k) * n + Math.max(i, k)] += v; P[Math.min(j, k) * n + Math.max(j, k)] += v; } }
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) { add(o.wide, a * N + b, P[a * n + b]); for (let c = b + 1; c < n; c++) o.sanrenpuku.set((a * N + b) * N + c, T[(a * N + b) * N + c]); }
  return o;
};
for (const r of ALL) {
  if (!r.train) { r.hn = r.h.map((x) => x[0]); r.od = r.h.map((x) => x[5]); r.tan = Number((r.pay.tan || []).find((x) => Number(x.combo?.[0]) === r.p[0])?.rate) || 0; for (const t of TY) r[t] = r.pay[t] || []; }
  r.ok = r.od?.every((x) => x > 0) && r.hn.length >= 6 && r.hn.length < N && r.sanrenpuku?.length > 0 && r.sanrentan?.length > 0;
  if (!r.ok) continue;
  r.W = {}; for (const t of TY) r.W[t] = (r[t] || []).map((x) => [(x.combo || []).map((c) => r.hn.indexOf(Number(c))), Number(x.rate) || 0]).filter(([c, y]) => c.length >= 2 && c.every((i) => i >= 0) && y > 0).map(([c, y]) => [key(t, c), y]);
  const mk = r.od.map((o) => 1 / o), M = probs(mk, mk, mk); r.Mw = Object.fromEntries(TY.map((t) => [t, r.W[t].map(([k]) => M[t].get(k))]));
}
const feat = (m, n) => [1, Math.log(m + 1e-9), Math.log(m + 1e-9) ** 2 / 10, Math.log(n)];
const payFit = (rows, t) => { const A = Array.from({ length: 4 }, () => new Array(5).fill(0)), d = rows.flatMap((r) => r.W[t].map(([, y], i) => [feat(r.Mw[t][i], r.hn.length), y])); if (d.length < 50) return null; for (const [f, y] of d) for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) A[i][j] += f[i] * f[j]; A[i][4] += f[i] * Math.log(y); } for (let i = 0; i < 4; i++) A[i][i] += 1e-6; const b = solve(A, 4); return { b, k: avg(d.map(([f, y]) => y / Math.exp(sum(f.map((x, i) => x * b[i]))))) }; };
const tr = ALL.filter((r) => r.train), L = ALL.filter((r) => !r.train && r.ok), Q = [0, 1, 2, 3, 4].map((i) => Math.floor((L.length * i) / 4));
const pairs = (l) => l.flatMap((a, i) => l.slice(i + 1).map((b) => [a, b])), trios = (l) => l.flatMap((a, i) => pairs(l.slice(i + 1)).map((c) => [a, ...c]));
const cal = Object.fromEntries(TY.map((t) => [t, []]));
for (let i = 0; i < 4; i++) {
  const past = [...tr, ...L.slice(0, Q[i])], w = [1, 2, 3].map((k) => fit(past, k)), okp = past.filter((r) => r.ok), pf = Object.fromEntries(TY.map((t) => [t, payFit(okp, t)]));
  for (const r of L.slice(Q[i], Q[i + 1])) {
    const n = r.hn.length, P = probs(...w.map((x) => ex(r.X, x))), id = (h) => r.hn.indexOf(h), h = id(r.p[0]), v = r.v.map(id).filter((x) => x !== h), p = r.p.slice(1, 4).map(id), ix = [...r.h].sort((a, b) => b[3] - a[3]).map((x) => id(x[0])).filter((x) => x !== h), all = r.v.map(id), B = {};
    const mk = r.od.map((o) => 1 / o), M = probs(mk, mk, mk);
    r.i = i; const win = Object.fromEntries(TY.map((t) => [t, new Map(r.W[t])]));
    const put = (name, t, ks) => { if (ks.length) B[name] = [ks.length, sum(ks.map((k) => win[t].get(k) || 0))]; }, K = (t, cs) => [...new Set(cs.map((c) => key(t, c)))];
    put("馬単 ◎→仮想上位3", "umatan", K("umatan", v.slice(0, 3).map((x) => [h, x])));
    put("馬単 ◎→仮想上位5", "umatan", K("umatan", v.slice(0, 5).map((x) => [h, x])));
    put("ワイド ◎→仮想上位3", "wide", K("wide", v.slice(0, 3).map((x) => [h, x])));
    for (const [nm, l] of [["印3", p], ["仮想3", v.slice(0, 3)], ["仮想4", v.slice(0, 4)], ["仮想5", v.slice(0, 5)], ["指数3", ix.slice(0, 3)], ["指数5", ix.slice(0, 5)]]) { put(`三連複 ◎1頭軸→${nm}`, "sanrenpuku", K("sanrenpuku", pairs(l).map((c) => [h, ...c]))); if (l.length <= 4) put(`三連単 ◎1着→${nm}`, "sanrentan", K("sanrentan", pairs(l).flatMap(([a, b]) => [[h, a, b], [h, b, a]]))); }
    for (const k of [3, 5, 7]) put(`三連複 ◎+仮想最上位の2頭軸→仮想${k}`, "sanrenpuku", K("sanrenpuku", v.slice(1, k + 1).map((x) => [h, v[0], x])));
    put("三連単 ◎1着→仮想2頭→仮想5", "sanrentan", K("sanrentan", v.slice(0, 2).flatMap((a) => v.slice(0, 5).filter((b) => b !== a).map((b) => [h, a, b]))));
    put("三連単 ◎1・2着⇔仮想最上位→仮想3", "sanrentan", K("sanrentan", v.slice(1, 4).flatMap((b) => [[h, v[0], b], [v[0], h, b]])));
    put("三連複 仮想3頭1点", "sanrenpuku", K("sanrenpuku", [all.slice(0, 3)])); put("三連複 仮想4頭BOX", "sanrenpuku", K("sanrenpuku", trios(all.slice(0, 4)))); put("三連複 仮想5頭BOX", "sanrenpuku", K("sanrenpuku", trios(all.slice(0, 5)))); put("三連複 印4頭BOX", "sanrenpuku", K("sanrenpuku", trios([h, ...p])));
    r.E = {};
    for (const [t, jp, ms, ks] of [["wide", "ワイド", [0.1], [1, 3]], ["umatan", "馬単", [0.01, 0.03], [3, 5]], ["sanrenpuku", "三連複", [0.005, 0.01, 0.02], [1, 3, 5, 10]], ["sanrentan", "三連単", [0.001, 0.003, 0.005], [3, 6, 12]]]) {
      if (!pf[t]) continue;
      const len = t.startsWith("sanren") ? 3 : 2, inH = (k) => { if (ORD.has(t)) return Math.floor(k / N ** (len - 1)) === h; for (let j = 0, x = k; j < len; j++, x = Math.floor(x / N)) if (x % N === h) return true; return false; };
      const l = [...P[t]].map(([k, q0]) => { const y = Math.max(100, Math.exp(sum(feat(M[t].get(k), n).map((x, j) => x * pf[t].b[j]))) * pf[t].k); return { k, p: q0, e: (q0 * y) / 100, h: inH(k) }; }), H = ORD.has(t) ? "◎1着" : "◎入り";
      for (const x of l) if (x.p >= ms[0]) cal[t].push([x.e, x.p, win[t].get(x.k) || 0]);
      const byP = [...l].sort((a, b) => b.p - a.p), byE = [...l].sort((a, b) => b.e - a.e), hp = byP.filter((x) => x.h);
      for (const k of ks) { put(`${jp} 見込み順 ${k}点`, t, byP.slice(0, k).map((x) => x.k)); put(`${jp} ${H}・見込み順 ${k}点`, t, hp.slice(0, k).map((x) => x.k)); for (const m of ms) { put(`${jp} 期待値順(${m * 100}%以上) ${k}点`, t, byE.filter((x) => x.p >= m).slice(0, k).map((x) => x.k)); const he = byE.filter((x) => x.h && x.p >= m).slice(0, k); put(`${jp} ${H}・期待値順(${m * 100}%以上) ${k}点`, t, he.map((x) => x.k)); r.E[`${jp} ${H}・期待値順(${m * 100}%以上) ${k}点`] = he.length ? avg(he.map((x) => x.e)) : 0; } }
    }
    r.B = B;
  }
}
console.log(`中央 ${L.length}レース(${L[0].date}〜${L.at(-1).date}) ${sec()}秒`);
for (const t of TY) { const s = cal[t].sort((a, b) => a[0] - b[0]); console.log(`# ${t} 期待値の帯ごと(見込みが一番低い線以上の組): ${[0, 0.5, 0.8, 0.9, 0.95, 0.99].map((a, i, T) => { const g = s.slice(Math.floor(s.length * a), Math.floor(s.length * (T[i + 1] ?? 1))); return `上位${Math.round((1 - a) * 100)}%〜 見込み${(avg(g.map((x) => x[0])) * 100).toFixed(0)}→実際${avg(g.map((x) => x[2])).toFixed(0)}%(当たる ${(avg(g.map((x) => x[1])) * 100).toFixed(1)}→${(avg(g.map((x) => +(x[2] > 0))) * 100).toFixed(1)}%)`; }).join(" / ")}`); }
// 単勝◎に s、残りを買い目へ(100円単位・余りは単勝へ)。点数が多くて1点100円に届かなければ、入るだけの額まで単勝を減らす
const buy = (r, name, s) => { const b = name && r.B[name]; if (!b) return s === 0 ? null : r.tan / 100; const u = Math.max(100, Math.floor((YEN * (1 - s)) / b[0] / 100) * 100), left = s === 0 ? 0 : YEN - u * b[0]; if (left < 0) return null; return (r.tan * left + b[1] * u) / 100 / (left + u * b[0]); };
const names = [...new Set(L.flatMap((r) => Object.keys(r.B)))];
const show = (n, rs, v) => { const o = rs.map((r, j) => [r, v[j]]).filter((x) => x[1] != null), y = o.map((x) => x[1]); if (!y.length) return; const d = o.map(([r, x]) => x - r.tan / 100), bt = Array.from({ length: 150 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; }); let run = 0, worst = 0; for (const x of y) { run = x > 0 ? 0 : run + 1; worst = Math.max(worst, run); } console.log(`${n} | ${y.length} | ${(avg(y) * 100).toFixed(1)} | ${((sum([...y].sort((a, b) => b - a).slice(10)) / y.length) * 100).toFixed(1)} | ${(avg(y.map((x) => +(x > 0))) * 100).toFixed(1)} | ${[1, 3, 5, 10].map((t) => (avg(y.map((x) => +(x >= t - 1e-6))) * 100).toFixed(1)).join(" | ")} | ${[0, 1, 2, 3].map((i) => { const g = o.filter(([r]) => r.i === i).map((x) => x[1]); return g.length ? Math.round(avg(g) * 100) : "-"; }).join("/")} | ${worst} | ${(avg(d) * 100).toFixed(1)}[${q(bt, 0.025).toFixed(1)}〜${q(bt, 0.975).toFixed(1)}]`); };
const run = (n, s, rs = L) => rs.map((r) => buy(r, n, s)), ORDER = ["ワイド", "馬単", "三連複", "三連単"];
const capd = (n, s, f) => { const v = L.filter(f).map((r) => buy(r, n, s)).filter((x) => x != null); return v.length ? avg(v.map((x) => Math.min(x, 10))) : -1; };
console.log(`# 列: 買い方 | レース | 回収率% | 上位10件を除く | 的中% | 予算以上% | 3倍以上% | 5倍以上% | 10倍以上% | 4期間 | 最長の連敗 | 単勝◎との差[95%]`);
show("単勝◎", L, L.map((r) => r.tan / 100));
for (const t of ORDER) { const ns = names.filter((n) => n.startsWith(t)); console.log(`## ${t} だけ(全${ns.length}通りを回収率の順)`); const rk = ns.map((n) => [n, run(n, 0)]).sort((a, b) => avg(b[1].filter((x) => x != null)) - avg(a[1].filter((x) => x != null))); (t.startsWith("三連") ? rk : rk.slice(0, 6)).forEach(([n, v]) => show(n, L, v)); }
for (const s of [0.8, 0.7, 0.5]) for (const t of ORDER) { console.log(`## 単勝◎${s * 100}% + ${t}(10倍で頭打ちにした回収率の上位6)`); names.filter((n) => n.startsWith(t)).map((n) => [n, capd(n, s, () => true)]).sort((a, b) => b[1] - a[1]).slice(0, 6).forEach(([n]) => show(n, L, run(n, s))); }
console.log("## 過去の期間だけで選ぶ(期間2〜4)"); const L2 = L.filter((r) => r.i > 0); show("単勝◎", L2, L2.map((r) => r.tan / 100));
for (const t of [...ORDER, "全部"]) for (const s of [0.7, 0]) { const ns = names.filter((n) => t === "全部" || n.startsWith(t)), pk = [1, 2, 3].map((i) => ns.map((n) => [n, capd(n, s, (r) => r.i < i)]).sort((a, b) => b[1] - a[1])[0][0]); show(`${t} 単勝${s * 100}% ← ${pk.join(" / ")}`, L2, L2.map((r) => buy(r, pk[r.i - 1], s))); }
console.log("## 三連系の期待値が高いレースだけ足し、ほかは単勝◎だけ(期間2〜4。線は前の期間の分布)");
for (const n of ["三連複 ◎入り・期待値順(1%以上) 3点", "三連複 ◎入り・期待値順(1%以上) 5点", "三連単 ◎1着・期待値順(0.3%以上) 6点"]) for (const t of [0.5, 0.8]) { const cut = [0, 1, 2, 3].map((i) => (i ? q(L.filter((r) => r.i < i).map((r) => r.E[n] || 0), t) : 0)), on = (r) => (r.E[n] || 0) >= cut[r.i], a = L2.filter(on); show(`${n} 上位${Math.round((1 - t) * 100)}%のレースで三連系だけ`, a, run(n, 0, a)); show(`同・全レース(該当は単勝70+三連系30)`, L2, L2.map((r) => (on(r) ? buy(r, n, 0.7) : r.tan / 100))); }
console.log(`${sec()}秒`);
