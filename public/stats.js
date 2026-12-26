// ---------- 上の段: 個人成績/ランキング(2026-12-12 ユーザー要望。docs/design/stats-rules.md「ランキング」) ----------
// 個人成績の中は今までのタブ(下の段)。ランキングは初めて開いたときに1回だけ GET /api/stats/ranking を読む(夜間に数えた1行)
let rankingData = null; // { status: "loading"|"done"|"error", data }
let rankingPeriod = "all";
let rankingBetType = "tan"; // 馬券別の券種(2026-12-12)
document.querySelectorAll(".stats-top-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".stats-top-tab").forEach((t) => t.classList.toggle("active", t === tab));
    const ranking = tab.dataset.top === "ranking";
    document.getElementById("stats-personal").hidden = ranking;
    document.getElementById("stats-ranking").hidden = !ranking;
    if (ranking) loadRanking();
  });
});
document.querySelectorAll("#ranking-period-filter .horse-row-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    rankingPeriod = btn.dataset.value;
    document.querySelectorAll("#ranking-period-filter .horse-row-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderRanking();
  });
});

function loadRanking() {
  if (rankingData) { renderRanking(); return; }
  rankingData = { status: "loading", data: null };
  renderRanking();
  authedFetch("/api/stats/ranking")
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then((data) => { rankingData = { status: "done", data }; renderRanking(); })
    .catch(() => { rankingData = null; renderRanking(true); });
}

function renderRanking(failed = false) {
  const note = document.getElementById("ranking-note");
  const hitTable = document.getElementById("ranking-hit-table");
  const rateTable = document.getElementById("ranking-rate-table");
  if (!note || !hitTable || !rateTable) return;
  const empty = (msg) => {
    hitTable.innerHTML = rateTable.innerHTML = `<tr><td class="table-empty">${escapeHtml(msg)}</td></tr>`;
    for (const id of ["ranking-bt-share-table", "ranking-bt-hit-table", "ranking-bt-rate-table", ...POPULAR_TABLES.map((x) => x[1])]) { const t = document.getElementById(id); if (t) t.innerHTML = ""; }
    const pn = document.getElementById("ranking-popular-note"); if (pn) pn.textContent = "";
  };
  if (failed) { note.textContent = ""; empty("読み込めませんでした(もう一度タブを開くと読み直します)"); return; }
  if (!rankingData || rankingData.status === "loading") { note.textContent = ""; empty("読み込み中…"); return; }
  const d = rankingData.data || {};
  if (d.none) { note.textContent = ""; empty("まだ集計されていません(毎晩の計算で作ります)"); return; }
  const periodLabel = { all: "通算", year: `${d.year}年`, month: `${String(d.month || "").replace("-", "年")}月` }[rankingPeriod];
  const at = d.computed_at ? new Date(d.computed_at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  note.textContent = `${periodLabel}。結果の出たレースを${d.min_races}レース以上買った人だけ。的中率はレース単位(1枚でも当たれば的中)、` +
    `回収率は払戻(確定分)÷購入。アプリでの購入とCSV取込の両方を数えます。毎晩まとめて集計(${at}時点)。`;
  const rows = (d.periods && d.periods[rankingPeriod]) || [];
  if (!rows.length) { empty("載せられる人がいません"); renderPopularRanking(d); return; }
  const table = (sorted, key) => {
    let rank = 0, prev = null;
    const body = sorted.map((r, i) => {
      const v = r[key];
      if (v !== prev) { rank = i + 1; prev = v; }
      const mine = r.name === d.me;
      return `<tr class="${mine ? "ranking-me" : ""}"><td>${rank}</td><td class="table-name">${escapeHtml(r.name)}${mine ? "(自分)" : ""}</td>` +
        `<td>${key === "hit_rate" ? `<strong>${r.hit_rate}%</strong>` : `${r.hit_rate}%`}</td>` +
        `<td>${key === "rate" ? `<strong>${r.rate != null ? r.rate + "%" : "-"}</strong>` : (r.rate != null ? r.rate + "%" : "-")}</td>` +
        `<td>${r.races}</td></tr>`;
    }).join("");
    return `<tr><th>順位</th><th>ユーザー</th><th>的中率</th><th>回収率</th><th>レース数</th></tr>${body}`;
  };
  hitTable.innerHTML = table([...rows].sort((a, b) => b.hit_rate - a.hit_rate || b.races - a.races), "hit_rate");
  rateTable.innerHTML = table([...rows].sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1) || b.races - a.races), "rate");
  renderBetTypeRanking(d, rows);
  renderPopularRanking(d);
}

// よく買われた騎手・馬(2026-12-14 ユーザー要望。docs/design/stats-rules.md「ランキング」)。登録者全員の購入の合計で、夜間に数えた popular[期間]。
// 購入額 = その騎手・馬を含む馬券の購入金額の合計(複数の馬・騎手が絡む馬券はそれぞれに全額)。購入回数 = 買われたレースの数(何人・何点でも1レース1回)
const POPULAR_TABLES = [
  ["jockey_amount", "ranking-pop-jockey-amount", "騎手", "amount"],
  ["jockey_races", "ranking-pop-jockey-races", "騎手", "races"],
  ["horse_amount", "ranking-pop-horse-amount", "馬", "amount"],
  ["horse_races", "ranking-pop-horse-races", "馬", "races"],
];
function renderPopularRanking(d) {
  const note = document.getElementById("ranking-popular-note");
  const pop = d.popular && d.popular[rankingPeriod];
  if (note) {
    note.textContent = pop
      ? "登録者全員の購入(アプリでの購入とCSV取込)の合計。購入額はその騎手・馬を含む馬券の金額の合計(複数の馬・騎手が絡む馬券はそれぞれに全額)、購入回数は買われたレースの数(何人が何点買っても1レース1回)。枠連は数えません。"
      : "次の集計から出ます。";
  }
  for (const [key, id, label, sortKey] of POPULAR_TABLES) {
    const t = document.getElementById(id);
    if (!t) continue;
    const list = (pop && pop[key]) || [];
    if (!list.length) { t.innerHTML = pop ? `<tr><td class="table-empty">データがありません</td></tr>` : ""; continue; }
    let rank = 0, prev = null;
    const body = list.map((x, i) => {
      if (x[sortKey] !== prev) { rank = i + 1; prev = x[sortKey]; }
      const amount = sortKey === "amount" ? `<strong>${formatYen(x.amount)}</strong>` : formatYen(x.amount);
      const races = sortKey === "races" ? `<strong>${x.races}</strong>` : x.races;
      return `<tr><td>${rank}</td><td class="table-name">${escapeHtml(x.name)}</td><td>${amount}</td><td>${races}</td></tr>`;
    }).join("");
    t.innerHTML = `<tr><th>順位</th><th>${label}</th><th>購入額</th><th>購入回数</th></tr>${body}`;
  }
}

