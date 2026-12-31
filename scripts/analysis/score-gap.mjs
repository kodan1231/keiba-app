// 仮想着順の点・推奨馬ポイント(軸指数+相手指数)の並びで、「上位k頭とそれより下の差が大きい」型ごとに何が変わるかの試算(2026-12-31 ユーザー要望)。
// 入力は bet-advice-diff.mjs rows … gaps の JSON(公開のレースだけ)。型の線引きは古い4割のレースで決め、残りのレースで数える。
// 使い方: node score-gap.mjs <点.json>
import fs from "node:fs";
const ALL = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).filter((r) => r.hn.length >= 8); // 6番手以下がいるレースだけ
let seed = 5;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN), p1 = (v) => (Number.isFinite(v) ? (v * 100).toFixed(1) : "—"), p0 = (v) => (Number.isFinite(v) ? (v * 100).toFixed(0) : "—");
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * p)]; };
const ORD = new Set(["umatan", "sanrentan"]);
const payOf = (pay, bet, combos) => {
  const list = Array.isArray(pay[bet]) ? pay[bet] : [];
  if (!list.length || !combos.length) return null;
  const key = (c) => (ORD.has(bet) ? c.map(Number) : c.map(Number).sort((x, y) => x - y)).join("-");
  const m = new Map(list.map((x) => [key(x.combo || []), Number(x.rate) || 0]));
  return combos.reduce((t, c) => t + (m.get(key(c)) || 0), 0) / (combos.length * 100);
};
const comb = (l, n) => (n === 0 ? [[]] : l.flatMap((x, i) => comb(l.slice(i + 1), n - 1).map((c) => [x, ...c])));
const perm3 = (l) => l.flatMap((a) => l.flatMap((b) => l.filter((c) => a !== b && c !== a && c !== b).map((c) => [a, b, c])));
// 買い方(h = 点の高い順の馬番)
const T = {
  "単勝1位": (h) => ["tan", [[h[0]]]], "複勝1位": (h) => ["fuku", [[h[0]]]], "複勝1・2位": (h) => ["fuku", [[h[0]], [h[1]]]],
  "馬連1-2": (h) => ["umaren", [[h[0], h[1]]]], "ワイド1-2": (h) => ["wide", [[h[0], h[1]]]], "馬単1→2": (h) => ["umatan", [[h[0], h[1]]]],
  "馬連3頭BOX": (h) => ["umaren", comb(h.slice(0, 3), 2)], "ワイド3頭BOX": (h) => ["wide", comb(h.slice(0, 3), 2)], "三連複1-2-3": (h) => ["sanrenpuku", [h.slice(0, 3)]], "三連単3頭BOX": (h) => ["sanrentan", perm3(h.slice(0, 3))],
  "三連複4頭BOX": (h) => ["sanrenpuku", comb(h.slice(0, 4), 3)], "三連単4頭BOX": (h) => ["sanrentan", perm3(h.slice(0, 4))], "三連複5頭BOX": (h) => ["sanrenpuku", comb(h.slice(0, 5), 3)],
  "三連複1-2軸→3〜6": (h) => ["sanrenpuku", h.slice(2, 6).map((x) => [h[0], h[1], x])], "三連複1軸→2〜5": (h) => ["sanrenpuku", comb(h.slice(1, 5), 2).map((c) => [h[0], ...c])], "三連単1→2〜4": (h) => ["sanrentan", perm3(h.slice(0, 4)).filter((c) => c[0] === h[0])],
};
const TK = Object.keys(T), CUTS = [1, 2, 3, 4, 5];
for (const bet of ["sanrenpuku", "sanrentan"]) if (!ALL.some((r) => Array.isArray(r.pay[bet]) && r.pay[bet].length)) console.log(`注意: ${bet} の払戻が1件も無い`);
const typeOf = {};
for (const [src, label] of [["fs", "仮想着順の点"], ["pt", "推奨馬ポイント(軸指数+相手指数)"]]) {
  for (const area of ["中央", "地方"]) {
    const rows = ALL.filter((r) => r.local === (area === "地方") || Number(r.local) === (area === "地方" ? 1 : 0)).map((r) => {
      const o = r[src].map((v, i) => [v, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
      return { r, h: o.map((x) => r.hn[x[1]]), f: o.map((x) => r.fin[x[1]]), g: CUTS.map((k) => o[k - 1][0] - o[k][0]) };
    });
    const tr = rows.filter((x) => !x.r.test), te = rows.filter((x) => x.r.test);
    const typ = CUTS.map((_, i) => med(tr.map((x) => x.g[i]))); // その切れ目の「ふつうの差」
    const top = (x) => { let b = 0; const z = x.g.map((v, i) => v / typ[i]); z.forEach((v, i) => { if (v > z[b]) b = i; }); return [b + 1, z[b]]; };
    const line = q(tr.map((x) => top(x)[1]), 0.5), flat = q(tr.map((x) => top(x)[1]), 0.2);
    const groups = new Map([["全レース", te]]);
    for (const k of CUTS) groups.set(`${k}位と${k + 1}位の間が大`, te.filter((x) => { const [c, z] = top(x); return c === k && z >= line; }));
    groups.set("どこも差が小さい", te.filter((x) => top(x)[1] < flat));
    for (const [n, l] of groups) if (n !== "全レース") for (const x of l) (typeOf[src] ||= new Map()).set(x.r, n);
    console.log(`\n# ${label}・${area}(試す ${te.length}レース)。ふつうの差 1-2位〜5-6位: ${typ.map((v) => v.toFixed(2)).join("/")}・「大」= その${line.toFixed(1)}倍以上、「小さい」= ${flat.toFixed(1)}倍未満`);
    console.log("型 | レース(割合%) | 1着になった率 1/2/3/4/5/6位 | 3着内率 1/2/3/4/5/6位 | 3着内に入った頭数 上位2頭/3頭/4頭/5頭 | 1〜3着が全部 上位3/4/5頭 | 1着が上位k頭の中");
    for (const [n, l] of groups) {
      const w = [0, 1, 2, 3, 4, 5].map((i) => p0(avg(l.map((x) => (x.f[i] === 1 ? 1 : 0))))), t = [0, 1, 2, 3, 4, 5].map((i) => p0(avg(l.map((x) => (x.f[i] >= 1 && x.f[i] <= 3 ? 1 : 0)))));
      const inTop = (x, k) => x.f.slice(0, k).filter((f) => f >= 1 && f <= 3).length, k = Number(n[0]);
      console.log(`${n} | ${l.length}(${p0(l.length / te.length)}) | ${w.join("/")} | ${t.join("/")} | ${[2, 3, 4, 5].map((c) => avg(l.map((x) => inTop(x, c))).toFixed(2)).join("/")} | ${[3, 4, 5].map((c) => p1(avg(l.map((x) => (inTop(x, c) >= 3 ? 1 : 0))))).join("/")} | ${k ? p1(avg(l.map((x) => (x.f.slice(0, k).includes(1) ? 1 : 0)))) : "—"}`);
    }
    console.log(`\n回収率%(的中率%)[前半/後半]〈上位5件を除く〉。* = 同じ買い方の全レースとの差が95%の幅で0をまたがない\n買い方 | ${[...groups.keys()].join(" | ")}`);
    const allV = Object.fromEntries(TK.map((t) => [t, te.map((x) => payOf(x.r.pay, ...T[t](x.h))).filter((v) => v != null)]));
    for (const t of TK) {
      const base = avg(allV[t]);
      console.log(`${t} | ${[...groups].map(([n, l]) => {
        const s = [...l].sort((a, b) => String(a.r.date).localeCompare(String(b.r.date))), v = s.map((x) => payOf(x.r.pay, ...T[t](x.h))).filter((y) => y != null), h = Math.floor(v.length / 2);
        if (v.length < 30) return "—";
        let star = "";
        if (n !== "全レース") { const b = Array.from({ length: 400 }, () => { let u = 0; for (let i = 0; i < v.length; i++) u += v[Math.floor(rnd() * v.length)]; return u / v.length; }); if (q(b, 0.025) > base || q(b, 0.975) < base) star = "*"; }
        const cutTop = [...v].sort((a, b) => b - a).slice(5).reduce((a, b) => a + b, 0) / v.length;
        return `${p0(avg(v))}${star}(${p0(avg(v.map((y) => (y > 0 ? 1 : 0))))})[${p0(avg(v.slice(0, h)))}/${p0(avg(v.slice(h)))}]〈${p0(cutTop)}〉`;
      }).join(" | ")}`);
    }
  }
}
console.log("\n# 2つの並びの型の一致(行 = 仮想着順、列 = 推奨馬ポイント。レース数)");
const names = [...CUTS.map((k) => `${k}位と${k + 1}位の間が大`), "どこも差が小さい", "その他"], X = ALL.filter((r) => r.test);
console.log(`| ${names.join(" | ")}`);
for (const a of names) console.log(`${a} | ${names.map((b) => X.filter((r) => (typeOf.fs.get(r) || "その他") === a && (typeOf.pt.get(r) || "その他") === b).length).join(" | ")}`);
