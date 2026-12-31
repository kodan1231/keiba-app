// 1レースの予算を決めて(既定4,000円)、100円単位の丸め・余りまで画面の「買い目を登録」と同じ計算(public/bet-advice.js の allocateAdviceBudget)で買ったときの試算
// (2026-12-31 ユーザー要望「デフォルトの予算は4000円として試算し直してみて」)。入力は bet-advice-diff.mjs rows … marks <日付> の JSON。使い方: node axis-yen.mjs <印.json> [予算]
import fs from "node:fs";
import { allocateAdviceBudget } from "../../public/bet-advice.js";
const R = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).sort((a, b) => a.date.localeCompare(b.date)), YEN = Number(process.argv[3]) || 4000;
let seed = 11;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const sum = (a) => a.reduce((x, y) => x + y, 0), q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * p)]; };
const ORD = new Set(["umatan", "sanrentan"]), pairs = (l) => l.flatMap((a, i) => l.slice(i + 1).map((b) => [a, b]));
const keyOf = (bet, c) => (ORD.has(bet) ? c.map(Number) : c.map(Number).sort((x, y) => x - y)).join("-");
// 1つの買い目: r → [券種, 組の配列]
const fin3 = (r, a) => r.v.filter((x) => x !== a).slice(0, 3), P = (r) => r.p.slice(1, 4);
const K = {
  "単勝◎": (r) => ["tan", [[r.p[0]]]], "単勝〇": (r) => ["tan", [[r.p[1]]]], "単勝△": (r) => ["tan", [[r.p[2]]]], "単勝仮想1位": (r) => ["tan", [[r.v[0]]]],
  "ワイド仮想1位→2〜4位": (r) => ["wide", fin3(r, r.v[0]).map((x) => [r.v[0], x])],
  "ワイド◎→印": (r) => ["wide", P(r).map((x) => [r.p[0], x])], "馬連◎→印": (r) => ["umaren", P(r).map((x) => [r.p[0], x])], "馬単◎→印": (r) => ["umatan", P(r).map((x) => [r.p[0], x])],
  "ワイド◎→仮想": (r) => ["wide", fin3(r, r.p[0]).map((x) => [r.p[0], x])], "馬連◎→仮想": (r) => ["umaren", fin3(r, r.p[0]).map((x) => [r.p[0], x])], "馬単◎→仮想": (r) => ["umatan", fin3(r, r.p[0]).map((x) => [r.p[0], x])],
  "三連複◎→印": (r) => ["sanrenpuku", pairs(P(r)).map((c) => [r.p[0], ...c])],
};
const buy = (r, kinds, shares) => {
  const items = kinds.map((k) => K[k](r));
  if (items.some(([b, c]) => !c.length || !Array.isArray(r.pay[b]) || !r.pay[b].length)) return null;
  const u = allocateAdviceBudget(YEN, items.map(([, c]) => ({ points: c.length, single: c.length === 1 })), shares);
  let bet = 0, back = 0;
  items.forEach(([b, c], i) => { const m = new Map(r.pay[b].map((x) => [keyOf(b, x.combo || []), Number(x.rate) || 0])); bet += u[i] * c.length; for (const x of c) back += ((m.get(keyOf(b, x)) || 0) * u[i]) / 100; });
  return { bet, back };
};
const plans = Object.keys(K).filter((k) => !["単勝〇", "単勝△"].includes(k)).map((k) => [k, [k], [1]]);
for (const k of ["単勝〇", "単勝△", "単勝仮想1位", "ワイド◎→印", "馬連◎→印", "馬単◎→印", "ワイド◎→仮想", "馬連◎→仮想", "馬単◎→仮想", "三連複◎→印"]) for (const s of [0.9, 0.8, 0.7, 0.6, 0.5]) plans.push([`単勝◎${Math.round(s * 100)}+${k}${Math.round((1 - s) * 100)}`, ["単勝◎", k], [s, Math.round((1 - s) * 10) / 10]]);
const fmt = (n) => Math.round(n).toLocaleString();
for (const area of ["中央", "地方"]) {
  const l = R.filter((r) => r.local === (area === "地方")), V = new Map(plans.map(([n, k, s]) => [n, l.map((r) => buy(r, k, s))])), base = V.get("単勝◎");
  const days = new Set(l.map((r) => r.date)).size;
  console.log(`\n# ${area} 1レース${fmt(YEN)}円(${l.length}レース・${days}日・${l[0]?.date}〜${l.at(-1)?.date})。買い方 | 回収率% | 払戻の大きい10レースを除く | 的中% | 予算以上 | 3倍以上 | 5倍以上 | 10倍以上 | 100レースあたりの収支(円) | 当たったときの払戻の中央値 | 最長の連敗 | 4期間 | 単勝◎との差[95%]`);
  for (const [n] of plans) {
    const v = V.get(n).filter(Boolean), bet = sum(v.map((x) => x.bet)), back = sum(v.map((x) => x.back)), rate = (t) => ((v.filter((x) => x.back >= YEN * t - 0.01).length / v.length) * 100).toFixed(1);
    const s2 = [...v].sort((a, b) => b.back - a.back).slice(10);
    let run = 0, worst = 0; for (const x of v) { run = x.back > 0 ? 0 : run + 1; worst = Math.max(worst, run); }
    const per = [0, 1, 2, 3].map((i) => { const p = V.get(n).slice(Math.floor((l.length * i) / 4), Math.floor((l.length * (i + 1)) / 4)).filter(Boolean); return Math.round((sum(p.map((x) => x.back)) / sum(p.map((x) => x.bet))) * 100); });
    const d = V.get(n).map((x, i) => (x && base[i] ? x.back / x.bet - base[i].back / base[i].bet : null)).filter((x) => x != null), bt = Array.from({ length: 300 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; });
    console.log(`${n} | ${((back / bet) * 100).toFixed(1)} | ${((sum(s2.map((x) => x.back)) / sum(s2.map((x) => x.bet))) * 100).toFixed(1)} | ${((v.filter((x) => x.back > 0).length / v.length) * 100).toFixed(1)} | ${[1, 3, 5, 10].map(rate).join(" | ")} | ${fmt(((back - bet) / v.length) * 100)} | ${fmt(q(v.filter((x) => x.back > 0).map((x) => x.back), 0.5) || 0)} | ${worst} | ${per.join("/")} | ${((sum(d) / d.length) * 100).toFixed(1)}[${q(bt, 0.025).toFixed(1)}〜${q(bt, 0.975).toFixed(1)}]`);
  }
  // 過去の期間だけで選んだ買い方を次の期間で買う(選んだ結果に釣られていないかの確かめ)
  console.log(`過去の期間だけから回収率で選ぶと: ${[1, 2, 3].map((k) => { const c = (n, a, b) => { const p = V.get(n).slice(Math.floor((l.length * a) / 4), Math.floor((l.length * b) / 4)).filter(Boolean); return (sum(p.map((x) => x.back)) / sum(p.map((x) => x.bet))) * 100; }; const w = plans.map(([n]) => n).sort((a, b) => c(b, 0, k) - c(a, 0, k))[0]; return `${w} → 次の期間 ${c(w, k, k + 1).toFixed(0)}%(単勝◎は ${c("単勝◎", k, k + 1).toFixed(0)}%)`; }).join(" / ")}`);
}