// 馬券別のランキング(2026-12-12 ユーザー要望。docs/design/stats-rules.md「ランキング」)。各行の bt[券種] を使う。
// 購入比率 = その券種の購入金額 ÷ その人の全購入金額(その券種を買った人だけ)。的中率・回収率はその券種で結果の出たレースが min_races 以上の人だけ
function renderBetTypeRanking(d, rows) {
  const filter = document.getElementById("ranking-bettype-filter");
  const note = document.getElementById("ranking-bettype-note");
  const ids = { share: "ranking-bt-share-table", hit_rate: "ranking-bt-hit-table", rate: "ranking-bt-rate-table" };
  const tables = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, document.getElementById(id)]));
  if (!filter || !note || Object.values(tables).some((t) => !t)) return;
  filter.innerHTML = BET_TYPE_ORDER.map((k) => `<button type="button" class="horse-row-btn${k === rankingBetType ? " active" : ""}" data-value="${k}">${escapeHtml(betTypeLabel(k))}</button>`).join("");
  filter.querySelectorAll(".horse-row-btn").forEach((btn) => btn.addEventListener("click", () => {
    rankingBetType = btn.dataset.value;
    renderBetTypeRanking(d, rows);
  }));
  const label = betTypeLabel(rankingBetType);
  note.textContent = `購入比率は${label}の購入金額 ÷ その人の全購入金額(${label}を買った人だけ)。的中率・回収率は${label}で結果の出たレースを${d.min_races}レース以上買った人だけ(的中率は${label}の馬券が当たったレースの割合)。レース数は${label}を買ったレース。`;
  const items = rows.filter((r) => r.bt && r.bt[rankingBetType]).map((r) => ({ name: r.name, ...r.bt[rankingBetType] }));
  const pct = (v) => (v != null ? v + "%" : "-");
  const render = (key) => {
    const list = items.filter((x) => x[key] != null).sort((a, b) => b[key] - a[key] || b.races - a.races);
    if (!list.length) return `<tr><td class="table-empty">載せられる人がいません</td></tr>`;
    let rank = 0, prev = null;
    const body = list.map((x, i) => {
      if (x[key] !== prev) { rank = i + 1; prev = x[key]; }
      const mine = x.name === d.me;
      const cell = (k) => (k === key ? `<strong>${pct(x[k])}</strong>` : pct(x[k]));
      return `<tr class="${mine ? "ranking-me" : ""}"><td>${rank}</td><td class="table-name">${escapeHtml(x.name)}${mine ? "(自分)" : ""}</td>` +
        `<td>${cell("share")}</td><td>${cell("hit_rate")}</td><td>${cell("rate")}</td><td>${x.races}</td></tr>`;
    }).join("");
    return `<tr><th>順位</th><th>ユーザー</th><th>購入比率</th><th>的中率</th><th>回収率</th><th>レース数</th></tr>${body}`;
  };
  for (const [key, t] of Object.entries(tables)) t.innerHTML = render(key);
}

// ---------- タブ切り替え ----------
document.querySelectorAll(".stats-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".stats-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    const target = tab.dataset.tab;
    document.querySelectorAll(".stats-panel").forEach((panel) => {
      panel.hidden = panel.dataset.panel !== target;
    });
  });
});

// ---------- 集計ロジック ----------

// グループ(レース/競馬場/騎手)ごとの購入・払戻・収支を計算する共通関数。
// 未確定の馬券も購入額はすでに支払い済みとして収支に反映する(結果が出るまでは暫定的にマイナス計上)。
function computeGroupStats(tickets) {
  // 未確定(払戻未入力)の馬券も、購入した時点で金額を支払い済みとして収支に反映する。
  // 実際の財布・口座残高のイメージ: 結果が出るまでは実質マイナス表示になり、
  // 払戻が確定するごとにプラス方向へ補正されていく(README「収支・回収率の考え方」参照)。
  const settled = tickets.filter((t) => t.payout !== null && t.payout !== undefined);
  const settledAmount = settled.reduce((s, t) => s + Number(t.amount || 0), 0);
  const totalAmount = tickets.reduce((s, t) => s + Number(t.amount || 0), 0);
  const settledPayout = settled.reduce((s, t) => s + Number(t.payout || 0), 0);
  const profit = settledPayout - totalAmount;
  const rate = totalAmount > 0 ? Math.round((settledPayout / totalAmount) * 1000) / 10 : null;
  const hit = computeHitRate(tickets);
  return {
    count: tickets.length,
    totalAmount,
    settledAmount,
    settledCount: settled.length,
    settledPayout,
    profit,
    rate,
    hitRate: hit.rate,
    judgedRaces: hit.judgedRaces,
    hitRaces: hit.hitRaces,
  };
}

// 的中率(クラブJRA-netと同じ考え方): レース単位で、購入したいずれかの馬券が的中(払戻>0)していれば「的中」とみなす。
// 判定対象(分母)に含めるのは、購入履歴に払戻が入力されている場合に加えて、
// 着順(finish_order)またはレース払戻(payouts)のいずれかが確定しているレース。
// 着順だけ確定していて払戻レート未入力の場合、勝ち馬券の判定はできないが
// 「結果は出ている」ため分母には含める(payoutが入っていない=このレースでは不的中として扱う)。
function computeHitRate(tickets) {
  const byRace = groupBy(tickets, (t) => t.race_id);
  let judgedRaces = 0;
  let hitRaces = 0;
  for (const raceTickets of byRace.values()) {
    const t0 = raceTickets[0];
    // レースの取りやめ(2026-10-23。全部返還)は的中率の判定対象にしない(不的中のレースとして分母に入れない)
    if (t0?.race_cancelled === true) continue;
    const hasTicketPayout = raceTickets.some((t) => t.payout !== null && t.payout !== undefined);
    // race_settled(2026-12-19〜。以前は races.payouts の JSON〈race_payouts〉をここでパースしていた)は、サーバーが
    // hasSettledPayoutRates()(public/utils.js)と同じ規則で付ける印。
    // 2026-08-23修正: payouts.refunds(取消・除外・中止馬の馬番/枠番の記録であり、
    // 実際の払戻レートではない)のみが入っている場合に、着順未確定でも「結果確定済」と
    // 誤って的中率の判定対象(分母)に含めてしまう不具合があった。実際の払戻レートが
    // 1件以上あるかどうかで判定する共通関数 hasSettledPayoutRates()(public/utils.js)を
    // 使うよう修正した。
    const raceResultKnown = hasRaceResult(t0?.race_finish_order) || t0?.race_settled === true;
    const judged = hasTicketPayout || raceResultKnown;
    if (!judged) continue;
    judgedRaces++;
    // 2026-08-20修正: 返還(refunded=1)された馬券は、payout(=購入金額と同額)が0より
    // 大きくても「的中」ではないため、的中率のカウント対象から除外する
    // (docs/design/payout-refund.md「返還(refund)処理」参照)。
    if (raceTickets.some((t) => t.payout !== null && t.payout !== undefined && t.payout > 0 && !t.refunded)) hitRaces++;
  }
  const rate = judgedRaces > 0 ? Math.round((hitRaces / judgedRaces) * 1000) / 10 : null;
  return { judgedRaces, hitRaces, rate };
}

