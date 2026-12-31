// 「硬・荒」を推奨馬の新しい4つの役割(◎単勝・〇相手・▲展開・☆穴馬)で付け直した場合の比べ(2026-12-31 ユーザー要望)。
// 入力は bet-advice-diff.mjs rows … marks <日付> second の JSON(式などはその日付より前だけで作ったもの)。使い方: node rough-roles.mjs <印.json>
import fs from "node:fs";
import * as ba from "../../public/bet-advice.js";
import { pickRoles } from "../../public/recommend-marks.js";
const sum = (a) => a.reduce((x, y) => x + y, 0), avg = (a) => (a.length ? sum(a) / a.length : NaN), pc = (x) => (x * 100).toFixed(1);
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? NaN;
const X = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).filter((r) => !r.train).sort((a, b) => a.date.localeCompare(b.date)).map((r) => {
  const nums = r.h.map((h) => h[0]), rank = nums.map((n) => r.v.indexOf(n) + 1), old = r.p.map((n) => nums.indexOf(n));
  const st = Number((r.pay.sanrentan || [])[0]?.rate) || 0;
  if (old.some((i) => i < 0) || nums.length < 5 || !st) return null;
  const [h, a, p, s] = pickRoles(old[0], r.h.map((x, i) => ({ horse_number: x[0], pace: r.f[i]?.[0] ?? null, rank: rank[i], pop: x[4], odds: x[5] })));
  const inTop = (i) => i != null && rank[i] <= 4, fin = r.h.map((x) => Number(x[1]) || 99);
  const race = ba.adviceRaceOf(old, rank.map((k) => ({ rank: k })), nums, r.h.map((x) => x[3]));
  return { r, st, n: nums.length, old, roles: [h, a, p, s], H: inTop(h), P: inTop(p), S: inTop(s), noP: p == null, noS: s == null, rank, fin,
    fav: nums.filter((n, i) => fin[i] <= 3 && r.pop[n] <= 3).length, tan: Number((r.pay.tan || []).find((t) => Number(t.combo[0]) === nums[h])?.rate) || 0, race };
}).filter(Boolean);
const D = {
  "今: 以前の4頭の重なり(4=硬・1以下=荒)": (x) => ba.roughnessOf(x.old, x.rank.map((k) => ({ rank: k }))).level,
  "A: 新しい4つの重なり(4=硬・1以下=荒)": (x) => { const k = 1 + x.H + x.P + x.S; return k >= 4 ? "硬" : k <= 1 ? "荒" : ""; },
  "B: ◎〇▲の重なり(3=硬・1=荒)": (x) => { const k = 1 + x.H + x.P; return k >= 3 ? "硬" : k <= 1 ? "荒" : ""; },
  "C: ◎〇▲が全部入り☆は入らない=硬・◎▲が入らないか☆が入る=荒": (x) => (x.S || (!x.H && !x.P) ? "荒" : x.H && x.P ? "硬" : ""),
  "D: ◎が入り☆は入らない=硬・◎が入らず☆が入る=荒": (x) => (x.H && !x.S ? "硬" : !x.H && x.S ? "荒" : ""),
};
const LV = { 硬: -1, "": 0, 荒: 1 };
// 目印の並びと3連単の払戻の順位の相関(大きいほど、硬→無印→荒の順に払戻が上がる)
const corr = (l, f) => { const o = new Map([...l].sort((a, b) => a.st - b.st).map((x, i) => [x, i])), a = l.map((x) => LV[f(x)]), b = l.map((x) => o.get(x)), ma = avg(a), mb = avg(b); return sum(a.map((v, i) => (v - ma) * (b[i] - mb))) / Math.sqrt(sum(a.map((v) => (v - ma) ** 2)) * sum(b.map((v) => (v - mb) ** 2))); };
for (const area of ["中央", "地方"]) {
  const l = X.filter((x) => x.r.local === (area === "地方")), q = [0, 1, 2, 3].map((k) => l.slice(Math.floor((l.length * k) / 4), Math.floor((l.length * (k + 1)) / 4)));
  const row = (n, s) => console.log(`${n} | ${s.length}(${pc(s.length / l.length)}%) | ${med(s.map((x) => x.st))} | ${pc(avg(s.map((x) => +(x.st >= 100000))))} | ${pc(avg(s.map((x) => +(x.fav === 3))))} | ${pc(avg(s.map((x) => +(x.fav === 0))))} | ${pc(avg(s.map((x) => +(x.fin[x.roles[0]] <= 3))))} | ${avg(s.map((x) => x.tan)).toFixed(1)} | ${avg(s.map((x) => x.n)).toFixed(1)}`);
  console.log(`\n##### ${area} ${l.length}レース`);
  console.log("# 決め方 目印 | レース | 3連単の中央値 | 10万円以上% | 3着内が1〜3番人気だけ% | 3着内に1〜3番人気なし% | ◎3着内% | 単勝◎回収% | 平均頭数");
  row("全体", l);
  for (const [n, f] of Object.entries(D)) {
    for (const lv of ["硬", "", "荒"]) row(`${n} 【${lv || "無印"}】`, l.filter((x) => f(x) === lv));
    console.log(`  順位の相関 ${corr(l, f).toFixed(3)}・4期間 ${q.map((s) => corr(s, f).toFixed(3)).join(" / ")}・硬/無印/荒の中央値(4期間) ${q.map((s) => ["硬", "", "荒"].map((lv) => med(s.filter((x) => f(x) === lv).map((x) => x.st))).join("・")).join(" / ")}・今と違う目印 ${pc(avg(l.map((x) => +(f(x) !== D[Object.keys(D)[0]](x)))))}%`);
  }
  console.log("# 仮想4位以内に入った役割の組ごと(〇はいつも入る)");
  for (const H of [true, false]) for (const P of [true, false]) for (const S of [true, false]) row(`◎${H ? "入" : "外"} ▲${P ? "入" : "外"} ☆${S ? "入" : "外"}`, l.filter((x) => x.H === H && x.P === P && x.S === S));
  row("▲該当なし", l.filter((x) => x.noP)); row("☆該当なし", l.filter((x) => x.noS));
}
