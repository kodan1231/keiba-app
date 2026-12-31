// おすすめの買い目の軸・相手を、仮想着順の馬にするか推奨馬の印(◎総合 〇爆走 △安定 ★展開)の馬にするかの試算(2026-12-31 ユーザー要望「仮想順位だけ？推奨馬の印馬は無関係？」)。
// 入力は bet-advice-diff.mjs rows … marks <日付> の JSON(公開のレースだけ。その日付より後のレース)。使い方: node axis-marks.mjs <印.json>
import fs from "node:fs";
const R = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).sort((a, b) => a.date.localeCompare(b.date));
let seed = 9;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN), q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * p)]; };
const ORD = new Set(["umatan", "sanrentan"]);
const pay = (r, bet, combos) => {
  const l = Array.isArray(r.pay[bet]) ? r.pay[bet] : [];
  if (!l.length || !combos.length) return null;
  const key = (c) => (ORD.has(bet) ? c.map(Number) : c.map(Number).sort((x, y) => x - y)).join("-"), m = new Map(l.map((x) => [key(x.combo || []), Number(x.rate) || 0]));
  return combos.reduce((t, c) => t + (m.get(key(c)) || 0), 0) / (combos.length * 100);
};
const pairs = (l) => l.flatMap((a, i) => l.slice(i + 1).map((b) => [a, b])), uniq = (l) => [...new Set(l)];
const HORSE = { "仮想1位": (r) => r.v[0], "仮想2位": (r) => r.v[1], "◎総合": (r) => r.p[0], "〇爆走": (r) => r.p[1], "△安定": (r) => r.p[2], "★展開": (r) => r.p[3] };
const MATE = { "仮想上位3頭": (r, a) => r.v.filter((x) => x !== a).slice(0, 3), "他の印3頭": (r, a) => r.p.filter((x) => x !== a).slice(0, 3), "仮想上位3頭+印": (r, a) => uniq([...r.v.filter((x) => x !== a).slice(0, 3), ...r.p]).filter((x) => x !== a) };
const BET = {
  単勝: null, ワイド: (a, m) => ["wide", m.map((x) => [a, x])], 馬連: (a, m) => ["umaren", m.map((x) => [a, x])], 馬単: (a, m) => ["umatan", m.map((x) => [a, x])], 三連複: (a, m) => ["sanrenpuku", pairs(m).map((c) => [a, ...c])],
};
const S = new Map();
for (const [h, f] of Object.entries(HORSE)) { S.set(`単勝 ${h}`, (r) => pay(r, "tan", [[f(r)]])); S.set(`複勝 ${h}(参考)`, (r) => pay(r, "fuku", [[f(r)]])); }
S.set("単勝 仮想1位と◎に半分ずつ", (r) => { const l = uniq([r.v[0], r.p[0]]); return pay(r, "tan", l.map((x) => [x])); });
S.set("単勝 ◎と〇に半分ずつ", (r) => pay(r, "tan", [[r.p[0]], [r.p[1]]]));
S.set("単勝 ◎と△に半分ずつ", (r) => pay(r, "tan", [[r.p[0]], [r.p[2]]]));
S.set("単勝 印4頭に均等", (r) => pay(r, "tan", r.p.map((x) => [x])));
for (const [b, f] of Object.entries(BET)) if (f) for (const a of ["仮想1位", "◎総合", "〇爆走", "△安定"]) for (const [m, g] of Object.entries(MATE)) S.set(`${b} ${a}→${m}`, (r) => { const x = HORSE[a](r); return pay(r, ...f(x, g(r, x))); });
S.set("ワイド 印4頭BOX", (r) => pay(r, "wide", pairs(r.p))); S.set("馬連 印4頭BOX", (r) => pay(r, "umaren", pairs(r.p)));
S.set("三連複 印4頭BOX", (r) => pay(r, "sanrenpuku", r.p.map((_, i) => r.p.filter((__, j) => j !== i))));
S.set("ワイド ◎-仮想1位(同じ馬なら仮想2位)", (r) => pay(r, "wide", [[r.p[0], r.p[0] === r.v[0] ? r.v[1] : r.v[0]]]));
for (const w of [0.7, 0.5, 0.3]) for (const m of Object.keys(MATE)) S.set(`単勝◎${w * 100}+ワイド◎→${m}${Math.round((1 - w) * 100)}`, (r) => { const a = S.get("単勝 ◎総合")(r), b = S.get(`ワイド ◎総合→${m}`)(r); return a == null || b == null ? null : w * a + (1 - w) * b; });
const N = [...S.keys()], BASE = { 中央: "ワイド 仮想1位→仮想上位3頭", 地方: "単勝 仮想1位" };
const met = (v) => [avg(v), [...v].sort((a, b) => b - a).slice(10).reduce((a, b) => a + b, 0) / v.length, avg(v.map((x) => (x > 0 ? 1 : 0))), ...[1, 2, 3, 5, 10].map((t) => avg(v.map((x) => (x >= t - 1e-4 ? 1 : 0))))].map((x) => (x * 100).toFixed(1)).join(" | ");
for (const area of ["中央", "地方"]) {
  const l = R.filter((r) => r.local === (area === "地方")), V = new Map(N.map((n) => [n, l.map((r) => S.get(n)(r))])), Q = (i) => [Math.floor((l.length * i) / 4), Math.floor((l.length * (i + 1)) / 4)], ok = (a) => a.filter((x) => x != null), b = V.get(BASE[area]);
  console.log(`\n# ${area}(${l.length}レース・${l[0]?.date}〜${l[l.length - 1]?.date})。買い方 | 回収率% | 上位10件を除く | 的中% | 予算以上 | 2倍以上 | 3倍以上 | 5倍以上 | 10倍以上 | 4期間 | 案A(${BASE[area]})との差[95%]`);
  for (const n of N) {
    const v = V.get(n), d = v.map((x, i) => (x == null || b[i] == null ? null : x - b[i])).filter((x) => x != null), bt = Array.from({ length: 300 }, () => { let t = 0; for (let i = 0; i < d.length; i++) t += d[Math.floor(rnd() * d.length)]; return (t / d.length) * 100; });
    console.log(`${n} | ${met(ok(v))} | ${[0, 1, 2, 3].map((i) => Math.round(avg(ok(v.slice(...Q(i)))) * 100)).join("/")} | ${(avg(d) * 100).toFixed(1)}[${q(bt, 0.025).toFixed(1)}〜${q(bt, 0.975).toFixed(1)}]`);
  }
  const same = l.filter((r) => r.v[0] === r.p[0]), diff = l.filter((r) => r.v[0] !== r.p[0]);
  console.log(`◎と仮想1位が同じ ${same.length}レース: 単勝 ${met(ok(same.map((r) => S.get("単勝 ◎総合")(r))))}`);
  console.log(`違う ${diff.length}レース: 単勝◎ ${met(ok(diff.map((r) => S.get("単勝 ◎総合")(r))))} ／ 単勝 仮想1位 ${met(ok(diff.map((r) => S.get("単勝 仮想1位")(r))))}`);
  for (const h of Object.keys(HORSE)) { const po = l.map((r) => r.pop[HORSE[h](r)]); console.log(`${h}: 実際の人気の平均 ${avg(po).toFixed(1)}・1〜3番人気 ${(avg(po.map((x) => (x <= 3 ? 1 : 0))) * 100).toFixed(0)}%・仮想着順の1〜4位に入る ${(avg(l.map((r) => (r.v.slice(0, 4).includes(HORSE[h](r)) ? 1 : 0))) * 100).toFixed(0)}%`); }
  const cand = N.filter((n) => !n.includes("複勝"));
  const w = [1, 2, 3].map((k) => { let best = null, bs = -Infinity; for (const n of cand) { const v = ok(V.get(n).slice(0, Q(k)[0])), bt = Array.from({ length: 100 }, () => { let t = 0; for (let i = 0; i < v.length; i++) t += v[Math.floor(rnd() * v.length)]; return t / v.length; }), s = q(bt, 0.25); if (s > bs) { bs = s; best = n; } } return `${best} → 次の期間 ${Math.round(avg(ok(V.get(best).slice(...Q(k)))) * 100)}%`; });
  console.log(`過去の期間だけから選ぶと(複勝なし): ${w.join(" / ")}`);
}