// JSON文字列(TEXT列)として保存されたfinish_orderが実質的な値を持つか判定する
// (race_payoutsの判定は上記の通りhasSettledPayoutRates()に統一したため、
// この関数はfinish_order専用として使う)。
function hasRaceResult(value) {
  if (value === null || value === undefined || value === "") return false;
  if (value === "[]" || value === "{}") return false;
  return true;
}


function groupBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

// ---------- 表の列ソート ----------
// 各テーブルの現在のソート状態(キー・方向)を保持する。列ヘッダーをクリックするたびに更新する。
// key: "name"(競馬場別・騎手別)/"amount"/"payout"/"profit"/"rate"/"hitRate"
//
// 騎手別収支の初期ソートは「回収率(rate)の高い順」とする(以前は購入金額の多い順だったが、
// 収支効率を優先して確認したいという要望に合わせて変更した)。回収率が未確定(null)の行は
// compareValues() の仕様により、ソート方向によらず常に末尾に表示される。
const sortState = {
  track: { key: "totalAmount", dir: "desc" },
  course: { key: "totalAmount", dir: "desc" },
  jockey: { key: "rate", dir: "desc" },
};

// ソート対象の行データ(再計算せず並べ替えだけで再描画できるようキャッシュしておく)
let trackRows = [];
let courseRows = [];
let jockeyRows = [];

const STAT_COLUMNS = [
  { key: "totalAmount", label: "購入" },
  { key: "settledPayout", label: "払戻(確定)" },
  { key: "profit", label: "収支" },
  { key: "rate", label: "回収率" },
  { key: "hitRate", label: "的中率" },
];

// レース別収支(2026-11-13〜4階層。renderRaceTree)は年月・日付・競馬場の行に的中率を出し、
// 1レースの行は的中率が0%か100%にしかならないため「-」にする。
const STAT_COLUMNS_BY_TABLE = {
  track: STAT_COLUMNS,
  course: STAT_COLUMNS,
  // 3着内率(2026-12-07 ユーザー要望): 馬券の当たり外れでなく、その騎手の馬が3着以内に来たか
  jockey: [...STAT_COLUMNS, { key: "top3Rate", label: "3着内率" }],
};

// nullは常に末尾(方向によらず)、それ以外は指定方向で比較する。
function compareValues(av, bv, dir) {
  const factor = dir === "asc" ? 1 : -1;
  const an = av === null || av === undefined;
  const bn = bv === null || bv === undefined;
  if (an && bn) return 0;
  if (an) return 1;
  if (bn) return -1;
  if (av < bv) return -1 * factor;
  if (av > bv) return 1 * factor;
  return 0;
}

function sortRows(rows, key, dir) {
  return [...rows].sort((a, b) => {
    if (key === "date") return compareValues(a.dateKey, b.dateKey, dir);
    // 名前列は、表示名とは別に sortKey があればそれで比較する
    // (コース別: 「競馬場→芝/ダ/障→距離昇順」で並ぶよう padding 済みキーを使う)。
    if (key === "name") return compareValues(a.sortKey ?? a.name, b.sortKey ?? b.name, dir);
    return compareValues(a.stats[key], b.stats[key], dir);
  });
}

function renderOverall(items) {
  const s = computeGroupStats(items);
  const el = document.getElementById("overall-summary");
  el.innerHTML = `
    <div class="overall-card">
      <span class="overall-label">総購入金額</span>
      <span class="overall-value">${formatYen(s.totalAmount)}</span>
    </div>
    <div class="overall-card">
      <span class="overall-label">総払戻金額(確定分)</span>
      <span class="overall-value">${formatYen(s.settledPayout)}</span>
    </div>
    <div class="overall-card">
      <span class="overall-label">収支</span>
      <span class="overall-value ${s.profit >= 0 ? "profit-plus" : "profit-minus"}">${formatSignedYen(s.profit)}</span>
    </div>
    <div class="overall-card">
      <span class="overall-label">回収率</span>
      <span class="overall-value">${s.rate !== null ? s.rate + "%" : "-"}</span>
    </div>
    <div class="overall-card">
      <span class="overall-label">的中率(レース単位)</span>
      <span class="overall-value">${s.hitRate !== null ? s.hitRate + "%" : "-"}</span>
    </div>
  `;
}

// ---------- 総合成績: 購入比率バー ----------
// 3種類の棒グラフ(馬券種別別 / 競馬場別 / 騎手別)で購入金額の比率を表示する。
// 分母はいずれも「全購入の合計金額(未確定を含む)」。バーの幅は比率(%)そのもの。
//   - 馬券種別別: bet_type ごとに amount を合算。BET_TYPES の定義順で並べ、定義外の
//     bet_type(不明等)は末尾に回す。
//   - 競馬場別: track ごとに amount を合算。金額の多い順。track 空欄は「競馬場不明」。
//   - 騎手別: 1枚に複数騎手が絡む場合は各騎手へ全額を計上する(按分しない。既存の
//     「騎手別収支」表と同じ方針)。そのためバーの合計は 100% を超えることがある。
//     金額の多い順に上位10名を表示し、残りは「その他(N名)」1本に集約する。
//     騎手情報を持たない購入(CSV取込分など)は計上されない。
const JOCKEY_RATIO_TOP_N = 10;

function ratioRowsFromMap(amountByName, total) {
  return Array.from(amountByName.entries())
    .map(([name, amount]) => ({ name, amount, pct: total > 0 ? (amount / total) * 100 : 0 }))
    .sort((a, b) => b.amount - a.amount);
}

