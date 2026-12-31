// 推奨馬を新しい3つの役割(◎・相手・穴馬)にしたときの、穴馬(予想単勝10倍以上)の成績と、「硬・荒」・中央の重賞の表を新しい3頭で付け直した場合の比べ(2026-12-31 ユーザー要望)。
// 入力は bet-advice-diff.mjs rows … marks <日付> second の JSON(式などはその日付より前だけで作ったもの)。使い方: node role-rough.mjs <印.json>
import fs from "node:fs";
import * as ba from "../../public/bet-advice.js";
import { pickRoles, ROLE_MARKS, ROLE_LABELS } from "../../public/recommend-marks.js";
const ALL = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).filter((r) => !r.train).sort((a, b) => a.date.localeCompare(b.date));
const sum = (a) => a.reduce((x, y) => x + y, 0), avg = (a) => (a.length ? sum(a) / a.length : NaN), pc = (x) => (x * 100).toFixed(1), top = (l, f) => l.reduce((b, x) => (b == null || f(x) > f(b) ? x : b), null);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const rate = (r, bet, c) => { const k = [...c].sort((x, y) => x - y).join("-"); return Number((r.pay[bet] || []).find((x) => (x.combo || []).map(Number).sort((a, b) => a - b).join("-") === k)?.rate) || 0; };
const ex10 = (v) => sum([...v].sort((a, b) => b - a).slice(10)) / v.length;
const R = ALL.map((r) => {
  const hs = r.h.map((x, i) => ({ i, hn: x[0], fin: Number(x[1]) || 99, tot: x[3], odds: Number(x[5]) || 0, pace: Number(r.f[i]?.[0] ?? -1), v: r.v.indexOf(x[0]) + 1, pop: r.pop[x[0]] || 99 })), by = new Map(hs.map((h) => [h.hn, h])), hon = by.get(r.p[0]);
  if (!hon || !r.p.every((n) => by.get(n))) return null;
  const mate = top(hs.filter((h) => h !== hon), (h) => -h.v), pool = hs.filter((h) => h !== hon && h !== mate && h.odds >= 10);
  const line = [...hs].sort((a, b) => b.pace - a.pace)[Math.max(0, Math.floor(hs.length / 3) - 1)].pace, up = pool.filter((h) => h.pace >= line);
  const strict = top(up, (h) => -h.v), any = top(pool, (h) => -h.v);
  return { r, hs, hon, mate, pool, strict, hole: strict || any, any, paceTop: top(pool, (h) => h.pace + h.tot / 1e4), star: by.get(r.p[3]) };
}).filter(Boolean);
for (const area of ["中央", "地方"]) {
  const l = R.filter((x) => x.r.local === (area === "地方"));
  console.log(`\n##### ${area} ${l.length}レース。10倍以上の馬がいない ${l.filter((x) => !x.pool.length).length}・いるが展開上位3分の1にいない ${l.filter((x) => x.pool.length && !x.strict).length}`);
  console.log("# 穴馬の選び方 | レース | 3着内 | 1着 | 平均人気 | 6番人気以下 | 実際の人気が3番人気以内 | 複勝回収(上位10件を除く) | ◎とのワイド回収 | 4期間の3着内");
  const line = (n, f) => { const v = l.map((x) => [x, f(x)]).filter((y) => y[1]), fk = v.map(([x, h]) => rate(x.r, "fuku", [h.hn]) / 100); console.log(`${n} | ${v.length} | ${pc(avg(v.map(([, h]) => +(h.fin <= 3))))} | ${pc(avg(v.map(([, h]) => +(h.fin === 1))))} | ${avg(v.map(([, h]) => h.pop)).toFixed(1)} | ${pc(avg(v.map(([, h]) => +(h.pop >= 6))))} | ${pc(avg(v.map(([, h]) => +(h.pop <= 3))))} | ${pc(avg(fk))}(${pc(ex10(fk))}) | ${pc(avg(v.map(([x, h]) => rate(x.r, "wide", [x.hon.hn, h.hn]) / 100)))} | ${[0, 1, 2, 3].map((i) => Math.round(avg(v.slice(Math.floor((v.length * i) / 4), Math.floor((v.length * (i + 1)) / 4)).map(([, h]) => +(h.fin <= 3))) * 100)).join("/")}`); };
  // アプリと同じ関数で選んだ4つの役割
  const RO = new Map(l.map((x) => [x, pickRoles(x.hon.i, x.r.h.map((h, i) => ({ horse_number: h[0], pace: x.r.f[i]?.[0] ?? null, rank: x.hs[i].v, pop: h[4], odds: h[5] }))).map((i) => (i == null ? null : x.hs[i]))]));
  ROLE_MARKS.forEach((m, k) => line(`${m}${ROLE_LABELS[k]}`, (x) => RO.get(x)[k]));
  const cover = (f) => pc(avg(l.map((x) => +f(new Set(RO.get(x).filter(Boolean).map((h) => h.i)), x.hs)))), old = (f) => pc(avg(l.map((x) => +f(new Set(x.r.p.map((n) => x.r.h.findIndex((h) => h[0] === n))), x.hs))));
  const won = (s, hs) => hs.some((h) => h.fin === 1 && s.has(h.i)), n3 = (s, hs) => hs.filter((h) => h.fin <= 3 && s.has(h.i)).length;
  console.log(`4頭に1着馬 今までの4頭 ${old(won)} → 新しい4つの役割 ${cover(won)} / 3着内に2頭以上 ${old((s, h) => n3(s, h) >= 2)} → ${cover((s, h) => n3(s, h) >= 2)} / 3着内を全部 ${old((s, h) => n3(s, h) >= 3)} → ${cover((s, h) => n3(s, h) >= 3)}`);
  line("今の★", (x) => x.star); line("10倍以上+展開上位3分の1→仮想最上位(いなければ該当なし)", (x) => x.strict); line("同・いなければ10倍以上の仮想最上位", (x) => x.hole);
  line("  うち、いなくて代わりに選んだ分", (x) => (x.strict ? null : x.any)); line("10倍以上の仮想最上位だけ", (x) => x.any); line("10倍以上の展開最上位だけ", (x) => x.paceTop);
  console.log(`10倍以上から適当に: 3着内 ${pc(avg(l.filter((x) => x.pool.length).map((x) => avg(x.pool.map((h) => +(h.fin <= 3))))))}`);
  // 硬・荒
  const fin = (x) => x.r.h.map((_, i) => ({ rank: x.hs[i].v })), P3 = (x) => [x.hon, x.mate, x.hole].filter(Boolean), ov = (x) => P3(x).filter((h) => h.v <= 4).length;
  const D = {
    "今(4頭の重なり)": (x) => ba.roughnessOf(x.r.p.map((n) => x.r.h.findIndex((y) => y[0] === n)), fin(x))?.level ?? null,
    "新しい3頭(重なり3=硬・1以下=荒)": (x) => (x.hs.length < 5 ? null : ov(x) >= 3 ? "硬" : ov(x) <= 1 ? "荒" : ""),
    "◎の仮想着順(1位=硬・5位以下=荒)": (x) => (x.hs.length < 5 ? null : x.hon.v === 1 ? "硬" : x.hon.v >= 5 ? "荒" : ""),
    "穴馬の仮想着順も見る(◎1〜2位で穴馬5位以下=硬・◎5位以下か穴馬4位以内=荒)": (x) => (x.hs.length < 5 ? null : x.hon.v >= 5 || x.hole?.v <= 4 ? "荒" : x.hon.v <= 2 ? "硬" : ""),
  };
  console.log("# 硬・荒の決め方 | 目印 | レース(割合) | 3連単の中央値(円) | 3連単10万円以上 | 1番人気が3着内 | 1〜3番人気で決着(3着内がすべて) | ◎3着内 | 仮想1位3着内 | 単勝◎回収 | 今の買い目の回収");
  for (const [n, f] of Object.entries(D)) for (const lv of ["硬", "", "荒"]) {
    const s = l.filter((x) => f(x) === lv && x.r.pay.sanrentan?.length); if (!s.length) { console.log(`${n} | ${lv || "無印"} | 0`); continue; }
    const st = s.map((x) => Number(x.r.pay.sanrentan[0].rate) || 0), fav = s.map((x) => x.hs.find((h) => h.pop === 1)).filter(Boolean), M = ba.ADVICE_MAIN[area === "地方" ? "nar" : "jra"];
    const now = s.map((x) => { const m = ba.adviceReturnsOf(ba.adviceRaceOf(x.r.p.map((k) => x.r.h.findIndex((y) => y[0] === k)), fin(x), x.r.h.map((y) => y[0]), x.r.h.map((y) => y[3])), x.r.pay); return M.kinds.every((k) => m[k]) ? sum(M.kinds.map((k, i) => (M.share[i] * m[k].ret) / (m[k].pts * 100))) : null; }).filter((v) => v != null);
    console.log(`${n} | ${lv || "無印"} | ${s.length}(${pc(s.length / l.length)}%) | ${med(st).toLocaleString()} | ${pc(avg(st.map((v) => +(v >= 100000))))} | ${pc(avg(fav.map((h) => +(h.fin <= 3))))} | ${pc(avg(s.map((x) => +x.hs.filter((h) => h.fin <= 3).every((h) => h.pop <= 3))))} | ${pc(avg(s.map((x) => +(x.hon.fin <= 3))))} | ${pc(avg(s.map((x) => +(x.hs.find((h) => h.v === 1)?.fin <= 3))))} | ${pc(avg(s.map((x) => rate(x.r, "tan", [x.hon.hn]) / 100)))} | ${pc(avg(now))}`);
  }
  const a = l.map((x) => [D["今(4頭の重なり)"](x), D["新しい3頭(重なり3=硬・1以下=荒)"](x)]).filter((y) => y[0] != null);
  console.log(`今と新しい3頭で目印が同じ ${pc(avg(a.map((y) => +(y[0] === y[1]))))}%・硬のまま ${a.filter((y) => y[0] === "硬" && y[1] === "硬").length}/${a.filter((y) => y[0] === "硬").length}・荒のまま ${a.filter((y) => y[0] === "荒" && y[1] === "荒").length}/${a.filter((y) => y[0] === "荒").length}`);
  if (area === "地方") continue;
  // 中央の重賞の表(相手は仮想2〜6位+推奨馬)の買い目を、今の4頭と新しい3頭で
  const G = l.filter((x) => x.r.g);
  console.log(`# 中央の重賞 ${G.length}レース。買い目 | 今の4頭: 回収(上位2件を除く)・的中・点数 | 新しい3頭: 同じ`);
  for (const k of ["umarenPicks", "st3", "stPicks"]) {
    const t = (pk) => { const v = G.map((x) => { const race = ba.adviceRaceOf(pk(x).map((n) => x.r.h.findIndex((y) => y[0] === n)), fin(x), x.r.h.map((y) => y[0])); return race && ba.adviceReturnsOf(race, x.r.pay, ba.ADVICE_GRADED_WIDE)[k]; }).filter(Boolean), pts = sum(v.map((y) => y.pts)) * 100, o = v.map((y) => y.ret).sort((p, q) => q - p); return `${pc(sum(o) / pts)}(${pc(sum(o.slice(2)) / pts)})・${pc(avg(o.map((y) => +(y > 0))))}・${avg(v.map((y) => y.pts)).toFixed(1)}`; };
    console.log(`${ba.adviceBetText(k, 5)} | ${t((x) => x.r.p)} | ${t((x) => P3(x).map((h) => h.hn))}`);
  }
}
