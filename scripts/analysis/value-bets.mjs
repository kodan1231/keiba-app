// 馬連・ワイド等で回収率の期待値を上げられるかの試算(2026-12-31 ユーザー要望「中央と地方は明確に成績が異なるはず。馬連やワイドなどを利用して回収率の期待値をあげる工夫が欲しい」)。
// A: 軸×相手の選び方×券種。B: 期待値 = 当たる見込み(中央・地方で別々に作る式)÷ 予想オッズから見た見込み^γ の高い組を k 点。
// 式も買い方も、確かめる期間より前のレースだけで決める。実際のオッズ・人気は使わない。入力は bet-advice-diff.mjs rows … marks <日付> の JSON。使い方: node value-bets.mjs <印.json> [over100]
import fs from "node:fs";
import { allocateAdviceBudget } from "../../public/bet-advice.js";
const R = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).filter((r) => r.h.length >= 5 && r.h.every((x) => x[0] > 0 && x[5] > 0)).sort((a, b) => a.date.localeCompare(b.date));
let seed = 13;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const sum = (a) => a.reduce((x, y) => x + y, 0), avg = (a) => (a.length ? sum(a) / a.length : NaN), q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * p)]; };
const ORD = new Set(["umatan"]), BETS = ["wide", "umaren", "umatan", "sanrenpuku"];
const code = (bet, c) => (ORD.has(bet) ? c : [...c].sort((x, y) => x - y)).reduce((t, x) => t * 100 + x, 0);
for (const r of R) { r.m = {}; for (const b of ["tan", ...BETS]) { const l = Array.isArray(r.pay[b]) ? r.pay[b] : []; r.m[b] = l.length ? new Map(l.map((x) => [code(b, (x.combo || []).map(Number)), Number(x.rate) || 0])) : null; } delete r.pay; }
// 1点1円ずつ買ったときの、予算1円あたりの払戻
const ret = (r, bet, combos) => (!r.m[bet] || !combos.length ? null : sum(combos.map((c) => r.m[bet].get(code(bet, c)) || 0)) / (combos.length * 100));
const pairs = (l) => l.flatMap((a, i) => l.slice(i + 1).map((b) => [a, b]));
// ---- 当たる見込みの式: 仮想着順の点・予想オッズの見込み・指数・印を材料に、着順(上位3頭)の並びで作る ----
const NF = 7;
for (const r of R) {
  const z = sum(r.h.map((x) => 1 / x[5])), mp = r.h.map((x) => 1 / x[5] / z), mi = avg(r.h.map((x) => x[3]));
  r.mk = mp;
  r.f = r.h.map((x, i) => [x[2], Math.log(mp[i]), (x[3] - mi) / 10, ...[0, 1, 2, 3].map((k) => (r.p[k] === x[0] ? 1 : 0))]);
  r.o = [1, 2, 3].map((k) => r.h.findIndex((x) => x[1] === k)).filter((i) => i >= 0);
}
const fit = (rows) => {
  const w = [1, 0, 0, 0, 0, 0, 0], m = new Array(NF).fill(0), v = new Array(NF).fill(0);
  for (let it = 1; it <= 150; it++) {
    const g = new Array(NF).fill(0); let n = 0;
    for (const r of rows) {
      const e = r.f.map((f) => { let t = 0; for (let j = 0; j < NF; j++) t += w[j] * f[j]; return Math.exp(Math.min(30, t)); }), out = new Set();
      for (const i of r.o) { let Z = 0; const ex = new Array(NF).fill(0); for (let k = 0; k < e.length; k++) if (!out.has(k)) { Z += e[k]; for (let j = 0; j < NF; j++) ex[j] += e[k] * r.f[k][j]; } for (let j = 0; j < NF; j++) g[j] += r.f[i][j] - ex[j] / Z; n++; out.add(i); }
    }
    for (let j = 0; j < NF; j++) { const gj = g[j] / n - 0.0005 * w[j]; m[j] = 0.9 * m[j] + 0.1 * gj; v[j] = 0.99 * v[j] + 0.01 * gj * gj; w[j] += (0.05 * (m[j] / (1 - 0.9 ** it))) / (Math.sqrt(v[j] / (1 - 0.99 ** it)) + 1e-8); }
  }
  return w;
};
// 勝つ見込み → 各券種の組の見込み(1着・2着・3着を順に選ぶ形)
const probs = (p) => {
  const n = p.length, o = { tan: new Map(), umatan: new Map(), umaren: new Map(), wide: new Map(), sanrenpuku: new Map() }, add = (m, k, v) => m.set(k, (m.get(k) || 0) + v), u = (i, j) => (i < j ? i * 100 + j : j * 100 + i);
  for (let i = 0; i < n; i++) { o.tan.set(i, p[i]); for (let j = 0; j < n; j++) if (j !== i) { const a = (p[i] * p[j]) / (1 - p[i]); add(o.umatan, i * 100 + j, a); add(o.umaren, u(i, j), a); for (let k = 0; k < n; k++) if (k !== i && k !== j) { const b = (a * p[k]) / Math.max(1e-9, 1 - p[i] - p[j]); add(o.wide, u(i, j), b); add(o.wide, u(i, k), b); add(o.wide, u(j, k), b); const t = [i, j, k].sort((x, y) => x - y); add(o.sanrenpuku, t[0] * 10000 + t[1] * 100 + t[2], b); } } }
  return o;
};
const GAM = [0, 0.3, 0.5, 0.7, 0.85, 1], KN = [1, 3, 5], split = (bet, k) => (bet === "tan" ? [k] : bet === "sanrenpuku" ? [Math.floor(k / 10000), Math.floor(k / 100) % 100, k % 100] : [Math.floor(k / 100), k % 100]);
const evBets = (r, w) => { // 名前 → [券種, 組]
  const s = r.f.map((f) => { let t = 0; for (let j = 0; j < NF; j++) t += w[j] * f[j]; return t; }), mx = Math.max(...s), e = s.map((x) => Math.exp(x - mx)), Z = sum(e), A = probs(e.map((x) => x / Z)), M = probs(r.mk), out = {};
  for (const bet of ["tan", ...BETS]) { const l = [...A[bet]].map(([k, a]) => [k, Math.log(a + 1e-12), Math.log(M[bet].get(k) + 1e-12)]); for (const g of GAM) { const t = l.map(([k, a, b]) => [k, a - g * b]).sort((x, y) => y[1] - x[1]).slice(0, 5); for (const n of KN) out[`期待値 ${bet} γ${g} ${n}点`] = [bet, t.slice(0, n).map(([k]) => split(bet, k).map((i) => r.h[i][0]))]; } }
  return out;
};
const rules = (r) => {
  const by = (f) => [...r.h].sort(f).map((x) => x[0]), ix = by((a, b) => b[3] - a[3]), pr = new Map(r.h.map((x) => [x[0], x[4]])), pm = by((a, b) => a[4] - b[4]);
  const AX = { "◎": r.p[0], "仮想1": r.v[0], "仮想2": r.v[1], "〇": r.p[1], "予想1人気": pm[0], "予想4人気以下の指数1位": ix.find((x) => pr.get(x) >= 4) };
  const MT = { 印: r.p, 仮想上位3: r.v, 仮想上位5: r.v, 指数上位3: ix, 指数上位5: ix, 予想人気上位3: pm, "予想4人気以下の指数3頭": ix.filter((x) => pr.get(x) >= 4), "予想4人気以下の仮想3頭": r.v.filter((x) => pr.get(x) >= 4), "予想3人気以内の指数3頭": ix.filter((x) => pr.get(x) <= 3) };
  const out = { "単勝◎": ["tan", [[r.p[0]]]], "単勝仮想1": ["tan", [[r.v[0]]]] };
  for (const [an, a] of Object.entries(AX)) for (const [mn, l] of Object.entries(MT)) { const p = l.filter((x) => x !== a).slice(0, mn.endsWith("5") ? 5 : 3); if (a == null || !p.length) continue; const c = p.map((x) => [a, x]); out[`ワイド ${an}→${mn}`] = ["wide", c]; out[`馬連 ${an}→${mn}`] = ["umaren", c]; out[`馬単 ${an}→${mn}`] = ["umatan", c]; out[`馬単 ${mn}→${an}(2着)`] = ["umatan", p.map((x) => [x, a])]; out[`三連複 ${an}→${mn}`] = ["sanrenpuku", pairs(p).map((x) => [a, ...x])]; }
  return out;
};
const T0 = Date.now(), CAP = 10;
// over100: 4期間のどこかで100%を超えた買い方が次の期間も続くか(全通り)と、◎が勝ったときに馬単が当たる割合・払戻
const over100 = (area, l, Q, V, names) => {
  const P = [0, 1, 2, 3].map((i) => l.slice(Q[i], Q[i + 1]).map((r) => { const o = {}; for (const [n, [b, c]] of Object.entries(rules(r))) { const x = ret(r, b, c); if (x != null) o[n] = x; } return o; }));
  const per = (n) => [0, 1, 2, 3].map((i) => (n.startsWith("期待値") ? V[i].map((x) => x.o[n]) : P[i].map((o) => o[n])).filter((x) => x != null)), pc = (v) => (v.length ? avg(v) * 100 : 0);
  const A = names.map((n) => { const v = per(n), all = v.flat(); return { n, p: v.map(pc), t: pc(all), x: (sum([...all].sort((a, b) => b - a).slice(10)) / all.length) * 100, h: avg(all.map((x) => +(x > 0))) * 100, c: all.length }; });
  console.log(`\n##### ${area} ${l.length}レース・${A.length}通り。全体で100%以上 ${A.filter((a) => a.t >= 100).length}通り / 100%以上だった期間の数 ${[0, 1, 2, 3, 4].map((k) => `${k}期間:${A.filter((a) => a.p.filter((x) => x >= 100).length === k).length}通り`).join(" ")}`);
  const nx = A.flatMap((a) => [0, 1, 2].filter((i) => a.p[i] >= 100).map((i) => [a.p[i], a.p[i + 1]]));
  console.log(`期間1〜3で100%以上 ${nx.length}件 → その期間の平均 ${avg(nx.map((x) => x[0])).toFixed(1)}%・次の期間の平均 ${avg(nx.map((x) => x[1])).toFixed(1)}%・次も100%以上 ${nx.filter((x) => x[1] >= 100).length}件`);
  const line = (a) => console.log(`${a.n} | ${a.p.map((x) => x.toFixed(0)).join("/")} | 全体 ${a.t.toFixed(1)} | 上位10件を除く ${a.x.toFixed(1)} | 的中 ${a.h.toFixed(1)} | ${a.c}レース`);
  console.log("-- 1期間でも100%以上の買い方(全体の回収率の順・20件まで)"); A.filter((a) => a.p.some((x) => x >= 100)).sort((a, b) => b.t - a.t).slice(0, 20).forEach(line);
  console.log("-- 全体の回収率の上位5"); [...A].sort((a, b) => b.t - a.t).slice(0, 5).forEach(line);
  console.log("-- ◎の単勝と馬単: 相手 | 平均点数 | ◎が勝つ% | ◎が勝ったとき馬単も当たる% | 馬単の的中% | 当たったときの払戻(予算の何倍) 単勝→馬単 | 回収率 単勝→馬単 | 上位10件を除く 単勝→馬単");
  const MT = { 印3頭: (r) => r.p.slice(1, 4), 指数上位3頭: (r) => [...r.h].sort((a, b) => b[3] - a[3]).map((x) => x[0]).filter((x) => x !== r.p[0]).slice(0, 3), 仮想上位3頭: (r) => r.v.filter((x) => x !== r.p[0]).slice(0, 3), 仮想上位5頭: (r) => r.v.filter((x) => x !== r.p[0]).slice(0, 5), 全頭: (r) => r.v.filter((x) => x !== r.p[0]) };
  for (const [n, f] of Object.entries(MT)) {
    const d = l.map((r) => [ret(r, "tan", [[r.p[0]]]), ret(r, "umatan", f(r).map((x) => [r.p[0], x])), f(r).length]).filter((x) => x[0] != null && x[1] != null), w = d.filter((x) => x[0] > 0), h = d.filter((x) => x[1] > 0), ex = (k) => ((sum(d.map((x) => x[k]).sort((a, b) => b - a).slice(10)) / d.length) * 100).toFixed(1);
    console.log(`${n} | ${avg(d.map((x) => x[2])).toFixed(1)} | ${((w.length / d.length) * 100).toFixed(1)} | ${((w.filter((x) => x[1] > 0).length / w.length) * 100).toFixed(1)} | ${((h.length / d.length) * 100).toFixed(1)} | ${avg(w.map((x) => x[0])).toFixed(2)}→${avg(h.map((x) => x[1])).toFixed(2)} | ${(avg(d.map((x) => x[0])) * 100).toFixed(1)}→${(avg(d.map((x) => x[1])) * 100).toFixed(1)} | ${ex(0)}→${ex(1)}`);
  }
};
const met = (v) => `${(avg(v) * 100).toFixed(1)} | ${((sum([...v].sort((a, b) => b - a).slice(10)) / v.length) * 100).toFixed(1)} | ${(avg(v.map((x) => +(x > 0))) * 100).toFixed(1)} | ${[1, 3, 5, 10].map((t) => (avg(v.map((x) => +(x >= t - 1e-6))) * 100).toFixed(1)).join(" | ")}`;
for (const area of ["中央", "地方"]) {
  const l = R.filter((r) => r.local === (area === "地方")), Q = [0, 1, 2, 3, 4].map((i) => Math.floor((l.length * i) / 4)), part = (i) => l.slice(Q[i], Q[i + 1]);
  // 期間 i の式は、それより前の期間だけで作る(期間0の分は、期間0自身の前半で作り後半だけ使う)
  const h0 = Math.floor(Q[1] / 2), W = [fit(l.slice(0, h0)), ...[1, 2, 3].map((i) => fit(l.slice(0, Q[i])))];
  const names = new Set(), V = [0, 1, 2, 3].map((i) => (i ? part(i) : l.slice(h0, Q[1])).map((r) => { const all = { ...rules(r), ...evBets(r, W[i]) }, o = {}; for (const [n, [b, c]] of Object.entries(all)) { const x = ret(r, b, c); if (x != null) { o[n] = x; names.add(n); } } return { o, all, r }; }));
  console.log(`\n##### ${area}(${l.length}レース。式の重み[仮想着順の点,予想オッズ,指数,◎,〇,△,★] ${W[3].map((x) => x.toFixed(2)).join(",")}) ${((Date.now() - T0) / 1000).toFixed(0)}秒`);
  const col = (n, ps) => ps.flatMap((i) => V[i].map((x) => x.o[n]).filter((x) => x != null)), capd = (v) => avg(v.map((x) => Math.min(x, CAP)));
  const score = (n, ps) => { const v = col(n, ps); return v.length < 200 ? -1 : capd(v); };
  if (process.argv[3] === "over100") { over100(area, l, Q, V, [...names]); continue; }
  const T = [1, 2, 3], base = "単勝◎";
  const show = (n, v) => console.log(`${n} | ${met(v)} | ${T.map((i) => Math.round(avg(col(n, [i])) * 100)).join("/")}`);
  console.log(`# 後ろの3期間(${sum(T.map((i) => V[i].length))}レース)。買い方 | 回収率% | 上位10件を除く | 的中% | 予算以上 | 3倍以上 | 5倍以上 | 10倍以上 | 期間ごと`);
  show(base, col(base, T));
  const KIND = { ワイド: (n) => n.startsWith("ワイド"), 馬連: (n) => n.startsWith("馬連"), 馬単: (n) => n.startsWith("馬単"), 三連複: (n) => n.startsWith("三連複"), "期待値 ワイド": (n) => n.startsWith("期待値 wide"), "期待値 馬連": (n) => n.startsWith("期待値 umaren"), "期待値 馬単": (n) => n.startsWith("期待値 umatan"), "期待値 三連複": (n) => n.startsWith("期待値 sanren"), "期待値 単勝": (n) => n.startsWith("期待値 tan") };
  const chosen = {};
  for (const [k, f] of Object.entries(KIND)) {
    const ns = [...names].filter(f), rank = (ps) => ns.map((n) => [n, score(n, ps)]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
    console.log(`-- ${k}: 後から見て良い順(1レースの払戻を10倍で頭打ちにした回収率)`);
    for (const n of rank(T).slice(0, 4)) show(n, col(n, T));
    const pk = T.map((i) => rank([...Array(i).keys()])[0]), v = T.flatMap((i, j) => col(pk[j], [i]));
    chosen[k] = pk;
    console.log(`   過去だけで選ぶ: ${met(v)} | ${T.map((i, j) => Math.round(avg(col(pk[j], [i])) * 100)).join("/")} ← ${pk.join(" / ")}`);
  }
  // 4,000円を「単勝◎」と過去だけで選んだ買い方に分ける(100円単位・余りは単勝。画面と同じ計算)
  console.log("-- 4,000円を単勝◎と分ける(相手側は過去だけで選んだ買い方) | 上と同じ列 | 単勝◎だけとの差[95%]");
  for (const [k, pk] of Object.entries(chosen)) for (const s of [0.7, 0.5, 0.3, 0]) {
    const v = [], d = [];
    T.forEach((i, j) => { for (const x of V[i]) { const it = x.all[pk[j]], t = x.o[base]; if (!it || x.o[pk[j]] == null || t == null) continue; const items = s ? [["tan", [[x.r.p[0]]]], it] : [it], un = allocateAdviceBudget(4000, items.map(([, c]) => ({ points: c.length, single: c.length === 1 })), s ? [s, 1 - s] : [1]); let bet = 0, back = 0; items.forEach(([b, c], z) => { bet += un[z] * c.length; back += ret(x.r, b, c) * un[z] * c.length; }); v.push(back / bet); d.push(back / bet - t); } });
    const bt = Array.from({ length: 200 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; });
    console.log(`単勝◎${Math.round(s * 100)}+${k}${Math.round((1 - s) * 100)} | ${met(v)} | ${(avg(d) * 100).toFixed(1)}[${q(bt, 0.025).toFixed(1)}〜${q(bt, 0.975).toFixed(1)}]`);
  }
}
