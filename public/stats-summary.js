// ---------- 集計画面「個人成績」の先頭の「総括」(2026-12-29 ユーザー要望。docs/design/stats-rules.md「総括」) ----------
// 夜間の計算が数えた本人の数(GET /api/stats/summary。functions/api/_lib/user-summary.js)から、文章と表をここで組み立てる。
// 「どのような買い方か」「当たったパターン」「外れたパターン」「こうしていれば(同じレース・同じ金額での置き換えの試算)」「直近3か月との違い」。
// 2026-12-29〜 「金額の張り方」「券種の置き換え」「相手の数・軸のオッズ」「得意・苦手な条件」「アプリの◎との比較」(ユーザー要望「複勝にすると、では芸がない」)。
//   新しい項目が無い古い保存(次の夜間の計算の前)では、その節を出さない。
// 期間は全期間/直近3か月、場所はすべて/中央/地方(2026-12-29 ユーザー要望)の切り替え。確定したレースが SUMMARY_MIN_RACES 未満なら、数だけ出して文章は出さない。
// stats.js より先に読む(stats.js の loadAndRender が loadStatsSummary を呼ぶ)
const SUMMARY_MIN_RACES = 10;
const SUMMARY_CELL_MIN = 5; // 軸の人気×着順の1つのます目を文章に出す最小のレース数
const SUMMARY_BT_LABEL = { tan: "単勝", fuku: "複勝", wakuren: "枠連", umaren: "馬連", wide: "ワイド", umatan: "馬単", sanrenpuku: "三連複", sanrentan: "三連単" };
const SUMMARY_POP_LABEL = { "1": "1番人気", "2-3": "2〜3番人気", "4-6": "4〜6番人気", "7-": "7番人気以下" };
const SUMMARY_FIN_LABEL = { "1": "1着", "2-3": "2〜3着", "4-5": "4〜5着", "6-": "6着以下" };
const SUMMARY_WEAK_LABEL = { "1-3": "3番人気以内だけ", "4-6": "4〜6番人気まで", "7-9": "7〜9番人気を含む", "10-": "10番人気以下を含む" };
const SUMMARY_WHATIF = [
  ["axis_fuku", "同じ金額を軸の複勝だけに"],
  ["axis_wide", "同じ金額を軸から相手(最大3頭)へのワイドに"],
  ["simple", "単勝・複勝・ワイドの点だけ買う"],
  ["no_trio", "三連複・三連単・馬単を買わない"],
  ["no_long", "7番人気以下を含む組を買わない"],
  ["flat", "全レースに同じ金額で張る(総額は同じ)"],
];
const SUMMARY_COND_MIN = 15; // 得意・苦手な条件に出す最小のレース数
const SUMMARY_COND_DIFF = 10; // 全体の回収率との差(ポイント)がこれ以上の条件だけ
const SUMMARY_REL_LABEL = { lt50: "平均の半分未満", lt100: "平均未満", lt200: "平均〜2倍", ge200: "平均の2倍以上" };
const SUMMARY_CONV = [
  ["trio_to_puku", "三連単 → 同じ3頭の三連複"],
  ["umaren_to_wide", "馬連 → 同じ2頭のワイド"],
  ["wide_to_umaren", "ワイド → 同じ2頭の馬連"],
  ["umatan_to_umaren", "馬単 → 同じ2頭の馬連"],
];
const SUMMARY_PARTNERS_LABEL = { "1-2": "1〜2頭", "3-4": "3〜4頭", "5-6": "5〜6頭", "7-": "7頭以上" };
const SUMMARY_ODDS_LABEL = { "<2": "2倍未満", "2-3": "2〜3倍", "3-5": "3〜5倍", "5-10": "5〜10倍", "10-": "10倍以上" };
const SUMMARY_COND_DIM = { track: "競馬場", class: "クラス", field: "頭数", dist: "距離", surface: "芝・ダート", rnum: "レース番号" };
const SUMMARY_CLASS_LABEL = { debut: "新馬", maiden: "未勝利", "1win": "1勝クラス", "2win": "2勝クラス", "3win": "3勝クラス", open: "オープン・重賞",
  nar_graded: "地方の重賞", nar_a: "地方のA級", nar_b: "地方のB級", nar_c: "地方のC級", nar_young: "地方の2・3歳", nar_other: "地方のその他" };