function renderRatioBars(elId, rows, total) {
  const el = document.getElementById(elId);
  if (rows.length === 0 || total <= 0) {
    el.innerHTML = `<p class="ratio-empty">データがありません</p>`;
    return;
  }
  el.innerHTML = rows
    .map(
      (r) => `
      <div class="ratio-row">
        <span class="ratio-label" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
        <span class="ratio-bar"><span class="ratio-bar-fill" style="width:${Math.min(r.pct, 100).toFixed(1)}%"></span></span>
        <span class="ratio-value"><span class="ratio-pct">${r.pct.toFixed(1)}%</span><span class="ratio-yen">${formatYen(r.amount)}</span></span>
      </div>
    `
    )
    .join("");
}

function renderRatioBreakdowns(items) {
  const total = items.reduce((s, t) => s + Number(t.amount || 0), 0);

  // 馬券種別別
  const byBetType = new Map();
  for (const t of items) {
    const key = t.bet_type || "不明";
    byBetType.set(key, (byBetType.get(key) || 0) + Number(t.amount || 0));
  }
  const betTypeRows = [];
  for (const key of BET_TYPE_ORDER) {
    if (!byBetType.has(key)) continue;
    const amount = byBetType.get(key);
    betTypeRows.push({ name: betTypeLabel(key), amount, pct: total > 0 ? (amount / total) * 100 : 0 });
  }
  for (const [key, amount] of byBetType) {
    if (BET_TYPE_ORDER.includes(key)) continue;
    betTypeRows.push({ name: betTypeLabel(key), amount, pct: total > 0 ? (amount / total) * 100 : 0 });
  }
  renderRatioBars("ratio-bettype", betTypeRows, total);

  // 競馬場別(金額の多い順)
  const byTrack = new Map();
  for (const t of items) {
    const key = String(t.track || "").trim() || "競馬場不明";
    byTrack.set(key, (byTrack.get(key) || 0) + Number(t.amount || 0));
  }
  renderRatioBars("ratio-course", ratioRowsFromMap(byTrack, total), total);

  // 騎手別(全額を各騎手に計上・金額の多い順・上位N + その他)
  const byJockey = new Map();
  for (const t of items) {
    const jockeys = new Set(
      (t.selections || [])
        .map((s) => s.jockey)
        .filter((j) => j && j.trim() !== "")
    );
    for (const jockey of jockeys) {
      byJockey.set(jockey, (byJockey.get(jockey) || 0) + Number(t.amount || 0));
    }
  }
  const jockeyRowsAll = ratioRowsFromMap(byJockey, total);
  const jockeyRows = jockeyRowsAll.slice(0, JOCKEY_RATIO_TOP_N);
  const rest = jockeyRowsAll.slice(JOCKEY_RATIO_TOP_N);
  if (rest.length > 0) {
    const restAmount = rest.reduce((s, r) => s + r.amount, 0);
    jockeyRows.push({
      name: `その他(${rest.length}名)`,
      amount: restAmount,
      pct: total > 0 ? (restAmount / total) * 100 : 0,
    });
  }
  renderRatioBars("ratio-jockey", jockeyRows, total);
}

// ---------- 総合成績: 馬券種別の成績(2026-12-11 ユーザー要望。docs/design/stats-rules.md「馬券種別の成績」) ----------
// 券種ごとに購入・払戻(確定)・収支・回収率・的中率。計算は他の表と同じ computeGroupStats。
// 的中率はその券種を買ったレースのうち、その券種の馬券が当たったレースの割合(レース単位)。並びは BET_TYPE_ORDER(定義外は末尾)
function renderBetTypeTable(items) {
  const table = document.getElementById("bettype-table");
  if (!table) return;
  const byType = groupBy(items, (t) => t.bet_type || "不明");
  const keys = [...BET_TYPE_ORDER.filter((k) => byType.has(k)), ...[...byType.keys()].filter((k) => !BET_TYPE_ORDER.includes(k))];
  if (!keys.length) {
    table.innerHTML = `<tr><td class="table-empty">データがありません</td></tr>`;
    return;
  }
  const head = `<tr><th>券種</th>${STAT_COLUMNS.map((c) => `<th>${c.label}</th>`).join("")}</tr>`;
  const body = keys.map((k) => {
    const s = computeGroupStats(byType.get(k));
    return `<tr>
      <td class="table-name">${escapeHtml(betTypeLabel(k))}</td>
      <td>${formatYen(s.totalAmount)}</td>
      <td>${formatYen(s.settledPayout)}</td>
      <td class="${s.profit >= 0 ? "profit-plus" : "profit-minus"}">${formatSignedYen(s.profit)}</td>
      <td>${s.rate !== null ? s.rate + "%" : "-"}</td>
      <td title="${s.judgedRaces ? `${s.judgedRaces}レース中${s.hitRaces}レース的中` : ""}">${s.hitRate !== null ? s.hitRate + "%" : "-"}</td></tr>`;
  }).join("");
  table.innerHTML = head + body;
}

function sortIndicator(tableKey, key) {
  const state = sortState[tableKey];
  if (state.key !== key) return "";
  return state.dir === "asc" ? " ▲" : " ▼";
}

function renderTable(elId, tableKey, labelHeader, labelKey) {
  const table = document.getElementById(elId);
  const rowsCache = { track: trackRows, course: courseRows, jockey: jockeyRows }[tableKey];
  const state = sortState[tableKey];
  let rows = sortRows(rowsCache, state.key, state.dir);
  // 騎手名で絞り込み(2026-11-19 ユーザー要望): 入力を含む騎手だけ(全角半角・空白をそろえて比べる。馬名検索と同じ)
  const q = tableKey === "jockey" ? horseStatsKeyOf(document.getElementById("jockey-stats-search")?.value) : "";
  if (q) {
    rows = rows.filter((r) => horseStatsKeyOf(r.name).includes(q));
    if (rows.length === 0 && rowsCache.length > 0) {
      table.innerHTML = `<tr><td class="table-empty">当てはまる騎手がいません</td></tr>`;
      return;
    }
  }

  if (rows.length === 0) {
    table.innerHTML = `<tr><td class="table-empty">データがありません</td></tr>`;
    return;
  }

  const columns = STAT_COLUMNS_BY_TABLE[tableKey] || STAT_COLUMNS;
  const CELL_RENDERERS = {
    totalAmount: (s) => `<td>${formatYen(s.totalAmount)}</td>`,
    settledPayout: (s) => `<td>${formatYen(s.settledPayout)}</td>`,
    profit: (s) => `<td class="${s.profit >= 0 ? "profit-plus" : "profit-minus"}">${formatSignedYen(s.profit)}</td>`,
    rate: (s) => `<td>${s.rate !== null ? s.rate + "%" : "-"}</td>`,
    hitRate: (s) => `<td>${s.hitRate !== null ? s.hitRate + "%" : "-"}</td>`,
    top3Rate: (s) => `<td title="${s.top3Judged ? `${s.top3Judged}レース中${s.top3Count}回` : ""}">${s.top3Rate != null ? s.top3Rate + "%" : "-"}</td>`,
  };

  const head = `
    <tr>
      <th class="sortable-th" data-sort-key="${labelKey}">${labelHeader}${sortIndicator(tableKey, labelKey)}</th>
      ${columns.map((c) => `<th class="sortable-th" data-sort-key="${c.key}">${c.label}${sortIndicator(tableKey, c.key)}</th>`).join("")}
    </tr>
  `;
  const body = rows
    .map(
      (r) => `
      <tr>
        <td class="table-name">${escapeHtml(r.name)}</td>
        ${columns.map((c) => CELL_RENDERERS[c.key](r.stats)).join("")}
      </tr>
    `
    )
    .join("");
  table.innerHTML = head + body;

  table.querySelectorAll(".sortable-th").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sortKey;
      if (state.key === key) {
        state.dir = state.dir === "asc" ? "desc" : "asc";
      } else {
        state.key = key;
        // 金額・率などの数値列は「大きい順」から見たい場合が多いため降順を初期方向にする。
        // 日付・名前(文字列)列は昇順を初期方向にする。
        state.dir = key === "date" || key === "name" ? "asc" : "desc";
      }
      renderTable(elId, tableKey, labelHeader, labelKey);
    });
  });
}

