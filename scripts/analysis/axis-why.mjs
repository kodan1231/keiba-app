// 夜間の「確かめ」では前の選び方(仮想1位が軸)と今の買い目(◎が軸)の差が無いのに、試算では◎が上だった理由(2026-12-31 ユーザー質問)。
// 同じレース・同じ手順で、式などを作る期間だけを変えて比べる。入力は bet-advice-diff.mjs rows … marks 0000 を FIT_BEFORE=<日付> と FIT_BEFORE=9999 で作った JSON。
// 使い方: node axis-why.mjs <日付より前だけで作った.json> <全部で作った.json> <日付>
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const src = new URL("../../public/bet-advice.js", import.meta.url), tmp = new URL(`../../public/.eval-why-${process.pid}.mjs`, import.meta.url);
// 前の選び方の候補から複勝を外せるようにした写しを読む
fs.writeFileSync(tmp, `${fs.readFileSync(src, "utf8").replace("const kinds = GRADED_KINDS.filter((k) =>", "const kinds = GRADED_KINDS.filter((k) => !globalThis.noFuku || k !== \"fuku\").filter((k) =>")}\nexport { choosePortfolio, portfolioReturn };\n`);
let ba;
try { ba = await import(tmp.href); } finally { fs.unlinkSync(fileURLToPath(tmp)); }
const [, , F1, F2, CUT] = process.argv, avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN), pc = (x) => (x * 100).toFixed(1);
const load = (f) => JSON.parse(fs.readFileSync(f, "utf8")).sort((a, b) => a.date.localeCompare(b.date)).map((r) => {
  const num = r.h.map((x) => x[0]), fh = r.h.map((x) => ({ rank: r.v.indexOf(x[0]) + 1 })), pi = r.p.map((n) => num.indexOf(n)), rough = ba.roughnessOf(pi, fh);
  if (!rough || r.conf == null) return null;
  const m = {};
  for (const [k, v] of Object.entries(ba.adviceReturnsOf(ba.adviceRaceOf(pi, fh, num, r.h.map((x) => x[3])), r.pay))) m[k] = v.ret / (v.pts * 100);
  return { date: r.date, local: r.local, key: `${r.local}|${rough.level}|${r.conf}`, m };
}).filter(Boolean);
const V = [["後の結果を混ぜない", load(F1)], ["後の結果も混ざる(本番の確かめと同じ)", load(F2)]];
for (const [name, all] of V) for (const [span, split] of [[`${CUT} より後`, (l) => [l.filter((r) => r.date < CUT), l.filter((r) => r.date >= CUT)]], ["組ごとの日付の後半(夜間の確かめと同じ区切り)", (l) => { const h = Math.floor(l.length / 2); return [l.slice(0, h), l.slice(h)]; }]]) {
  if (split.length && span.startsWith("組") && name.startsWith("後の結果を混ぜない")) continue;
  const cells = new Map();
  for (const r of all) { if (!cells.has(r.key)) cells.set(r.key, []); cells.get(r.key).push(r); }
  const T = {}, fk = { n: 0, w: 0 };
  const add = (a, n, v) => { if (v == null) return; for (const x of [a, "合計"]) ((T[x] ||= {})[n] ||= []).push(v); };
  for (const l of cells.values()) {
    const [A, B] = split(l), area = l[0].local ? "地方" : "中央", M = ba.ADVICE_MAIN[l[0].local ? "nar" : "jra"];
    globalThis.noFuku = false; const o1 = ba.choosePortfolio(A, 0); globalThis.noFuku = true; const o2 = ba.choosePortfolio(A, 0);
    if (o1) { fk.n += B.length; o1.kinds.forEach((k, i) => { if (k === "fuku") fk.w += B.length * o1.share[i]; }); }
    for (const r of B) {
      add(area, "単勝 仮想1位", r.m.tan); add(area, "単勝 ◎", r.m.tanPick);
      add(area, "前の選び方", o1 && ba.portfolioReturn(r.m, o1.kinds, o1.share)); add(area, "前の選び方(複勝を外す)", o2 && ba.portfolioReturn(r.m, o2.kinds, o2.share));
      add(area, "今の買い目", ba.portfolioReturn(r.m, M.kinds, M.share));
    }
  }
  console.log(`\n# ${name}・${span}。前の選び方の予算のうち複勝 ${pc(fk.w / fk.n)}%`);
  for (const a of ["中央", "地方", "合計"]) console.log(`${a}(${T[a]["単勝 ◎"].length}) | ${Object.entries(T[a]).map(([n, v]) => `${n} ${pc(avg(v))}(的中${pc(avg(v.map((x) => +(x > 0))))}・3倍以上${pc(avg(v.map((x) => +(x >= 3 - 1e-6))))})`).join(" | ")}`);
}
