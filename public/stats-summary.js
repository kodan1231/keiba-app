// ---------- 集計画面「個人成績」の先頭の「総括」(2026-12-29 ユーザー要望。docs/design/stats-rules.md「総括」) ----------
// 夜間の計算が数えた本人の数(GET /api/stats/summary。functions/api/_lib/user-summary.js)から、文章と表をここで組み立てる。
// 「どのような買い方か」「当たったパターン」「外れたパターン」「こうしていれば(同じレース・同じ金額での置き換えの試算)」「直近3か月との違い」。
// 期間は全期間/直近3か月の切り替え。確定したレースが SUMMARY_MIN_RACES 未満なら、数だけ出して文章は出さない。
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
];
let statsSummary = null; // { status: "loading"|"done"|"error", data }
let statsSummaryPeriod = "all";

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
  const s = statsSummaryPeriod === "recent" ? d.recent : d.all;
  if (note) note.textContent = `${d.from || "?"}〜${d.to || "?"} の確定した購入(返還・取りやめを除く)。${d.computed_at ? `${formatSummaryTime(d.computed_at)}に計算。` : ""}人気・着順・払戻は確定したもので、試算は後から見た値です(購入した時点のオッズとは違います)。`;
  if (!s) { el.innerHTML = `<p class="note">直近3か月(${escapeHtml(d.recent_from || "")}以降)の確定した購入はありません。</p>`; return; }
  el.innerHTML = summaryCardsHtml(s) + (s.races < SUMMARY_MIN_RACES
    ? `<p class="note">確定したレースが${s.races}レースのため、文章の総括は${SUMMARY_MIN_RACES}レース以上で出します。</p>`
    : summaryTextHtml(s, statsSummaryPeriod === "all" ? d.recent : null));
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
  if (better.length) advice.push(li(`いちばん効いたのは「${better[0].label}」で、回収率 ${allRate}% → <b>${better[0].rate}%</b>`));
  else advice.push(li(`試した置き換えでは、実際の買い方(${allRate}%)を上回るものはありませんでした`));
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
    + `<div class="summary-block"><h3 class="stats-subheading">こうしていれば(同じレース・同じ金額での試算)</h3>${table}<ul class="summary-list">${advice.join("")}</ul></div>`
    + sec("直近3か月との違い", trend);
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