// レース名の表示は race_base_name(races.race_base_name。回次「第N回」を除いたベース名。
// 常に最新のraces側の値)を優先し、無ければ race_name(購入時点のスナップショット)に
// フォールバックする。race_name をそのまま使うと、購入後にレース名を修正しても
// 表示に反映されない・結果PDF解析のズレでグレードバッジが混入したままになる、
// という問題があったため(2026-09-24。docs/design/data-model.md「races.race_base_name」参照)。
function renderRaceTable(items) {
  raceTreeItems = items;
  renderRaceTree();
}

// ---------- レース別収支の4階層(2026-11-13): 年月 → 日付 → 競馬場 → レース ----------
// 各階層の行にその合計(購入・払戻・収支・回収率・的中率)を出し、行を押すと1つ下の階層を開閉する。
// 並びは新しい順(レースは R の順)。最初は最新の年月だけ開く(開いた状態はこの画面を開いている間だけ覚える)。
// 列の見出しでの並べ替えはこのタブではしない(以前は1行1レースの表で列の並べ替えがあった。docs/design/screens.md「集計画面」)。
let raceTreeItems = [];
let raceTreeOpen = null; // Set<key>。null = まだ初期化していない
// 競馬場の並び(中央10場 → それ以外は名前順)
const RACE_TREE_TRACK_ORDER = ["札幌", "函館", "福島", "新潟", "東京", "中山", "中京", "京都", "阪神", "小倉"];

function raceTreeTrackIndex(track) {
  const i = RACE_TREE_TRACK_ORDER.indexOf(track);
  return i === -1 ? RACE_TREE_TRACK_ORDER.length : i;
}

// [{ key, level, label, tickets, children }] の木を作る
function buildRaceTree(items) {
  const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
  const byMonth = groupBy(items, (t) => String(t.race_date || "").slice(0, 7));
  return [...byMonth.keys()].sort(desc).map((ym) => {
    const monthTickets = byMonth.get(ym);
    const [y, m] = ym.split("-");
    const byDay = groupBy(monthTickets, (t) => t.race_date || "");
    return {
      key: `m:${ym}`, level: 1, label: ym ? `${y}年${Number(m)}月` : "日付なし", tickets: monthTickets,
      children: [...byDay.keys()].sort(desc).map((date) => {
        const dayTickets = byDay.get(date);
        const byTrack = groupBy(dayTickets, (t) => t.track || "");
        const tracks = [...byTrack.keys()].sort(
          (a, b) => raceTreeTrackIndex(a) - raceTreeTrackIndex(b) || a.localeCompare(b, "ja")
        );
        return {
          key: `d:${date}`, level: 2, label: formatDateMdW(date), tickets: dayTickets,
          children: tracks.map((track) => {
            const trackTickets = byTrack.get(track);
            const byRace = groupBy(trackTickets, (t) => Number(t.race_number) || 0);
            return {
              key: `t:${date}|${track}`, level: 3, label: track || "競馬場なし", tickets: trackTickets,
              children: [...byRace.keys()].sort((a, b) => a - b).map((no) => {
                const raceTickets = byRace.get(no);
                const t0 = raceTickets[0];
                const displayName = t0.race_base_name || t0.race_name;
                return {
                  key: `r:${date}|${track}|${no}`, level: 4,
                  label: `${no}R${displayName ? " " + displayName : ""}`, tickets: raceTickets, children: [],
                };
              }),
            };
          }),
        };
      }),
    };
  });
}

function renderRaceTree() {
  const table = document.getElementById("race-table");
  const tree = buildRaceTree(raceTreeItems);
  if (!tree.length) {
    table.innerHTML = `<tr><td class="table-empty">データがありません</td></tr>`;
    return;
  }
  if (!raceTreeOpen) raceTreeOpen = new Set([tree[0].key]);
  const cells = (s, level) =>
    `<td>${formatYen(s.totalAmount)}</td>` +
    `<td>${formatYen(s.settledPayout)}</td>` +
    `<td class="${s.profit >= 0 ? "profit-plus" : "profit-minus"}">${formatSignedYen(s.profit)}</td>` +
    `<td>${s.rate !== null ? s.rate + "%" : "-"}</td>` +
    `<td>${level < 4 && s.hitRate !== null ? s.hitRate + "%" : "-"}</td>`;
  const rows = [];
  const walk = (nodes) => {
    for (const n of nodes) {
      const hasChildren = n.children.length > 0;
      const open = hasChildren && raceTreeOpen.has(n.key);
      const mark = hasChildren ? `<span class="race-tree-mark">${open ? "▾" : "▸"}</span>` : "";
      const cls = `race-tree-row race-tree-l${n.level}${hasChildren ? " race-tree-toggle" : ""}`;
      const keyAttr = hasChildren ? ` data-key="${escapeAttr(n.key)}"` : "";
      rows.push(
        `<tr class="${cls}"${keyAttr}><td class="table-name race-tree-name">${mark}${escapeHtml(n.label)}</td>` +
          `${cells(computeGroupStats(n.tickets), n.level)}</tr>`
      );
      if (open) walk(n.children);
    }
  };
  walk(tree);
  const head = `<tr><th>年月・日付・競馬場・レース</th>${STAT_COLUMNS.map((c) => `<th>${c.label}</th>`).join("")}</tr>`;
  table.innerHTML = head + rows.join("");
  table.querySelectorAll(".race-tree-toggle").forEach((tr) => {
    tr.addEventListener("click", () => {
      const key = tr.dataset.key;
      if (raceTreeOpen.has(key)) raceTreeOpen.delete(key);
      else raceTreeOpen.add(key);
      renderRaceTree();
    });
  });
}