function summaryCondLabel(dim, k) {
  if (dim === "class") return SUMMARY_CLASS_LABEL[k] || k;
  if (dim === "field") return k.startsWith("-") ? `${k.slice(1)}頭以下` : k.endsWith("-") ? `${k.slice(0, -1)}頭以上` : `${k.replace("-", "〜")}頭`;
  if (dim === "dist") return { "-1400": "1400m以下", "-1800": "1401〜1800m", "-2200": "1801〜2200m", "2201-": "2201m以上" }[k] || k;
  if (dim === "rnum") return `${k.replace("-", "〜")}R`;
  return k;
}
let statsSummary = null; // { status: "loading"|"done"|"error", data }
let statsSummaryPeriod = "all";
let statsSummaryRegion = "all"; // all | jra | nar

const sumRate = (o) => (o && o.a > 0 ? Math.round((o.p / o.a) * 1000) / 10 : null);
const sumPct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
const sumRateText = (o) => { const r = sumRate(o); return r == null ? "-" : `${r}%`; };

function loadStatsSummary() {
  if (statsSummary?.status === "loading") return;
  statsSummary = { status: "loading", data: null };
  renderStatsSummary();
  authedFetch("/api/stats/summary")
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then((data) => { statsSummary = { status: "done", data }; renderStatsSummary(); })
    .catch(() => { statsSummary = { status: "error", data: null }; renderStatsSummary(); });
}

document.querySelectorAll("#summary-region .horse-row-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    statsSummaryRegion = btn.dataset.value;
    document.querySelectorAll("#summary-region .horse-row-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderStatsSummary();
  });
});
document.querySelectorAll("#summary-period .horse-row-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    statsSummaryPeriod = btn.dataset.value;
    document.querySelectorAll("#summary-period .horse-row-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderStatsSummary();
  });
});

function renderStatsSummary() {
  const el = document.getElementById("summary-body");
  const note = document.getElementById("summary-note");
  if (!el) return;
  const st = statsSummary;
  if (!st || st.status === "loading") { el.innerHTML = `<p class="note">読み込み中…</p>`; return; }
  if (st.status === "error") { el.innerHTML = `<p class="note">総括を読み込めませんでした。時間をおいて開き直してください。</p>`; return; }
  const d = st.data;
  if (!d || d.none) { el.innerHTML = `<p class="note">まだ総括がありません。結果の出た購入があれば、毎晩の計算(22時台)で作ります。</p>`; return; }
  const regionLabel = statsSummaryRegion === "jra" ? "中央" : statsSummaryRegion === "nar" ? "地方" : "";
  let base = d;
  if (regionLabel) {
    if (!d.regions) { el.innerHTML = `<p class="note">中央・地方に分けた総括は、次の夜間の計算から出ます。</p>`; return; }
    base = d.regions[statsSummaryRegion];
    if (!base) { el.innerHTML = `<p class="note">${regionLabel}の確定した購入はありません。</p>`; return; }
  }
  const s = statsSummaryPeriod === "recent" ? base.recent : base.all;
  if (note) note.textContent = `${d.from || "?"}〜${d.to || "?"} の確定した購入(返還・取りやめを除く)。${d.computed_at ? `${formatSummaryTime(d.computed_at)}に計算。` : ""}人気・着順・払戻は確定したもので、試算は後から見た値です(購入した時点のオッズとは違います)。`;
  if (!s) { el.innerHTML = `<p class="note">直近3か月(${escapeHtml(d.recent_from || "")}以降)の${regionLabel}の確定した購入はありません。</p>`; return; }
  el.innerHTML = summaryCardsHtml(s) + (s.races < SUMMARY_MIN_RACES
    ? `<p class="note">確定したレースが${s.races}レースのため、文章の総括は${SUMMARY_MIN_RACES}レース以上で出します。</p>`
    : summaryTextHtml(s, statsSummaryPeriod === "all" ? base.recent : null));
}

