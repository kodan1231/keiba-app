// 今のおすすめの買い目(public/bet-advice.js の ADVICE_MAIN)を、アプリと同じ関数で4,000円ずつ買ったときの成績(2026-12-31。買い目を変えたときの確かめ用)。
// 入力は bet-advice-diff.mjs rows … marks <日付> の JSON。使い方: node advice-main.mjs <印.json> [予算]
import fs from "node:fs";
import * as ba from "../../public/bet-advice.js";
const R = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).filter((r) => !r.train).sort((a, b) => a.date.localeCompare(b.date)), YEN = Number(process.argv[3]) || 4000;
const sum = (a) => a.reduce((x, y) => x + y, 0), avg = (a) => sum(a) / a.length, pc = (x) => (x * 100).toFixed(1);
let seed = 23;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
for (const area of ["jra", "nar"]) {
  const M = ba.ADVICE_MAIN[area], rows = [];
  for (const r of R.filter((x) => x.local === (area === "nar"))) {
    const num = r.h.map((x) => x[0]), race = ba.adviceRaceOf(r.p.map((n) => num.indexOf(n)), r.h.map((x) => ({ rank: r.v.indexOf(x[0]) + 1 })), num, r.h.map((x) => x[3])), ret = race && ba.adviceReturnsOf(race, r.pay);
    if (!ret || M.kinds.some((k) => !ret[k])) continue;
    const pts = M.kinds.map((k) => ret[k].pts), u = ba.allocateAdviceBudget(YEN, pts.map((p) => ({ points: p, single: p === 1 })), M.share), bet = sum(u.map((x, i) => x * pts[i]));
    rows.push({ one: M.kinds.map((k) => ret[k].ret / (ret[k].pts * 100)), v: sum(M.kinds.map((k, i) => (ret[k].ret * u[i]) / 100)) / bet, pts: pts[1] });
  }
  const show = (n, v) => { const p = [0, 1, 2, 3].map((i) => Math.round(avg(v.slice(Math.floor((v.length * i) / 4), Math.floor((v.length * (i + 1)) / 4))) * 100)); console.log(`${n} | 回収率 ${pc(avg(v))} | 上位10件を除く ${pc(sum([...v].sort((a, b) => b - a).slice(10)) / v.length)} | 的中 ${pc(avg(v.map((x) => +(x > 0))))} | 予算以上 ${pc(avg(v.map((x) => +(x >= 1 - 1e-6))))} | 3倍以上 ${pc(avg(v.map((x) => +(x >= 3 - 1e-6))))} | 5倍以上 ${pc(avg(v.map((x) => +(x >= 5 - 1e-6))))} | 10倍以上 ${pc(avg(v.map((x) => +(x >= 10 - 1e-6))))} | 4期間 ${p.join("/")}`); };
  console.log(`# ${area === "jra" ? "中央" : "地方"} ${rows.length}レース・${YEN}円(2つ目の平均 ${avg(rows.map((x) => x.pts)).toFixed(2)}点)`);
  M.kinds.forEach((k, i) => show(ba.ADVICE_BET_TEXT[k], rows.map((x) => x.one[i])));
  show("2つを合わせて", rows.map((x) => x.v));
  const d = rows.map((x) => x.v - x.one[0]), bt = Array.from({ length: 400 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; }).sort((a, b) => a - b);
  console.log(`単勝だけとの差 ${pc(avg(d))} [${bt[10].toFixed(1)}〜${bt[389].toFixed(1)}]・◎が勝ったときの払戻(予算の倍) ${avg(rows.filter((x) => x.one[0] > 0).map((x) => x.one[0])).toFixed(2)} → ${avg(rows.filter((x) => x.one[0] > 0).map((x) => x.v)).toFixed(2)}`);
}