// 競馬場別収支: trackのみでまとめる(コース種別・距離では分けない。コース別収支より
// 粗い粒度)。総合成績タブの「競馬場別 購入比率」棒グラフ(byTrack)と同じ集計単位。
function renderTrackTable(items) {
  const groups = groupBy(items, (t) => String(t.track || "").trim() || "競馬場不明");
  trackRows = Array.from(groups.entries()).map(([track, tickets]) => ({
    name: track,
    stats: computeGroupStats(tickets),
  }));
  renderTable("track-table", "track", "競馬場", "name");
}

// コース別収支: 「競馬場 × コース種別(芝/ダート/障害) × 距離」でまとめる。
// レースにコース情報が無い(course_type未入力)購入は「(競馬場)コース未登録」に集約する
// フォールバック。course_typeはあるが距離だけ無い場合は「(競馬場) 芝」のように距離を省く
// (formatCourseTextの挙動)。距離は正確な値ごとに1行(例: 東京 芝1600m)。
// コース種別(芝/ダート/障害)が分からない購入は、距離が入っていても「コース未登録」に
// 集約する(芝1600かダ1600かを区別できないため)。
function courseGroupLabel(t) {
  const track = String(t.track || "").trim() || "競馬場不明";
  if (!t.race_course_type) return `${track} コース未登録`;
  return `${track} ${formatCourseText(t.race_course_type, t.race_distance)}`; // "東京 芝1600m" / "東京 芝"
}
function courseSortKey(t) {
  const track = String(t.track || "").trim() || "￿";
  const surfaceOrder = { "芝": "1", "ダート": "2", "障害": "3" }[t.race_course_type] || "9";
  const dist = t.race_course_type ? String(Number(t.race_distance) || 0).padStart(5, "0") : "00000";
  return `${track}|${surfaceOrder}|${dist}`;
}
function renderCourseTable(items) {
  const groups = groupBy(items, (t) => {
    const track = String(t.track || "").trim();
    const ct = t.race_course_type || "";
    const dist = ct ? (t.race_distance || "") : "";
    return `${track}|${ct}|${dist}`;
  });
  courseRows = Array.from(groups.values()).map((tickets) => {
    const t0 = tickets[0];
    return { name: courseGroupLabel(t0), sortKey: courseSortKey(t0), stats: computeGroupStats(tickets) };
  });
  renderTable("course-table", "course", "コース", "name");
}

function renderJockeyTable(items) {
  // 1枚の馬券に複数騎手が絡む場合、関係する騎手それぞれに全額を計上する(按分しない)
  const jockeyMap = new Map();
  finishOrderByRaceId = new Map();
  for (const t of allTickets) {
    if (t.race_id != null && hasRaceResult(t.race_finish_order)) finishOrderByRaceId.set(t.race_id, t.race_finish_order);
  }
  for (const ticket of items) {
    const jockeys = new Set(
      (ticket.selections || [])
        .map((s) => s.jockey)
        .filter((j) => j && j.trim() !== "")
    );
    for (const jockey of jockeys) {
      if (!jockeyMap.has(jockey)) jockeyMap.set(jockey, []);
      jockeyMap.get(jockey).push(ticket);
    }
  }
  jockeyRows = Array.from(jockeyMap.entries()).map(([jockey, tickets]) => ({ name: jockey, stats: { ...computeGroupStats(tickets), ...computeJockeyTop3(jockey, tickets) } }));
  renderTable("jockey-table", "jockey", "騎手", "name");
}
// 3着内率(2026-12-07 ユーザー要望。docs/design/stats-rules.md「騎手別の3着内率」): その騎手の馬を含む馬券を買ったレースのうち、
// その馬が3着以内に入ったレースの割合。券種は問わない(当たり外れも問わない)。1レースは1回と数える(BOX等の枚数で増えない)。
// 着順(race_finish_order。1着からの馬番の配列)が出ていないレース・取りやめのレース・枠連(番号が枠番)は数えない。
// CSV 取込分(GET /api/ticket-imports)には着順が付かないため、同じレースのアプリでの購入(GET /api/tickets。races を JOIN)の着順を借りる。
// アプリで買っていない CSV 取込だけのレースは数えない(finishOrderByRaceId は renderJockeyTable で作る)。
let finishOrderByRaceId = new Map();
function computeJockeyTop3(jockey, tickets) {
  const byRace = groupBy(tickets, (t) => raceKeyOfTicket(t));
  let judged = 0;
  let count = 0;
  for (const raceTickets of byRace.values()) {
    const t0 = raceTickets[0];
    if (raceTickets.some((t) => t.race_cancelled === true)) continue;
    const text = raceTickets.find((t) => hasRaceResult(t.race_finish_order))?.race_finish_order
      ?? (t0?.race_id != null ? finishOrderByRaceId.get(t0.race_id) : null);
    let order = null;
    try { order = JSON.parse(text || "null"); } catch { order = null; }
    if (!Array.isArray(order) || order.length === 0) continue;
    const nums = new Set();
    for (const t of raceTickets) {
      if (t.bet_type === "wakuren") continue;
      for (const s of t.selections || []) {
        const n = Number(s?.horse_number);
        if (s?.jockey === jockey && Number.isInteger(n) && n > 0) nums.add(n);
      }
    }
    if (nums.size === 0) continue;
    judged++;
    const top3 = order.slice(0, 3).map(Number);
    if (top3.some((n) => nums.has(n))) count++;
  }
  return { top3Judged: judged, top3Count: count, top3Rate: judged > 0 ? Math.round((count / judged) * 1000) / 10 : null };
}
document.getElementById("jockey-stats-search")?.addEventListener("input", () => renderTable("jockey-table", "jockey", "騎手", "name"));