function formatSummaryTime(iso) {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  return `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

function summaryCardsHtml(s) {
  const card = (label, value, cls = "") => `<div class="overall-card"><span class="overall-label">${label}</span><span class="overall-value ${cls}">${value}</span></div>`;
  const profit = s.payout - s.amount;
  return `<div class="overall-grid">
    ${card("レース数", `${s.races.toLocaleString()}<small>(${s.points.toLocaleString()}点)</small>`)}
    ${card("購入", formatYen(s.amount))}
    ${card("払戻", formatYen(s.payout))}
    ${card("収支", formatSignedYen(profit), profit >= 0 ? "profit-plus" : "profit-minus")}
    ${card("回収率", sumRateText({ a: s.amount, p: s.payout }))}
    ${card("的中したレース", `${sumPct(s.hit_races, s.races)}%`)}
    ${card("プラスのレース", `${sumPct(s.plus_races, s.races)}%`)}
  </div>`;
}

// 文章の部分。recent: 全期間を見ているときの直近3か月(違いの1行に使う)
function summaryTextHtml(s, recent) {
  const total = { a: s.amount, p: s.payout };
  const allRate = sumRate(total);
  const li = (t) => `<li>${t}</li>`;
  const sec = (title, items) => (items.length ? `<div class="summary-block"><h3 class="stats-subheading">${title}</h3><ul class="summary-list">${items.join("")}</ul></div>` : "");
  const bts = Object.entries(s.bt || {}).map(([k, o]) => ({ k, ...o, share: sumPct(o.a, s.amount), rate: sumRate(o) })).sort((a, b) => b.a - a.a);
  const axisTotal = Object.values(s.axis_pop || {}).reduce((t, o) => t + o.r, 0);

  // どのような買い方か
  const how = [];
  if (bts.length) how.push(li(`券種(購入金額の割合): ${bts.slice(0, 4).map((b) => `${SUMMARY_BT_LABEL[b.k] || b.k} ${b.share}%`).join("・")}`));
  how.push(li(`1レースあたり 平均 ${Math.round(s.points / s.races)}点・${formatYen(Math.round(s.amount / s.races / 100) * 100)}`));
  const multi = Object.entries(s.race_bt || {}).filter(([k]) => Number(k) >= 3).reduce((t, [, o]) => t + o.r, 0);
  if (multi) how.push(li(`3つ以上の券種を重ねたレースが ${sumPct(multi, s.races)}%(${multi}レース)`));
  if (axisTotal) {
    const parts = ["1", "2-3", "4-6", "7-"].filter((k) => s.axis_pop?.[k]).map((k) => `${SUMMARY_POP_LABEL[k]} ${sumPct(s.axis_pop[k].r, axisTotal)}%`);
    how.push(li(`軸(いちばん金額を乗せた馬)の人気: ${parts.join("・")}`));
    const inTop = ["1", "2-3"].reduce((t, k) => t + (s.axis_fin?.[k]?.r || 0), 0);
    how.push(li(`軸が3着以内に来たレース: ${sumPct(inTop, axisTotal)}%`));
  }
  const trio = Object.entries(s.trio_points || {}).sort((a, b) => b[1].a - a[1].a)[0];
  if (trio) how.push(li(`三連系は1レース ${trioPointsLabel(trio[0])}がいちばん多い(三連系の購入の ${sumPct(trio[1].a, Object.values(s.trio_points).reduce((t, o) => t + o.a, 0))}%)`));

  // 当たったパターン
  const hit = [];
  const axisIn = mergeStats([s.axis_fin?.["1"], s.axis_fin?.["2-3"]]);
  if (axisIn.r) hit.push(li(`軸が3着以内に来たレースは回収率 <b>${sumRateText(axisIn)}</b>(${axisIn.r}レース)`));
  const cells = Object.entries(s.axis_pop_fin || {}).map(([k, o]) => ({ k, ...o, rate: sumRate(o) })).filter((c) => c.r >= SUMMARY_CELL_MIN);
  for (const c of cells.filter((c) => c.rate >= 100).sort((a, b) => b.rate - a.rate).slice(0, 3)) hit.push(li(`${cellLabel(c.k)}: ${c.r}レース・回収率 ${c.rate}%`));
  const goodBt = bts.filter((b) => b.share >= 5 && b.rate != null && b.rate > allRate).sort((a, b) => b.rate - a.rate).slice(0, 2);
  if (goodBt.length) hit.push(li(`回収率の高い券種: ${goodBt.map((b) => `${SUMMARY_BT_LABEL[b.k] || b.k} ${b.rate}%`).join("・")}(全体 ${allRate}%)`));
  const weakGood = s.weak_pop?.["1-3"];
  if (weakGood?.a > 0 && sumRate(weakGood) > allRate) hit.push(li(`組の馬が全部3番人気以内の点は回収率 ${sumRateText(weakGood)}`));
  if (s.top_hits?.length) hit.push(li(`払戻の大きかったレース: ${s.top_hits.map((h) => `${escapeHtml(String(h.date || "").slice(5).replace("-", "/"))} ${escapeHtml(h.track || "")}${h.race_number || ""}R(${formatYen(h.amount)} → ${formatYen(h.payout)})`).join("、")}`));

  // 外れたパターン
  const miss = [];
  const out = s.axis_out;
  if (out?.r) miss.push(li(`軸が4着以下のレース: ${out.r}レースで購入の ${sumPct(out.a, s.amount)}%(${formatYen(out.a)})を使い、回収率 <b>${sumRateText(out)}</b>`));
  for (const c of cells.filter((c) => c.rate < 50).sort((a, b) => (b.a - b.p) - (a.a - a.p)).slice(0, 2)) miss.push(li(`${cellLabel(c.k)}: ${c.r}レース・${formatYen(c.a)}・回収率 ${c.rate}%`));
  if (s.axis_in_loss?.r) miss.push(li(`軸が3着以内なのに回収率100%未満だったレース: ${s.axis_in_loss.r}レース(相手が抜けた・点数が多く取りがみになった)`));
  const badBt = bts.filter((b) => b.share >= 3 && b.rate != null && b.rate < allRate - 5).sort((a, b) => a.rate - b.rate).slice(0, 3);
  if (badBt.length) miss.push(li(`回収率の低い券種: ${badBt.map((b) => `${SUMMARY_BT_LABEL[b.k] || b.k} ${b.rate}%`).join("・")}`));
  const longShot = s.weak_pop?.["10-"];
  if (longShot?.a > 0 && sumPct(longShot.a, s.amount) >= 3 && sumRate(longShot) < allRate) miss.push(li(`10番人気以下を含む組: 購入の ${sumPct(longShot.a, s.amount)}%・回収率 ${sumRateText(longShot)}`));
  const trioBad = Object.entries(s.trio_points || {}).map(([k, o]) => ({ k, ...o, rate: sumRate(o) })).filter((o) => o.r >= SUMMARY_CELL_MIN).sort((a, b) => a.rate - b.rate)[0];
  const trioBest = Object.entries(s.trio_points || {}).map(([k, o]) => ({ k, ...o, rate: sumRate(o) })).filter((o) => o.r >= SUMMARY_CELL_MIN).sort((a, b) => b.rate - a.rate)[0];
  if (trioBad && trioBest && trioBest.rate - trioBad.rate >= 10) miss.push(li(`三連系は1レース ${trioPointsLabel(trioBad.k)}のとき回収率 ${trioBad.rate}%(${trioPointsLabel(trioBest.k)}なら ${trioBest.rate}%)`));

  // こうしていれば
  const rows = SUMMARY_WHATIF.map(([k, label]) => ({ k, label, o: s.whatif?.[k] })).filter((x) => x.o && x.o.a > 0).map((x) => ({ ...x, rate: sumRate(x.o) }));
  rows.sort((a, b) => b.rate - a.rate);
  const better = rows.filter((x) => x.rate > allRate);
  const table = rows.length ? `<div class="table-wrap"><table class="stats-table summary-whatif"><thead><tr><th>変え方</th><th>購入</th><th>回収率</th><th>実際との差</th></tr></thead><tbody>
    <tr class="summary-actual"><td>実際</td><td>${formatYen(s.amount)}</td><td>${allRate}%</td><td>-</td></tr>
    ${rows.map((x) => `<tr><td>${x.label}</td><td>${formatYen(x.o.a)}</td><td>${x.rate}%</td><td class="${x.rate > allRate ? "profit-plus" : "profit-minus"}">${x.rate > allRate ? "+" : ""}${Math.round((x.rate - allRate) * 10) / 10}</td></tr>`).join("")}
  </tbody></table></div>` : "";
  const advice = [];
  // 具体的な買い方は下の「おすすめの買い方」(summaryPlanHtml)。ここは傾向の一言だけ
  if (!better.length) advice.push(li(`試した置き換えでは、実際の買い方(${allRate}%)を上回るものはありませんでした`));
  if (out?.r && axisIn.r && sumRate(axisIn) >= 90 && sumRate(out) < 40) advice.push(li(`軸が来たレースは取れています。損は軸が来なかったレースから出ているので、軸に自信の無いレースは金額を下げるか見送ると効きます`));
  if (s.axis_in_loss?.r && axisIn.r && s.axis_in_loss.r / axisIn.r >= 0.3) advice.push(li(`軸が来ても取りがみ・相手抜けが ${sumPct(s.axis_in_loss.r, axisIn.r)}% あります。相手を広げるより、複勝・ワイドなど軸だけで取れる券種に寄せると安定します`));

  // 直近3か月との違い(全期間を見ているとき)
  const trend = [];
  if (recent && recent.races >= SUMMARY_MIN_RACES) {
    const rr = sumRate({ a: recent.amount, p: recent.payout });
    const diff = Math.round((rr - allRate) * 10) / 10;
    trend.push(li(`直近3か月は ${recent.races}レース・回収率 <b>${rr}%</b>(全期間より ${diff >= 0 ? "+" : ""}${diff})`));
    const changes = Object.entries(recent.bt || {}).map(([k, o]) => {
      const a = s.bt?.[k];
      return { k, share: sumPct(o.a, recent.amount), shareAll: a ? sumPct(a.a, s.amount) : 0, rate: sumRate(o), rateAll: sumRate(a) };
    }).filter((c) => Math.abs(c.share - c.shareAll) >= 5).sort((a, b) => Math.abs(b.share - b.shareAll) - Math.abs(a.share - a.shareAll)).slice(0, 2);
    for (const c of changes) trend.push(li(`${SUMMARY_BT_LABEL[c.k] || c.k}の割合が ${c.shareAll}% → ${c.share}%(回収率 ${c.rateAll ?? "-"}% → ${c.rate ?? "-"}%)`));
  }

  return sec("どのような買い方か", how) + sec("当たったパターン", hit) + sec("外れたパターン", miss)
    + summaryStakeHtml(s, allRate, li, sec)
    + summaryConvHtml(s)
    + summaryPartnersOddsHtml(s, allRate)
    + summaryCondsHtml(s, allRate, li, sec)
    + summaryPickHtml(s, li, sec)
    + `<div class="summary-block"><h3 class="stats-subheading">こうしていれば(同じレース・同じ金額での試算)</h3>${table}<ul class="summary-list">${advice.join("")}</ul></div>`
    + summaryPlanHtml(s)
    + sec("直近3か月との違い", trend);
}

// おすすめの買い方(2026-12-29 ユーザー要望「改善案をもっと具体的な買い方の提案に」。functions/api/_lib/user-summary.js の plan)。
// 1レースの予算を一定にし、軸・相手の選び方は本人のままで、前半・後半の両方で「今の買い方を同じ金額で」を上回った買い方だけを、予算の例つきで出す
const yen100 = (v) => formatYen(Math.max(100, Math.round(v / 100) * 100));
const SUMMARY_PLAN = {
  act_puku: { name: "三連単を三連複に", how: () => "今の買い方のまま、三連単は同じ馬の組み合わせを三連複で、馬単は馬連で買う(同じ組の三連単を何点も買っていたなら1点にまとめる)" },
  fuku: { name: "軸の複勝だけ", how: (b) => `軸の複勝に ${yen100(b)}` },
  tanfuku: { name: "軸の単勝・複勝", how: (b) => `軸の単勝 ${yen100(b / 2)}・複勝 ${yen100(b / 2)}` },
  wide3: { name: "軸からワイド3点", how: (b) => `軸から相手の上位3頭へワイド3点(各 ${yen100(b / 3)})` },
  umaren3: { name: "軸から馬連3点", how: (b) => `軸から相手の上位3頭へ馬連3点(各 ${yen100(b / 3)})` },
  trio4: { name: "三連複 軸1頭流し", how: (b) => `三連複を軸1頭流し・相手の上位4頭で6点(各 ${yen100(b / 6)})` },
  fuku_wide: { name: "軸の複勝+ワイド", how: (b) => `軸の複勝 ${yen100(b / 2)}+軸から相手の上位3頭へワイド3点(各 ${yen100(b / 6)})` },
  mix_fuku: { name: "半分を軸の複勝に", how: (b) => `軸の複勝に ${yen100(b / 2)}、残りの ${yen100(b / 2)} で今の買い方(点数を半分に絞る)` },
  mix_tanfuku: { name: "半分を軸の単勝・複勝に", how: (b) => `軸の単勝・複勝に各 ${yen100(b / 4)}、残りの ${yen100(b / 2)} で今の買い方(点数を半分に絞る)` },
  mix_fuku_puku: { name: "半分を軸の複勝に+三連単を三連複に", how: (b) => `軸の複勝に ${yen100(b / 2)}、残りの ${yen100(b / 2)} で今の買い方(三連単は三連複に、点数を半分に絞る)` },
};
function summaryPlanHtml(s) {
  const pl = s.plan;
  if (!pl || !pl.options?.act) return "";
  const act = pl.options.act, base = pl.base;
  const budget = Math.max(100, Math.round(s.amount / s.races / 100) * 100);
  const passes = (o) => o && o.a > act.a && o.b > act.b;
  const cands = Object.entries(pl.options).filter(([k, o]) => k !== "act" && SUMMARY_PLAN[k] && passes(o))
    .map(([k, o]) => ({ k, o, min: Math.min(o.a, o.b) })).sort((x, y) => y.min - x.min);
  // 「複勝だけ」は芸が無いので、ほかに通った買い方があれば2番目以降に回す
  if (cands.length > 1 && cands[0].k === "fuku") cands.push(cands.shift());
  const items = [];
  const upA = base.a != null && act.a > base.a, upB = base.b != null && act.b > base.b;
  const stakeTail = upA && upB ? "今の買い方のままでも回収率が上がります" : upA || upB ? "片方の期間だけで上がりました(大きく張ったレースの当たり外れで差が出ています)" : "今の買い方では金額を一定にしても回収率は上がりませんでした。下の買い方と合わせて使います";
  items.push(`<li><b>1レースの予算を ${formatYen(budget)} に決めて、どのレースも同じ金額で買う</b>(負けている日も増やさない)。${stakeTail}(前半 ${base.a}% → ${act.a}%・後半 ${base.b}% → ${act.b}%)</li>`);
  if (cands.length) {
    const top = cands[0];
    items.push(`<li><b>買い方: ${SUMMARY_PLAN[top.k].name}</b> — ${SUMMARY_PLAN[top.k].how(budget)}。軸と相手の選び方は今のまま。同じ金額で前半 ${top.o.a}%・後半 ${top.o.b}%(今の買い方は ${act.a}%・${act.b}%)</li>`);
  } else {
    items.push(`<li>試した買い方(複勝・単複・ワイド・馬連・三連複・その組み合わせ)では、前半・後半の両方で今の買い方を上回るものはありませんでした。買い方は今のままで、予算を一定にするのがいちばん効きます</li>`);
  }
  const rows = cands.slice(0, 4);
  const table = rows.length > 1 ? `<div class="table-wrap"><table class="stats-table summary-whatif"><thead><tr><th>ほかの候補(1レース ${formatYen(budget)})</th><th>前半</th><th>後半</th></tr></thead><tbody>
    <tr class="summary-actual"><td>今の買い方(同じ金額)</td><td>${act.a}%</td><td>${act.b}%</td></tr>
    ${rows.slice(1).map((x) => `<tr><td>${SUMMARY_PLAN[x.k].how(budget)}</td><td>${x.o.a}%</td><td>${x.o.b}%</td></tr>`).join("")}</tbody></table></div>` : "";
  return `<div class="summary-block"><h3 class="stats-subheading">おすすめの買い方</h3><ul class="summary-list">${items.join("")}</ul>${table}
    <p class="note">${pl.races}レースを日付で前半(〜${escapeHtml(pl.split_date || "")}の前)・後半に分け、両方で「今の買い方を同じ金額で」を上回った買い方だけを出しています(後から選んだ分だけよく見えるのを避けるため)。確定の払戻での試算です。</p></div>`;
}

// 小さな表(区分・レース数・回収率)。rows: [{ label, o }]
function summaryMiniTable(head, rows) {
  if (!rows.length) return "";
  return `<div class="table-wrap"><table class="stats-table summary-mini"><thead><tr><th>${head}</th><th>レース</th><th>購入</th><th>回収率</th></tr></thead><tbody>
    ${rows.map((x) => `<tr><td>${x.label}</td><td>${x.o.r}</td><td>${formatYen(x.o.a)}</td><td>${sumRateText(x.o)}</td></tr>`).join("")}</tbody></table></div>`;
}

// 金額の張り方(濃淡・全レース同じ金額なら・追い上げ)
function summaryStakeHtml(s, allRate, li, sec) {
  if (!s.race_amount_rel) return "";
  const rows = ["lt50", "lt100", "lt200", "ge200"].filter((k) => s.race_amount_rel[k]).map((k) => ({ label: SUMMARY_REL_LABEL[k], o: s.race_amount_rel[k] }));
  const items = [];
  const lo = mergeStats([s.race_amount_rel.lt50, s.race_amount_rel.lt100]), hi = mergeStats([s.race_amount_rel.lt200, s.race_amount_rel.ge200]);
  const flat = sumRate(s.whatif?.flat);
  if (lo.r >= SUMMARY_CELL_MIN && hi.r >= SUMMARY_CELL_MIN) {
    const lr = sumRate(lo), hr = sumRate(hi);
    if (hr < lr - 5) items.push(li(`平均より多く張ったレースは回収率 <b>${hr}%</b>、少なく張ったレースは <b>${lr}%</b>。自信の濃淡が結果と逆になっています${flat != null ? `(全レース同じ金額なら ${flat}%)` : ""}`));
    else if (hr > lr + 5) items.push(li(`平均より多く張ったレースは回収率 <b>${hr}%</b>、少なく張ったレースは ${lr}%。濃淡のつけ方は合っています`));
    else items.push(li(`多く張ったレース(${hr}%)と少なく張ったレース(${lr}%)の回収率に大きな差はありません`));
  }
  const t = s.tilt;
  if (t && t.after_loss.r >= SUMMARY_CELL_MIN && t.after_win.r >= SUMMARY_CELL_MIN) {
    const la = Math.round(t.after_loss.a / t.after_loss.r / 100) * 100, wa = Math.round(t.after_win.a / t.after_win.r / 100) * 100;
    const lr = sumRate(t.after_loss), wr = sumRate(t.after_win);
    let tail = "";
    if (la > wa * 1.2 && lr < wr) tail = "。負けを取り返そうとして金額が増え、回収率も下がっています";
    else if (la > wa * 1.2) tail = "。負けているときに金額が増えています";
    items.push(li(`同じ日の中で、それまで負けているときの次のレースは平均 ${formatYen(la)}・回収率 ${sumRateText(t.after_loss)}、勝っているときは ${formatYen(wa)}・${sumRateText(t.after_win)}${tail}`));
  }
  if (!rows.length && !items.length) return "";
  return `<div class="summary-block"><h3 class="stats-subheading">金額の張り方</h3>${summaryMiniTable(`そのレースの金額(1レース平均 ${formatYen(Math.round(s.amount / s.races / 100) * 100)})`, rows)}<ul class="summary-list">${items.join("")}</ul></div>`;
}

// 券種の置き換え(同じ金額)
function summaryConvHtml(s) {
  if (!s.conv) return "";
  const rows = SUMMARY_CONV.map(([k, label]) => ({ k, label, o: s.conv[k] })).filter((x) => x.o && x.o.a > 0);
  if (!rows.length) return "";
  const rate = (o, key) => Math.round((o[key] / o.a) * 1000) / 10;
  const best = rows.map((x) => ({ ...x, gain: rate(x.o, "p") - rate(x.o, "base_p") })).filter((x) => x.gain >= 5 && x.o.a >= s.amount * 0.03).sort((a, b) => b.gain - a.gain)[0];
  const note = best
    ? `<ul class="summary-list"><li>${best.label}にしていたら、その分の回収率は ${rate(best.o, "base_p")}% → <b>${rate(best.o, "p")}%</b>${best.k === "trio_to_puku" ? "。3頭は来ていて、着順の当て分けで落としているレースが多いということです" : best.k === "umaren_to_wide" ? "。2頭のうち片方が3着のレースを取り逃しています" : ""}</li></ul>`
    : "";
  return `<div class="summary-block"><h3 class="stats-subheading">券種の置き換え(同じ馬・同じ金額)</h3><div class="table-wrap"><table class="stats-table summary-whatif"><thead><tr><th>置き換え</th><th>対象の購入</th><th>実際</th><th>置き換え後</th></tr></thead><tbody>
    ${rows.map((x) => { const b = rate(x.o, "base_p"), a = rate(x.o, "p"); return `<tr><td>${x.label}</td><td>${formatYen(x.o.a)}</td><td>${b}%</td><td class="${a > b ? "profit-plus" : "profit-minus"}">${a}%</td></tr>`; }).join("")}
  </tbody></table></div>${note}</div>`;
}

// 相手の数・軸のオッズ
function summaryPartnersOddsHtml(s, allRate) {
  if (!s.partners && !s.axis_odds) return "";
  const pr = ["1-2", "3-4", "5-6", "7-"].filter((k) => s.partners?.[k]).map((k) => ({ label: SUMMARY_PARTNERS_LABEL[k], o: s.partners[k] }));
  const orows = ["<2", "2-3", "3-5", "5-10", "10-"].filter((k) => s.axis_odds?.[k]).map((k) => ({ label: SUMMARY_ODDS_LABEL[k], o: s.axis_odds[k] }));
  const items = [];
  const pick = (rows) => rows.filter((x) => x.o.r >= SUMMARY_CELL_MIN).map((x) => ({ ...x, rate: sumRate(x.o) }));
  const pp = pick(pr), op = pick(orows);
  if (pp.length >= 2) {
    const b = [...pp].sort((a, c) => c.rate - a.rate)[0], w = [...pp].sort((a, c) => a.rate - c.rate)[0];
    if (b.rate - w.rate >= 10) items.push(`<li>相手が${b.label}のときは回収率 <b>${b.rate}%</b>、${w.label}のときは ${w.rate}%${pr.findIndex((x) => x.label === w.label) > pr.findIndex((x) => x.label === b.label) ? "。相手を広げすぎると落ちています" : ""}</li>`);
  }
  if (op.length >= 2) {
    const fav = op.find((x) => x.label === SUMMARY_ODDS_LABEL["<2"]);
    if (fav && fav.rate < allRate) items.push(`<li>軸の単勝オッズが2倍未満のレースは回収率 ${fav.rate}%。軸は来やすくても配当が安く、券種や点数を重ねると取りがみになりやすいレースです</li>`);
    const b = [...op].sort((a, c) => c.rate - a.rate)[0];
    if (b.rate >= allRate + 10) items.push(`<li>軸の単勝オッズが${b.label}のレースがいちばんよく、回収率 <b>${b.rate}%</b></li>`);
  }
  return `<div class="summary-block"><h3 class="stats-subheading">相手の数・軸のオッズ</h3><div class="summary-two">${summaryMiniTable("相手(軸以外に乗せた馬)", pr)}${summaryMiniTable("軸の単勝オッズ(確定)", orows)}</div>${items.length ? `<ul class="summary-list">${items.join("")}</ul>` : ""}</div>`;
}

// 得意・苦手な条件(競馬場・クラス・頭数・距離・芝ダ・レース番号。レース数 SUMMARY_COND_MIN 以上で、全体との差が SUMMARY_COND_DIFF 以上)
function summaryCondsHtml(s, allRate, li, sec) {
  if (!s.conds) return "";
  const all = [];
  for (const [dim, m] of Object.entries(s.conds)) for (const [k, o] of Object.entries(m || {})) {
    if (o.r < SUMMARY_COND_MIN) continue;
    all.push({ dim, k, o, rate: sumRate(o) });
  }
  const text = (x) => `${SUMMARY_COND_DIM[x.dim]} ${escapeHtml(summaryCondLabel(x.dim, x.k))}: ${x.o.r}レース・回収率 ${x.rate}%`;
  const good = all.filter((x) => x.rate >= allRate + SUMMARY_COND_DIFF).sort((a, b) => b.rate - a.rate).slice(0, 4);
  const bad = all.filter((x) => x.rate <= allRate - SUMMARY_COND_DIFF).sort((a, b) => (b.o.a - b.o.p) - (a.o.a - a.o.p)).slice(0, 4);
  const items = [];
  if (good.length) items.push(li(`得意: ${good.map(text).join("/")}`));
  if (bad.length) items.push(li(`苦手: ${bad.map(text).join("/")}`));
  if (bad.length) items.push(li("苦手な条件のレースは、見送るか金額を下げると回収率が上がります(数の少ない条件は偶然の差もあります)"));
  return sec(`得意・苦手な条件(${SUMMARY_COND_MIN}レース以上・全体 ${allRate}% との差が${SUMMARY_COND_DIFF}ポイント以上)`, items);
}

// アプリの推奨馬の◎との比較(結果登録の直前の印の記録があるレースだけ)
function summaryPickHtml(s, li, sec) {
  const pk = s.pick;
  if (!pk || pk.same.r + pk.diff.r < SUMMARY_MIN_RACES) return "";
  const items = [li(`◎と同じ馬を軸にしたレース: ${pk.same.r}レース・回収率 ${sumRateText(pk.same)}/違う馬を軸にしたレース: ${pk.diff.r}レース・回収率 ${sumRateText(pk.diff)}`)];
  if (pk.diff.r >= SUMMARY_CELL_MIN && pk.diff.a > 0) {
    const own = Math.round((pk.diff.own_p / pk.diff.a) * 1000) / 10, hon = Math.round((pk.diff.hon_p / pk.diff.a) * 1000) / 10;
    items.push(li(`違う馬を軸にしたレースで同じ金額を複勝にしていたら: 自分の軸 <b>${own}%</b>/◎ ${hon}%。${own > hon + 5 ? "◎を外した判断は当たっていました" : own < hon - 5 ? "◎に乗っていたほうがよかったレースが多くあります" : "どちらでも大きな差はありません"}`));
  }
  return sec("アプリの推奨馬の◎との比較(結果登録の直前の印があるレースだけ)", items);
}

function mergeStats(list) {
  const o = { r: 0, a: 0, p: 0, h: 0 };
  for (const x of list) if (x) { o.r += x.r; o.a += x.a; o.p += x.p; o.h += x.h || 0; }
  return o;
}
function cellLabel(k) {
  const [p, f] = k.split("|");
  return `${SUMMARY_POP_LABEL[p] || p}の軸が${SUMMARY_FIN_LABEL[f] || f}`;
}
function trioPointsLabel(k) {
  return k.endsWith("-") ? `${k.slice(0, -1)}点以上` : `${k.replace("-", "〜")}点`;
}
