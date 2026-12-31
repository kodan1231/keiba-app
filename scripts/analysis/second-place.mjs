// ◎が勝ったときの2着を当てる割合を上げられるかの試算(2026-12-31 ユーザー質問「2着を当てる確率を上げる検討方法はない？」)。
// 2着専用の式: 勝ち馬を除いた残りから2着を選ぶ形(条件付きロジット)。中央・地方で別々に、確かめる期間より前のレースだけで作る。
// 入力は bet-advice-diff.mjs rows … marks <日付> second の JSON。使い方: node second-place.mjs <印.json>
import fs from "node:fs";
import { allocateAdviceBudget } from "../../public/bet-advice.js";
const ALL = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).sort((a, b) => a.date.localeCompare(b.date));
let seed = 17;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const sum = (a) => a.reduce((x, y) => x + y, 0), avg = (a) => (a.length ? sum(a) / a.length : NaN), q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * p)]; };
const ci = (d, B = 400) => { const bt = Array.from({ length: B }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; }); return `${(avg(d) * 100).toFixed(1)}[${q(bt, 0.025).toFixed(1)}〜${q(bt, 0.975).toFixed(1)}]`; };
const T0 = Date.now(), D = ALL[0].X[0].length;
// 2着を選ぶ式(ニュートン法・リッジ)
const fit = (rows, ridge = 20) => {
  const data = rows.map((r) => { const w = r.fin.indexOf(1), c = r.fin.indexOf(2); if (w < 0 || c < 0) return null; const id = r.fin.map((_, i) => i).filter((i) => i !== w); return { X: id.map((i) => r.X[i]), c: id.indexOf(c) }; }).filter((x) => x && x.X.length > 1);
  let w = new Array(D).fill(0);
  for (let it = 0; it < 8; it++) {
    const g = w.map((x) => -ridge * x), H = Array.from({ length: D }, (_, a) => { const h = new Float64Array(D); h[a] = ridge; return h; });
    for (const { X, c } of data) {
      const s = X.map((x) => { let t = 0; for (let a = 0; a < D; a++) t += x[a] * w[a]; return t; }), m = Math.max(...s), e = s.map((x) => Math.exp(x - m)), Z = sum(e), mu = new Float64Array(D);
      X.forEach((x, i) => { for (let a = 0; a < D; a++) mu[a] += (e[i] / Z) * x[a]; });
      for (let a = 0; a < D; a++) g[a] += X[c][a] - mu[a];
      X.forEach((x, i) => { const p = e[i] / Z; for (let a = 0; a < D; a++) { const da = (x[a] - mu[a]) * p; if (da) for (let b = a; b < D; b++) H[a][b] += da * (x[b] - mu[b]); } });
    }
    const A = H.map((h, a) => { const r = Array.from(h); for (let b = 0; b < a; b++) r[b] = H[b][a]; r.push(g[a]); return r; });
    for (let c = 0; c < D; c++) for (let r = 0; r < D; r++) if (r !== c) { const f = A[r][c] / A[c][c]; if (f) for (let j = c; j <= D; j++) A[r][j] -= f * A[c][j]; }
    const st = A.map((r, i) => r[D] / r[i]); w = w.map((x, i) => x + st[i]);
    if (st.every((x) => Math.abs(x) < 1e-5)) break;
  }
  return { w, n: data.length };
};
const rate = (r, bet, c) => { const k = c.join("-"); return Number((r.pay[bet] || []).find((x) => (x.combo || []).map(Number).join("-") === k)?.rate) || 0; };
for (const area of ["中央", "地方"]) {
  const A = ALL.filter((r) => r.local === (area === "地方")), tr0 = A.filter((r) => r.train), l = A.filter((r) => !r.train && r.pay.tan?.length && r.pay.umatan?.length && r.h.every((x) => x[0] > 0 && x[5] > 0)), Q = [0, 1, 2, 3, 4].map((i) => Math.floor((l.length * i) / 4));
  const rows = [], ns = [];
  for (let i = 0; i < 4; i++) {
    const { w, n } = fit([...tr0, ...l.slice(0, Q[i])]); ns.push(n);
    for (const r of l.slice(Q[i], Q[i + 1])) {
      const hon = r.p[0], id = r.h.map((_, j) => j).filter((j) => r.h[j][0] !== hon), s = id.map((j) => { let t = 0; for (let a = 0; a < D; a++) t += r.X[j][a] * w[a]; return t; }), m = Math.max(...s), e = s.map((x) => Math.exp(x - m)), Z = sum(e), z = sum(id.map((j) => 1 / r.h[j][5]));
      const c = id.map((j, k) => ({ hn: r.h[j][0], p: e[k] / Z, ix: r.h[j][3], v: r.v.indexOf(r.h[j][0]), mk: 1 / r.h[j][5] / z, pop: r.pop[r.h[j][0]] || 99, um: rate(r, "umatan", [hon, r.h[j][0]]) })), tan = rate(r, "tan", [hon]);
      rows.push({ i, c, tan, n: r.h.length });
    }
  }
  const by = (f) => (x) => [...x.c].sort((a, b) => f(b) - f(a));
  const O = { 指数上位: by((h) => h.ix), 仮想上位: by((h) => -h.v), "2着専用の式": by((h) => h.p), "2着専用+割安0.3": by((h) => Math.log(h.p) - 0.3 * Math.log(h.mk)), "2着専用+割安0.6": by((h) => Math.log(h.p) - 0.6 * Math.log(h.mk)), "参考 実際の人気順": by((h) => -h.pop) };
  const won = rows.filter((x) => x.tan > 0);
  const hit = (x, o, k) => +o(x).slice(0, k).some((h) => h.um > 0), ret = (x, o, k) => { const p = o(x).slice(0, k); return sum(p.map((h) => h.um)) / (p.length * 100); };
  const line = (name, R, o, k) => { const v = R.map((x) => ret(x, o, k)), w = R.filter((x) => x.tan > 0), t = R.map((x) => x.tan / 100), h = v.filter((x) => x > 0); console.log(`${name} ${k}頭 | ${(avg(w.map((x) => hit(x, o, k))) * 100).toFixed(1)} | ${avg(h).toFixed(2)} | ${(avg(v) * 100).toFixed(1)} | ${((sum([...v].sort((a, b) => b - a).slice(10)) / v.length) * 100).toFixed(1)} | ${[0, 1, 2, 3].map((i) => Math.round(avg(R.map((x, j) => (x.i === i ? v[j] : null)).filter((x) => x != null)) * 100)).join("/")} | ${(avg(t) * 100).toFixed(1)}`); };
  console.log(`\n##### ${area} ${rows.length}レース(◎が勝った ${won.length})。学習したレース ${ns.join("/")} ${((Date.now() - T0) / 1000).toFixed(0)}秒`);
  console.log("# 相手の選び方 | ◎が勝ったとき2着も当たる% | 当たったときの払戻(倍) | 馬単の回収率 | 上位10件を除く | 4期間 | 同じレースの単勝◎");
  for (const k of [3, 5, 7]) for (const [n, o] of Object.entries(O)) line(n, rows, o, k);
  console.log(`適当に3頭: ${(avg(won.map((x) => Math.min(1, 3 / x.c.length))) * 100).toFixed(1)}%`);
  console.log(`2着専用3頭 − 指数3頭: 2着も当たる ${ci(won.map((x) => hit(x, O["2着専用の式"], 3) - hit(x, O.指数上位, 3)))} / 馬単の回収率 ${ci(rows.map((x) => ret(x, O["2着専用の式"], 3) - ret(x, O.指数上位, 3)))}`);
  console.log(`2着専用3頭 − 仮想3頭: 2着も当たる ${ci(won.map((x) => hit(x, O["2着専用の式"], 3) - hit(x, O.仮想上位, 3)))} / 馬単の回収率 ${ci(rows.map((x) => ret(x, O["2着専用の式"], 3) - ret(x, O.仮想上位, 3)))}`);
  // 絞り込み: 上位3頭の見込みの合計が、前の期間の上位3分の1に入るレースだけ(期間1は除く)。頭数
  const top3 = (x) => sum(O["2着専用の式"](x).slice(0, 3).map((h) => h.p)), R2 = rows.filter((x) => x.i > 0), cut = [0, 1, 2, 3].map((i) => (i ? q(rows.filter((x) => x.i < i).map(top3), 2 / 3) : 0));
  console.log("# レースを絞る(同じ列)");
  for (const [n, o] of Object.entries(O).filter(([k]) => /^指数|^仮想|^2着専用の式/.test(k))) { line(`2着が読みやすい3分の1(${R2.filter((x) => top3(x) >= cut[x.i]).length}) ${n}`, R2.filter((x) => top3(x) >= cut[x.i]), o, 3); line(`それ以外 ${n}`, R2.filter((x) => top3(x) < cut[x.i]), o, 3); for (const [b, f] of [["10頭以下", (x) => x.n <= 10], ["11〜14頭", (x) => x.n > 10 && x.n < 15], ["15頭以上", (x) => x.n >= 15]]) { const g = rows.filter(f); if (g.length >= 200) line(`${b}(${g.length}) ${n}`, g, o, 3); } }
  // 4,000円を単勝◎と分ける。馬単は均等、または見込みに応じて厚みを変える(100円単位)
  console.log("# 4,000円を単勝◎と分ける | 回収率 | 上位10件を除く | 予算以上% | 3倍以上% | 5倍以上% | 4期間 | 単勝◎だけとの差[95%]");
  const mix = (x, o, k, s, w) => { const p = o(x).slice(0, k), Y = 4000; let u; if (w) { const Z = sum(p.map((h) => h.p)); u = p.map((h) => Math.floor((Y * (1 - s) * h.p) / Z / 100) * 100); u.unshift(Y - sum(u)); } else { const a = allocateAdviceBudget(Y, [{ points: 1, single: true }, { points: p.length, single: false }], [s, 1 - s]); u = [a[0], ...p.map(() => a[1])]; } return ((x.tan * u[0]) / 100 + sum(p.map((h, i) => (h.um * u[i + 1]) / 100))) / sum(u); };
  const out = (n, v) => { const b = rows.map((x) => x.tan / 100); console.log(`${n} | ${(avg(v) * 100).toFixed(1)} | ${((sum([...v].sort((a, c) => c - a).slice(10)) / v.length) * 100).toFixed(1)} | ${[1, 3, 5].map((t) => (avg(v.map((x) => +(x >= t - 1e-6))) * 100).toFixed(1)).join(" | ")} | ${[0, 1, 2, 3].map((i) => Math.round(avg(v.filter((_, j) => rows[j].i === i)) * 100)).join("/")} | ${ci(v.map((x, i) => x - b[i]), 200)}`); };
  out("単勝◎だけ", rows.map((x) => x.tan / 100));
  for (const [n, k] of [["指数上位", 3], ["仮想上位", 3], ["2着専用の式", 3], ["2着専用の式", 5], ["2着専用+割安0.3", 3], ["2着専用+割安0.6", 3]]) for (const s of [0.7, 0.5]) { out(`単勝${s * 100}+馬単→${n}${k}頭 均等`, rows.map((x) => mix(x, O[n], k, s, false))); if (n === "2着専用の式") out(`単勝${s * 100}+馬単→${n}${k}頭 見込みで厚み`, rows.map((x) => mix(x, O[n], k, s, true))); }
}