// ---------- 馬別収支(2026-10-15追加。docs/design/stats-rules.md「馬別収支」) ----------
// 1枚の馬券に複数の馬が絡む場合、関係する馬それぞれに全額を計上する(騎手別と同じ。按分しない)。
// 同じ馬は馬名を NFKC にして空白を除いた値で突き合わせる(サーバーの horseAliasKeyOf と同じ考え方。購入時点の馬名は
// 出走馬表〈馬名エイリアスを通して保存〉から入るため、エイリアスは画面では通さない)。表示名はその馬の一番新しい購入の馬名。
// 枠連(selections の馬番は枠番)と、馬名の無い選択は対象外。購入回数 = その馬を含む馬券を買ったレースの数(BOX等の組数で増えないように)。
const HORSE_TOP_N = 10;
// 回収率の順位に入れる最低の購入回数。2026-10-15: 当初3回以上にしたが、1回だけの大当たりの馬も見たいとのユーザー要望で1にした。
// 2026-12-14〜 画面で選べる(1・2・3・5・10回以上。既定は2回以上。選んだ値はこの端末に覚える)
const HORSE_RATE_MIN_DEFAULT = 2;
const HORSE_RATE_MIN_OPTIONS = [1, 2, 3, 5, 10];
const HORSE_RATE_MIN_STORAGE_KEY = "stats_horse_rate_min";
function horseRateMinRaces() {
  let v = HORSE_RATE_MIN_DEFAULT;
  try { v = Number(localStorage.getItem(HORSE_RATE_MIN_STORAGE_KEY)) || v; } catch { /* 使えない環境は既定値 */ }
  return HORSE_RATE_MIN_OPTIONS.includes(v) ? v : HORSE_RATE_MIN_DEFAULT;
}
const HORSE_SEARCH_MAX = 50;
let horseGroups = []; // [{ key, name, stats, races }]

function horseStatsKeyOf(name) {
  return String(name || "").normalize("NFKC").replace(/\s/g, "");
}

function raceKeyOfTicket(t) {
  return t.race_id != null ? `id:${t.race_id}` : `${t.race_date || ""}|${t.track || ""}|${t.race_number || ""}`;
}

function renderHorseTables(items) {
  const byKey = new Map(); // key -> { name, date, tickets, races }
  for (const t of items) {
    if (t.bet_type === "wakuren") continue;
    const keys = new Map();
    for (const s of t.selections || []) {
      const k = horseStatsKeyOf(s?.horse_name);
      if (k) keys.set(k, String(s.horse_name).trim());
    }
    for (const [k, name] of keys) {
      let g = byKey.get(k);
      if (!g) byKey.set(k, (g = { name, date: "", tickets: [], races: new Set() }));
      const d = String(t.race_date || "");
      if (d >= g.date) { g.date = d; g.name = name; }
      g.tickets.push(t);
      g.races.add(raceKeyOfTicket(t));
    }
  }
  horseGroups = [...byKey.entries()].map(([key, g]) => ({ key, name: g.name, stats: computeGroupStats(g.tickets), races: g.races.size }));

  const byAmount = [...horseGroups].sort((a, b) => b.stats.totalAmount - a.stats.totalAmount || b.races - a.races);
  const byCount = [...horseGroups].sort((a, b) => b.races - a.races || b.stats.totalAmount - a.stats.totalAmount);
  renderHorseTable("horse-amount-table", byAmount.slice(0, HORSE_TOP_N), true);
  renderHorseRateTable();
  renderHorseTable("horse-count-table", byCount.slice(0, HORSE_TOP_N), true);
  renderHorseSearch();
}

// 回収率の高い順(購入回数の下限は画面で選ぶ)
function renderHorseRateTable() {
  const min = horseRateMinRaces();
  const sel = document.getElementById("horse-rate-min");
  if (sel) sel.value = String(min);
  const byRate = horseGroups.filter((g) => g.races >= min && g.stats.rate !== null)
    .sort((a, b) => b.stats.rate - a.stats.rate || b.stats.totalAmount - a.stats.totalAmount);
  renderHorseTable("horse-rate-table", byRate.slice(0, HORSE_TOP_N), true);
  const note = document.getElementById("horse-rate-note");
  if (note) note.textContent = `購入${min}回以上の馬だけ。回収率が同じなら購入額の多い順。`;
}
document.getElementById("horse-rate-min")?.addEventListener("change", (e) => {
  try { localStorage.setItem(HORSE_RATE_MIN_STORAGE_KEY, e.target.value); } catch { /* 覚えられなくても表示は変える */ }
  renderHorseRateTable();
});

// withRank: 先頭に順位の列を付ける
function renderHorseTable(elId, rows, withRank) {
  const table = document.getElementById(elId);
  if (!table) return;
  if (!rows.length) {
    table.innerHTML = `<tr><td class="table-empty">データがありません</td></tr>`;
    return;
  }
  const head = `<tr>${withRank ? "<th>順位</th>" : ""}<th>馬名</th><th>購入回数</th><th>購入</th><th>払戻(確定)</th><th>収支</th><th>回収率</th><th>的中率</th></tr>`;
  const body = rows.map((g, i) => {
    const s = g.stats;
    return `<tr>${withRank ? `<td>${i + 1}</td>` : ""}
      <td class="table-name">${escapeHtml(g.name)}</td>
      <td>${g.races}</td>
      <td>${formatYen(s.totalAmount)}</td>
      <td>${formatYen(s.settledPayout)}</td>
      <td class="${s.profit >= 0 ? "profit-plus" : "profit-minus"}">${formatSignedYen(s.profit)}</td>
      <td>${s.rate !== null ? s.rate + "%" : "-"}</td>
      <td>${s.hitRate !== null ? s.hitRate + "%" : "-"}</td></tr>`;
  }).join("");
  table.innerHTML = head + body;
}

// 馬名検索: 入力を含む馬(全角半角・空白をそろえて比べる)を購入額の多い順に最大 HORSE_SEARCH_MAX 頭
function renderHorseSearch() {
  const input = document.getElementById("horse-stats-search");
  const wrap = document.getElementById("horse-stats-search-result");
  if (!input || !wrap) return;
  const q = horseStatsKeyOf(input.value);
  if (!q) { wrap.hidden = true; return; }
  wrap.hidden = false;
  const hits = horseGroups.filter((g) => g.key.includes(q)).sort((a, b) => b.stats.totalAmount - a.stats.totalAmount);
  const note = document.getElementById("horse-stats-search-note");
  if (note) note.textContent = hits.length > HORSE_SEARCH_MAX ? `${hits.length}頭が当てはまります(購入額の多い順に${HORSE_SEARCH_MAX}頭まで表示)` : `${hits.length}頭`;
  renderHorseTable("horse-search-table", hits.slice(0, HORSE_SEARCH_MAX), false);
}
document.getElementById("horse-stats-search")?.addEventListener("input", renderHorseSearch);

// ---------- レース区分フィルタ(総合成績・レース別。2026-09-19追加) ----------
// 各購入(t.race_category: "graded"/"condition"/"other")を「すべて/重賞のみ/条件戦のみ」で
// 絞り込む。タブごとに独立した選択状態を持つ(docs/design/graded-races.md参照)。
// レース情報が無い(race_idが無いレガシー取込等)購入はrace_category:"other"となり、
// 「重賞のみ」「条件戦のみ」には出てこず「すべて」にのみ含まれる。
const categoryFilterState = { overall: "all", race: "all" };

// 中央競馬(JRA)10場。これ以外の競馬場は地方競馬として扱う(競馬場名が空の購入は
// どちらにも含めず「すべて」にのみ出る)。utils.js の JRA_TRACK_LIST(2026-12-23 に一本化)。
const JRA_TRACKS = new Set(JRA_TRACK_LIST);

function filterByCategory(items, mode) {
  if (mode === "all") return items;
  if (mode === "jra") return items.filter((t) => JRA_TRACKS.has(String(t.track || "").trim()));
  if (mode === "local") {
    return items.filter((t) => {
      const track = String(t.track || "").trim();
      return track && !JRA_TRACKS.has(track);
    });
  }
  return items.filter((t) => t.race_category === mode);
}

function setupCategoryFilter(elId, tabKey, onChange) {
  const wrap = document.getElementById(elId);
  if (!wrap) return;
  wrap.querySelectorAll(".horse-row-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.value === categoryFilterState[tabKey]) return;
      wrap.querySelectorAll(".horse-row-btn").forEach((b) => b.classList.toggle("active", b === btn));
      categoryFilterState[tabKey] = btn.dataset.value;
      onChange();
    });
  });
}

let allTickets = [];

// ---------- 総合成績の期間(2026-12-26 ユーザー要望。docs/design/stats-rules.md「総合成績の期間」) ----------
// レースの日付(race_date "YYYY-MM-DD")で絞る。ボタンは開始日・終了日の欄を埋めるだけで、絞り込みは欄の値で行う。
// 欄を手で変えたらボタンの選択は外す。日付の無い購入は、どちらかの欄が入っていれば含めない。
const overallPeriod = { from: "", to: "" };
function ymdLocal(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function periodRangeOf(preset, now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth();
  if (preset === "year") return { from: `${y}-01-01`, to: `${y}-12-31` };
  if (preset === "month") return { from: ymdLocal(new Date(y, m, 1)), to: ymdLocal(new Date(y, m + 1, 0)) };
  if (preset === "lastmonth") return { from: ymdLocal(new Date(y, m - 1, 1)), to: ymdLocal(new Date(y, m, 0)) };
  return { from: "", to: "" };
}
function filterByPeriod(items, { from, to }) {
  if (!from && !to) return items;
  return items.filter((t) => {
    const d = String(t.race_date || "").slice(0, 10);
    if (!d) return false;
    return (!from || d >= from) && (!to || d <= to);
  });
}
function overallTickets() {
  return filterByPeriod(filterByCategory(allTickets, categoryFilterState.overall), overallPeriod);
}
function renderOverallPanel() {
  const items = overallTickets();
  renderOverall(items);
  renderRatioBreakdowns(items);
  renderBetTypeTable(items);
}
function setupOverallPeriod() {
  const presets = document.getElementById("overall-period-presets");
  const fromEl = document.getElementById("overall-period-from");
  const toEl = document.getElementById("overall-period-to");
  if (!presets || !fromEl || !toEl) return;
  const setActive = (value) => presets.querySelectorAll(".horse-row-btn").forEach((b) => b.classList.toggle("active", b.dataset.value === value));
  presets.querySelectorAll(".horse-row-btn").forEach((btn) => btn.addEventListener("click", () => {
    const r = periodRangeOf(btn.dataset.value);
    fromEl.value = r.from; toEl.value = r.to;
    overallPeriod.from = r.from; overallPeriod.to = r.to;
    setActive(btn.dataset.value);
    renderOverallPanel();
  }));
  const onInput = () => {
    overallPeriod.from = fromEl.value || ""; overallPeriod.to = toEl.value || "";
    setActive(!overallPeriod.from && !overallPeriod.to ? "all" : "");
    renderOverallPanel();
  };
  fromEl.addEventListener("change", onInput);
  toEl.addEventListener("change", onInput);
}
setupOverallPeriod();

async function loadAndRender() {
  // ?compact=1(2026-11-18): グループごとにまとめた形で受け取り、utils.js の expandTicketImports で明細ごとへ戻す
  const [ticketRes, importedRes] = await Promise.all([authedFetch("/api/tickets"), authedFetch("/api/ticket-imports?compact=1")]);
  if (!ticketRes.ok) return;
  const items = await ticketRes.json();
  const importedPayload = importedRes.ok ? await importedRes.json() : {items: []};
  const imported = expandTicketImports(importedPayload);
  allTickets = [...(Array.isArray(items) ? items : []), ...imported];

  renderOverallPanel();
  renderRaceTable(filterByCategory(allTickets, categoryFilterState.race));
  renderRegionTables();
}

// ---------- 中央・地方の絞り込み(競馬場別・コース別・騎手別・馬別。2026-10-29 ユーザー要望) ----------
// 4つのタブそれぞれにチェックを置き、状態は4つで共通(馬券購入・購入履歴とも共通。utils.js の setupRegionFilter。
// ブラウザに覚える)。1つのタブで変えたら、ほかのタブのチェックも置き直してそろえる。競馬場が分からない購入はどちらでも出す。
// 総合成績・レース別は今までどおり(上の「すべて/重賞のみ/条件戦のみ/JRA/地方」の切り替え)
const REGION_FILTER_PANELS = ["track", "course", "jockey", "horse"];
let regionFilter = loadRegionFilter();
function setupStatsRegionFilters() {
  for (const p of REGION_FILTER_PANELS) {
    regionFilter = setupRegionFilter(document.getElementById(`${p}-region-filter`), (f) => {
      regionFilter = f;
      setupStatsRegionFilters();
      renderRegionTables();
    });
  }
}
function renderRegionTables() {
  const items = allTickets.filter((t) => trackPassesRegionFilter(String(t.track || "").trim(), regionFilter));
  renderTrackTable(items);
  renderCourseTable(items);
  renderJockeyTable(items);
  renderHorseTables(items);
}
setupStatsRegionFilters();

setupCategoryFilter("overall-category-filter", "overall", renderOverallPanel);
setupCategoryFilter("race-category-filter", "race", () => {
  renderRaceTable(filterByCategory(allTickets, categoryFilterState.race));
});

// escapeHtml / formatDateMd は utils.js のものを使用する
// (2026-09-07: ローカルの formatDate("8/24"形式)を撤去し utils.js の
//  formatDateMd に統合。呼び出し側も formatDateMd へ変更済み)

setupAuth(loadAndRender);
