// 予想登録画面の「情報」の展開・時計タブ・推奨馬タブ(総合推奨馬・おすすめの買い目・その日の傾向で調整・仮想着順・レースシミュレーションの入口)。
// 2026-12-23 リファクタリングで prediction.js から分けた(中身は以前のまま)。従来のスクリプト(<script src>)なので、関数・変数は
// prediction.js と同じ一番外側で共有する。prediction.js より先に読み込む(ここには読み込み時に動く文は無い)。予想登録画面・ゲスト画面で使う

// ---------- 展開・時計タブ(2026-10-12追加。docs/design/screens.md「予想登録画面」の「展開・時計」) ----------
// ① 前走の脚質: horseHistory(追加の通信なし)の前走の最初のコーナー通過順位 ÷ 頭数で判定し、
//    脚質ごとに前にいた順で並べる。判定の基準は重賞検索タブ(_lib/graded-race-search.js の runningStyleOf)と同じ。
// ② 持ちタイム順位: 同場・同距離の順位表は2026-10-12に廃止(補正タイム順位〈⑤。全場の走を今回の競馬場に換算〉に含まれるため)。
//    同場の値(horseBest の track)は推奨馬の「展開が有利な馬」で引き続き使う。
const PACE_STYLES = ["逃げ", "先行", "差し", "追込"];

// 前走 = このレースより前で、取消・除外を除いた一番新しい走(取消・除外は走っていないため)。
// horseHistory は新しい順。過去のレースを開いたときは、そのレースより後の走も入っているので日付で除く。
function paceLastRun(runs) {
  const date = String(selectedRace.race_date || "");
  return (runs || []).find(r => r && String(r.race_date || "") < date && r.status !== "scratched" && r.status !== "excluded") || null;
}

// { style, pos, fieldSize, ratio } | null(通過順位・頭数が無い走、前走が無い馬)
function paceStyleOf(run) {
  if (!run) return null;
  const m = String(run.corner_positions ?? "").normalize("NFKC").match(/\d+/);
  const pos = m ? Number(m[0]) : 0;
  const fieldSize = Number(run.field_size) || 0;
  if (!pos || !fieldSize) return null;
  const ratio = pos / fieldSize;
  const style = pos === 1 ? "逃げ" : ratio <= 1 / 3 ? "先行" : ratio <= 2 / 3 ? "差し" : "追込";
  return { style, pos, fieldSize, ratio };
}

// 出走取消の印(2026-10-15)の馬は展開・時計タブの対象から外す(サーバーの採点も外している)
function paceEntries() {
  return (selectedRace.entries || []).filter(e => e && e.horse_name && !e.scratched);
}

function paceHorseLabelHtml(e) {
  const hasNumber = e.horse_number !== null && e.horse_number !== undefined;
  return `<span class="prediction-horse-number waku-tint waku-${e.waku_number || 0}">${hasNumber ? Number(e.horse_number) : "-"}</span><span class="pace-horse-name">${escapeHtml(e.horse_name)}</span>`;
}

const paceNumberOf = (e) => (e.horse_number === null || e.horse_number === undefined ? 999 : Number(e.horse_number));

function paceStyleSectionHtml(entries) {
  const groups = new Map([...PACE_STYLES, "不明"].map(s => [s, []]));
  for (const e of entries) {
    const run = paceLastRun(horseHistory[normalizeHorseName(e.horse_name)]);
    const st = paceStyleOf(run);
    groups.get(st ? st.style : "不明").push({ e, run, st });
  }
  for (const [style, list] of groups) {
    list.sort((a, b) => (style === "不明" ? 0 : a.st.ratio - b.st.ratio || a.st.pos - b.st.pos) || paceNumberOf(a.e) - paceNumberOf(b.e));
  }
  const rows = [...groups].filter(([style, list]) => list.length || style !== "不明").map(([style, list]) => `
    <div class="pace-style-row">
      <span class="pace-style-label pace-style-${PACE_STYLES.indexOf(style)}">${escapeHtml(style)}<small>${list.length}頭</small></span>
      <div class="pace-style-horses">
        ${list.length ? list.map(({ e, run, st }) => `
          <span class="pace-chip" title="${escapeAttr(run ? `${formatDateMd(run.race_date)} ${run.track || ""} ${run.race_name || ""} 通過 ${run.corner_positions || "—"}` : "前走なし")}">
            ${paceHorseLabelHtml(e)}${st ? `<small class="pace-chip-sub">${st.pos}/${st.fieldSize}</small>` : `<small class="pace-chip-sub">${run ? "通過なし" : "前走なし"}</small>`}
          </span>`).join("") : `<span class="pace-none">—</span>`}
      </div>
    </div>`).join("");
  return `
    <h3 class="pace-heading">前走の脚質</h3>
    <div class="pace-style-list">${rows}</div>`;
}

// ③ 騎手の同コース成績(2026-10-12追加): GET /api/data-search/jockey-course。展開・時計タブを開いたときに
//    レースごとに1回だけ取得する。最初は馬番順、見出しの「騎乗」「単勝率」「複勝率」で並べ替え(レースを切り替えても保つ)。
let jockeyCourse = null; // { raceId, status: "loading"|"done"|"error"|"paused", data }
let paceJockeySort = "number"; // "number" | "rides" | "win" | "show" | "windiff" | "showdiff"(差の順。2026-12-18)

// 人気から見込む率と実際との差のセル(2026-12-18。騎手の同コース成績)。上に見込み、下に差(ポイント。プラスは緑・マイナスは赤)
function paceExpCellHtml(exp, diff) {
  if (exp === null || exp === undefined || diff === null || diff === undefined) return "—";
  const d = diff * 100;
  const cls = d > 0.05 ? "profit-plus" : d < -0.05 ? "profit-minus" : "";
  return `${pacePct(exp)}<br><span class="${cls}">${d > 0 ? "+" : ""}${d.toFixed(1)}</span>`;
}

function ensureJockeyCourse() {
  if (!selectedRace || !isPaceView()) return;
  const rid = selectedRace.id;
  if (jockeyCourse && jockeyCourse.raceId === rid) return; // 取得済み・取得中・失敗済み
  jockeyCourse = { raceId: rid, status: "loading", data: null };
  authedFetch(`/api/data-search/jockey-course?race_id=${encodeURIComponent(rid)}`)
    .then(res => {
      if (res.status === 503) return { paused: true };
      return res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`));
    })
    .then(data => {
      if (!jockeyCourse || jockeyCourse.raceId !== rid) return; // 取得中に別レースへ切り替わった
      jockeyCourse = data.paused ? { raceId: rid, status: "paused", data: null } : { raceId: rid, status: "done", data };
      if (selectedRace && selectedRace.id === rid) renderPace();
    })
    .catch(() => {
      if (!jockeyCourse || jockeyCourse.raceId !== rid) return;
      jockeyCourse = { raceId: rid, status: "error", data: null };
      if (selectedRace && selectedRace.id === rid) renderPace();
    });
}

const pacePct = (v) => `${(v * 100).toFixed(1)}%`;

function paceJockeySectionHtml() {
  const cond = [selectedRace.track, formatCourseText(selectedRace.course_type, selectedRace.distance)].filter(Boolean).join(" ");
  const heading = `<h3 class="pace-heading">騎手の${escapeHtml(cond || "同条件")} 成績</h3>`;
  const st = jockeyCourse && jockeyCourse.raceId === selectedRace.id ? jockeyCourse : null;
  if (!st || st.status === "loading") return `${heading}<p class="pace-none">読み込み中…</p>`;
  if (st.status === "paused") return `${heading}<p class="pace-none">D1の使用量が多いため、データ検索の集計は一時停止中です</p>`;
  if (st.status === "error" || !st.data) return `${heading}<p class="pace-none">取得に失敗しました</p>`;
  if (!st.data.condition) return `${heading}<p class="pace-none">このレースのコース・距離が未登録のため出せません</p>`;

  const list = [...(st.data.jockeys || [])];
  const num = (x) => (x.horse_number === null || x.horse_number === undefined ? 999 : Number(x.horse_number));
  const val = { rides: (s) => s.rides, win: (s) => s.winRate, show: (s) => s.showRate, windiff: (s) => s.winDiff ?? -Infinity, showdiff: (s) => s.showDiff ?? -Infinity }[paceJockeySort];
  list.sort((a, b) => {
    if (val) {
      // 騎手が空欄の馬は最後。同じ値なら騎乗の多い順→馬番順
      if (!a.stats || !b.stats) return (a.stats ? 0 : 1) - (b.stats ? 0 : 1) || num(a) - num(b);
      return val(b.stats) - val(a.stats) || b.stats.rides - a.stats.rides || num(a) - num(b);
    }
    return num(a) - num(b);
  });
  const sortTh = (key, label) =>
    `<th><button type="button" class="pace-sort-btn ${paceJockeySort === key ? "active" : ""}" data-sort="${key}">${label}${paceJockeySort === key ? " ▼" : ""}</button></th>`;
  const rows = list.map(x => {
    const s = x.stats;
    const horse = paceHorseLabelHtml({ horse_number: x.horse_number, waku_number: x.waku_number, horse_name: x.horse_name });
    if (!s) return `<tr><td class="pace-time-horse">${horse}</td><td>—</td><td colspan="6" class="pace-none">騎手未定</td></tr>`;
    return `
      <tr>
        <td class="pace-time-horse">${horse}</td>
        <td>${escapeHtml(x.jockey || "")}</td>
        <td>${s.rides}</td>
        <td>${s.first}-${s.second}-${s.third}-${s.other}</td>
        <td>${s.rides ? pacePct(s.winRate) : "—"}</td>
        <td class="pace-exp-cell">${paceExpCellHtml(s.expWinRate, s.winDiff)}</td>
        <td>${s.rides ? pacePct(s.showRate) : "—"}</td>
        <td class="pace-exp-cell">${paceExpCellHtml(s.expShowRate, s.showDiff)}</td>
      </tr>`;
  }).join("");
  return `${heading}
    <div class="table-wrap">
      <table class="horse-history-table pace-time-table pace-jockey-table">
        <thead><tr>${sortTh("number", "馬")}<th>騎手</th>${sortTh("rides", "騎乗")}<th>着度数</th>${sortTh("win", "単勝率")}${sortTh("windiff", "見込み/差")}${sortTh("show", "複勝率")}${sortTh("showdiff", "見込み/差")}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// ④ 推奨馬(2026-10-12追加)と総合推奨馬(2026-10-13追加)の点数は、サーバーの GET /api/data-search/race-factors で計算する
// (_lib/race-factors.js。重賞の比率の自動算出と同じ1か所。2026-10-13 に画面側の計算をやめた)。規則はユーザー確認済み:
//   - ペース予想: 前走の脚質で、逃げ2頭以上 または 逃げ+先行が頭数の半分以上 → ハイ、
//     逃げ0〜1頭 かつ 逃げ+先行が頭数の1/4以下 → スロー、それ以外 → ミドル(脚質「不明」の馬は数えない。頭数は全出走馬)
//   - 展開が有利な馬: ハイは補正タイム順、スローは上がり3F順、ミドルは両方の順位の合計順。記録は同距離→±200m→全距離→芝ダ違いの順に補う
//     2026-10-15〜: ハイは差し・追込、スローは逃げ・先行を必ず上にし、その中を速い順(サーバーの _lib/race-factors.js の paceFavoredRank)
//   - 有利な馬番: 同コースの馬番帯(3頭ずつ。1-3, 4-6 …)別の複勝率順(騎乗が少なければ同場→全場。2026-10-14 馬番ごと→馬番帯)
//   - 騎手: 同コースの複勝率を騎乗が少ないほど平均に寄せた値の順(同コースに騎乗が無ければ同場→全成績)
//   - 点は偏差値(2026-10-14〜。それまでは順位を100〜0の等間隔)。データの無い馬は管理画面で決めた点(既定40)
const PACE_TOP_N = 5;

// 値の小さい順に並べ、同じ値は同じ順位にする(1, 2, 2, 4 …)。
function paceRanked(list, valueOf) {
  const sorted = [...list].sort((a, b) => valueOf(a) - valueOf(b));
  let rank = 0;
  return sorted.map((x, i) => {
    if (i === 0 || valueOf(x) !== valueOf(sorted[i - 1])) rank = i + 1;
    return { ...x, rank };
  });
}

function paceTopListHtml(items, emptyText) {
  if (!items.length) return `<p class="pace-none">${escapeHtml(emptyText)}</p>`;
  return `<ol class="pace-top-list">${items.map(x => `
    <li><span class="pace-top-rank">${x.rank}</span>${x.labelHtml}<span class="pace-top-value">${x.valueHtml}</span></li>`).join("")}</ol>`;
}

// 自信度(2026-12-01。サーバーの race-factors の confidence。_lib/race-confidence.js)。
// 高・低は ◎ の複勝の見込みが直近1年の上位・下位20%のレース。%は同じ組の過去のレースで実際に◎が3着内に入った割合
// コースの傾向(2026-12-25。サーバーの race-factors の course_bias。管理画面「競馬場」タブ・夜間に自動で決める)。
// 当てはまる馬の軸指数・相手指数にはサーバーで足し済み(表の馬名の横の「コースの傾向 先行+2」)
function courseBiasLineHtml(b) {
  if (!b || (!b.style && !b.num)) return "";
  const parts = [];
  if (b.style) parts.push(`${b.style.dir === "front" ? "前(逃げ・先行)" : "後ろ(差し・追込)"}+${b.style.lv}${b.manual?.style ? "(手動)" : ""}`);
  if (b.num) parts.push(`${b.num.from}〜${b.num.to}番+${b.num.lv}${b.manual?.num ? "(手動)" : ""}`);
  return `<p class="ticket-sub pace-course-bias" title="このコースの過去2年の傾向。当てはまる馬の軸指数・相手指数に足しています">コースの傾向: ${escapeHtml(parts.join("・"))}</p>`;
}

function paceConfidenceHtml(c) {
  if (!c) return "";
  const label = c.level === "高" ? "高" : c.level === "低" ? "低" : "—";
  const rate = c.rate != null ? `(◎の複勝 似た過去のレースで ${(c.rate * 100).toFixed(0)}%)` : "";
  const cls = c.level === "高" ? "pace-confidence-high" : c.level === "低" ? "pace-confidence-low" : "";
  return `<p class="pace-confidence ${cls}" title="◎が3着内に入る見込み。点数の差・頭数などから過去のレースで作った式で、直近1年の上位20%を高、下位20%を低にしています。%は同じ組の過去のレースの実際の割合(今の比率で採点し直したレースを含むため、少し高めに出ます)">自信度 ${label}${rate}</p>`;
}

// おすすめの買い目(2026-12-22。サーバーの race-factors の advice。functions/api/_lib/bet-advice.js)。推奨馬の先頭に出す。
// レース一覧の目印「硬」「荒」(推奨馬の印と仮想着順の重なり)と自信度の組で、中央・地方ごとに過去の回収率の高かった買い方
function paceAdviceHtml(a) {
  if (!a) return "";
  const sig = a.sig ? `<span class="race-signal-badge race-signal-${a.sig === "硬" ? "hard" : "rough"}">${escapeHtml(a.sig)}</span>` : `<span class="pace-advice-plain">目印なし</span>`;
  const conf = a.conf || "中";
  // 2026-12-23〜 このレースで実際に買う馬と点数(「買い目を登録」でかごに入る組と同じ)を出し、過去の点数は平均として後ろに回す
  // 予算の配分(2026-12-29〜 表が組ごとに選ぶ。a.shares)を各買い目の頭に出し、その配分での過去の回収率・的中率(a.plan)を下に出す
  const shareText = (i) => (Array.isArray(a.shares) && a.shares.length > 1 ? `<span class="pace-advice-share">予算の${Math.round(a.shares[i] * 10)}割</span> ` : "");
  const bets = a.bets.map((b, i) => { const plan = adviceBetPlanText(b.kind, a.wide); return `<li>${shareText(i)}<b>${escapeHtml(b.text)}</b>${plan ? ` <span class="pace-advice-plan">${escapeHtml(plan)}</span>` : b.points > 1 ? `(約${b.points}点)` : ""}${b.ret == null ? "" : `<span class="ticket-sub"> 過去の回収率 ${b.ret}%${plan && b.points > 1 ? `(過去の平均 約${b.points}点)` : ""}</span>`}</li>`; }).join("");
  // 2026-12-31〜 予算の3倍以上戻ったレースの割合(plan.x3)。前半・後半は、過去のレースを日付順に半分に分けた古い方・新しい方
  const planNote = a.plan ? `<p class="ticket-sub pace-advice-plan-note" title="前半・後半は、似た過去のレースを日付順に半分に分けた古い方・新しい方の回収率">${a.plan.n ? `同じ選び方の推 ${a.plan.n}レースを` : a.bets.length > 1 ? "この配分で" : ""}買ったときの過去の回収率 ${a.plan.ret}%・的中率 ${a.plan.hit}%${a.plan.x3 != null ? `・予算の3倍以上戻った率 ${a.plan.x3}%` : ""}(前半 ${a.plan.a}%・後半 ${a.plan.b}%)</p>`
    : a.races == null ? `<p class="ticket-sub pace-advice-plan-note">過去の成績は、次の夜間の計算の後に出ます</p>` : "";
  // 実際の購入の回収率(2026-12-29〜。管理画面で選んだ利用者がおすすめの買い目どおりに買った結果を組ごとに数えた値)。90%以上は「推」、80%未満は「非推奨」(赤い枠)
  const act = a.actual;
  const actText = act ? `この組でおすすめの買い目どおりに買った実際の回収率 ${act.ret}%(${act.n}レース・的中 ${act.hit}%${act.few ? "。レースが少ないため推・非推奨は付けない" : ""})` : "";
  // 中央の「推」(2027-01-01〜): その日その競馬場で、仮想1〜4位のうち2頭以上が3着以内に来る見込みの高い最大2レース(買い目は馬連。見込みは馬連の的中の見込みではない)
  const actualHtml = a.push && a.push_top ? `<p class="ticket-sub pace-advice-actual"><span class="race-signal-badge race-signal-advice">推</span> この日のこの競馬場で、仮想1〜4位が上位に来やすいレース(最大2つ)${a.push_p ? `。うち2頭以上が3着以内に来る見込み ${Math.round(a.push_p * 100)}%` : ""}</p>`
    : a.pass && act ? `<p class="pace-advice-pass"><b>非推奨</b><span>${escapeHtml(actText)}。${betAdviceModule?.ADVICE_NG_RET ?? 80}%を下回っています</span></p>`
    : act ? `<p class="ticket-sub pace-advice-actual">${a.push ? `<span class="race-signal-badge race-signal-advice">推</span> ` : ""}${escapeHtml(actText)}</p>` : "";
  const canBuy = !GUEST_VIEW && typeof window.addToCart === "function" && adviceBuyItems(a).length > 0;
  // このレースの最低額(全部の買い目を1点100円。2026-12-25 ユーザー要望)。予算がこれより少なければこの額で登録する
  const minYen = canBuy ? adviceMinYen(a) : 0;
  return `<div class="pace-advice">
      <p class="pace-advice-head">おすすめの買い目 <span class="ticket-sub">${escapeHtml(a.area)}</span> ${sig} × 自信度 ${escapeHtml(conf)}${a.races == null ? "" : `<span class="ticket-sub">(似た過去のレース ${a.races}件)</span>`}${canBuy ? ` <span class="cart-yen-input pace-advice-budget"><input type="number" min="1" step="1" inputmode="numeric" class="pace-advice-budget-input" placeholder="予算" aria-label="予算(百円単位)" value="${escapeAttr(loadAdviceBudget())}"><span class="cart-yen-suffix">00円</span></span>${minYen ? `<span class="ticket-sub pace-advice-min">最低 ${minYen.toLocaleString()}円</span>` : ""}<button type="button" class="ghost-btn pace-advice-buy-btn">買い目を登録</button><span class="pace-advice-buy-msg ticket-sub"></span>` : ""}</p>
      ${actualHtml}${a.skip ? `<p class="pace-advice-skip">${escapeHtml(a.skip)}</p>` : ""}
      ${a.graded_note ? `<p class="ticket-sub">${escapeHtml(a.graded_note)}</p>` : ""}
      ${bets ? `${a.pass ? `<p class="ticket-sub pace-advice-pass-ref">買うなら(参考)</p>` : ""}<ul class="pace-advice-bets${a.pass ? " is-pass" : ""}">${bets}</ul>` : ""}${planNote}
    </div>`;
}

// ---- おすすめの買い目をかごへ入れる(2026-12-23。docs/design/screens.md「おすすめの買い目」) ----
// 並んでいる買い目を全部、券種ごとに別のまとまりで 1点100円(かごで変える)。2026-12-31〜 中央は「単勝 ◎+3連単 ◎1着→仮想上位4頭」、地方は「単勝 ◎+馬単 ◎→指数上位3頭」。中央の重賞の表は軸が仮想1位、相手は仮想2〜6位(と推奨馬)。取消の馬は除く
// 2026-12-25〜 重賞の表を使ったときは相手を仮想2〜6位(おすすめの買い目の wide)
let paceAdviceBuy = null; // 最後に描いた { axis, finish24, finish26, picks, index }
function adviceBuyItems(a) {
  if (!a || !Array.isArray(a.bets) || !paceAdviceBuy || !betAdviceModule?.adviceBetCombos) return [];
  return a.bets.map((b) => (b.kind ? betAdviceModule.adviceBetCombos(b.kind, paceAdviceBuy, a.wide) : null)).filter(Boolean);
}
// adviceBuyItems と同じ順の予算の割合(作れなかった買い目の分を除いて合計1に直す)。無ければ null(上6割・下4割)
function adviceSharesFor(a, items) {
  if (!a || !Array.isArray(a.shares) || a.shares.length !== a.bets.length) return null;
  const kept = a.bets.map((b, i) => ({ ok: Boolean(b.kind && betAdviceModule.adviceBetCombos(b.kind, paceAdviceBuy, a.wide)), s: Number(a.shares[i]) || 0 })).filter((x) => x.ok).map((x) => x.s);
  const sum = kept.reduce((t, v) => t + v, 0);
  return kept.length === items.length && sum > 0 ? kept.map((v) => v / sum) : null;
}
let paceAdviceShown = null; // 最後に描いたおすすめの買い目
// 予算(百の位以上。2026-12-23)。空なら1点100円。
// 2026-12-31〜 覚えた額が無ければ 4,000円を入れておく(ユーザー要望。覚えた額はそのまま)
const ADVICE_BUDGET_DEFAULT = "40";
// 2026-12-23〜 ブラウザ(localStorage)にユーザーごとに覚え、別のレース・次に開いたときも同じ値を出す(ユーザー要望)
const adviceBudgetKey = () => `kb_advice_budget:${(window.currentUser && window.currentUser.username) || "anon"}`;
let paceAdviceBudget = "";
let paceAdviceBudgetLoaded = false;
function loadAdviceBudget() {
  if (paceAdviceBudgetLoaded && window.currentUser) return paceAdviceBudget;
  try { paceAdviceBudget = localStorage.getItem(adviceBudgetKey()) || ADVICE_BUDGET_DEFAULT; } catch { paceAdviceBudget = ADVICE_BUDGET_DEFAULT; }
  paceAdviceBudgetLoaded = Boolean(window.currentUser);
  return paceAdviceBudget;
}
function saveAdviceBudget(v) {
  paceAdviceBudget = String(v ?? "").trim();
  paceAdviceBudgetLoaded = true;
  try { if (paceAdviceBudget) localStorage.setItem(adviceBudgetKey(), paceAdviceBudget); else localStorage.removeItem(adviceBudgetKey()); } catch { /* 保存できなくても使える */ }
}
// このレースで全部の買い目を1点100円ずつ買う額(取消を除く)。0 = 買えない
function adviceMinYen(a) {
  if (!betAdviceModule?.adviceMinBudget) return 0;
  return betAdviceModule.adviceMinBudget(adviceBuyItems(a).map((it) => ({ points: adviceUsableCombos(it).combos.length })));
}
// 取消を除いた、このレースで買える組(「買い目を登録」と画面の表示で共用)
function adviceUsableCombos(it) {
  const byNum = new Map((selectedRace?.entries || []).filter((e) => e && !e.scratched && e.horse_number).map((e) => [Number(e.horse_number), e]));
  return { byNum, combos: it.combos.filter((c) => c.every((n) => byNum.has(n))) };
}
// 例「軸 3 → 相手 1,4,7・6点」「3番・1点」。作れなければ ""
function adviceBetPlanText(kind, wide) {
  if (!kind || !paceAdviceBuy || !betAdviceModule?.adviceBetCombos) return "";
  const it = betAdviceModule.adviceBetCombos(kind, paceAdviceBuy, wide);
  if (!it) return "";
  const n = adviceUsableCombos(it).combos.length;
  if (!n) return "";
  if (!it.structure) return `${it.combos[0][0]}番・${n}点`;
  if (it.structure.numbers) return `${it.structure.numbers.join(",")}・${n}点`;
  return `軸 ${it.structure.axis.join(",")} → 相手 ${it.structure.partners.join(",")}・${n}点`;
}
function registerAdviceBets(btn) {
  const msg = btn.parentElement?.querySelector(".pace-advice-buy-msg");
  const race = selectedRace;
  const items = adviceBuyItems(paceAdviceShown);
  if (!race || !items.length || typeof window.addToCart !== "function") { if (msg) msg.textContent = "登録できる買い目がありません"; return; }
  // 予算があれば bet-advice.js の allocateAdviceBudget で1点あたりの金額を決める(表が選んだ配分〈無ければ上6割・下4割〉、残りは単勝・複勝へ。予算を超えない)
  const budgetIn = btn.parentElement?.querySelector(".pace-advice-budget-input");
  const budgetText = String(budgetIn?.value ?? "").trim();
  saveAdviceBudget(budgetText);
  let budget = budgetText === "" ? 0 : Number(budgetText) * 100;
  if (budgetText !== "" && !(Number.isInteger(Number(budgetText)) && budget >= 100)) { if (msg) msg.textContent = "予算は100円単位で入れてください"; return; }
  const plans = items.map((it) => ({ it, ...adviceUsableCombos(it) }));
  // 予算が最低額(全部の買い目を1点100円)に足りなければ最低額で登録する(2026-12-25 ユーザー要望。必ず全部の買い目が入る)
  const minYen = betAdviceModule.adviceMinBudget ? betAdviceModule.adviceMinBudget(plans.map((p) => ({ points: p.combos.length }))) : 0;
  const raised = budget > 0 && minYen > budget;
  if (raised) budget = minYen;
  // 予算の配分は表が選んだもの(2026-12-29。a.shares。並んでいる買い目と同じ順。取消で買い目が作れないものは除いて割合を直す)
  const shares = adviceSharesFor(paceAdviceShown, items);
  const units = budget ? betAdviceModule.allocateAdviceBudget(budget, plans.map((p) => ({ points: p.combos.length, single: p.it.combos.length === 1 && p.it.method === "normal" })), shares) : plans.map(() => 100);
  let points = 0, yen = 0;
  for (const [pi, { it, byNum, combos: usable }] of plans.entries()) {
    const unit = units[pi];
    if (!unit) continue;
    const combos = usable
      .map((c) => ({ amount: unit, selections: c.map((n) => { const e = byNum.get(n); return { horse_number: n, waku_number: e.waku_number || null, horse_name: e.horse_name || "", jockey: e.jockey || "" }; }) }));
    if (!combos.length) continue;
    yen += unit * combos.length;
    window.addToCart({ race_id: race.id, race_date: race.race_date, track: race.track, race_number: race.race_number, race_name: race.race_name || "", bet_type: it.bet_type, method: it.method, structure: combos.length === it.combos.length ? it.structure || null : null, combos });
    points += combos.length;
  }
  const skipped = budget ? plans.filter((p, i) => p.combos.length && !units[i]).length : 0;
  if (msg) msg.textContent = points ? `${points}点・合計${yen.toLocaleString()}円をかごへ入れました${raised ? `(予算が最低額に足りないため、最低額 ${minYen.toLocaleString()}円で入れました)` : ""}${skipped ? `(予算が足りず${skipped}つの買い目は入れていません)` : ""}` : budget ? "予算が足りず登録できません" : "登録できる買い目がありません";
}

let raceFactors = null; // { raceId, status: "loading"|"done"|"error"|"paused", data }

// ---- 予想人気・予想オッズの目安(2026-12-07。docs/design/screens.md「予想人気・予想オッズ」。計算はサーバーの _lib/popularity.js) ----
// 出馬表の各馬の行(馬名の後ろ)と、展開・時計タブの総合推奨馬の表の列に出す。式がまだ無い・読めないときは何も出さない
const PREDICTED_POPULARITY_NOTE = "過去のレースの人気の付き方から予想した単勝人気と、その人気の過去の勝ち馬の単勝オッズの目安(実際のオッズではありません)";
function predictedPopularityText(p) {
  if (!p || !p.rank) return "";
  const odds = p.odds ? (p.odds < 10 ? p.odds.toFixed(1) : String(Math.round(p.odds))) : "";
  return `${p.rank}人${odds ? ` 約${odds}倍` : ""}`;
}
// 出馬表の行の空欄(.pred-pop)を埋める。馬名(空白を正規化)で当てる
function applyPredictedPopularity() {
  if (!horsesEl || !selectedRace) return;
  const st = raceFactors && raceFactors.raceId === selectedRace.id && raceFactors.status === "done" ? raceFactors.data : null;
  const byName = new Map();
  if (st && Array.isArray(st.popularity)) st.horses.forEach((h, i) => byName.set(normalizeHorseName(h.horse_name || ""), st.popularity[i]));
  horsesEl.querySelectorAll(".pred-pop").forEach((el) => {
    const text = predictedPopularityText(byName.get(el.dataset.popName));
    el.textContent = text ? `予${text}` : "";
    el.title = text ? PREDICTED_POPULARITY_NOTE : "";
  });
}

// 2026-12-07〜 出馬表にも予想人気を出すため、どのタブでもレースを開いたときに読む(以前は展開・時計タブを開いたときだけ)
function ensureRaceFactors() {
  if (!selectedRace) return;
  const rid = selectedRace.id;
  if (raceFactors && raceFactors.raceId === rid) return; // 取得済み・取得中・失敗済み
  raceFactors = { raceId: rid, status: "loading", data: null };
  // 2026-12-22〜 仮想着順の計算(finish-calc.js)・硬荒とおすすめの買い目(bet-advice.js)も画面で使う(その日の傾向で調整した点で出し直す)
  const marksModule = recommendMarksModule ? Promise.resolve(recommendMarksModule)
    : Promise.all([import("./recommend-marks.js"), import("./finish-calc.js"), import("./bet-advice.js"), import("./race-sim.js")]).then(([m, f, b, s]) => {
      finishCalcModule = f;
      betAdviceModule = b;
      raceSimModule = s;
      return m;
    });
  Promise.all([
    authedFetch(`/api/data-search/race-factors?race_id=${encodeURIComponent(rid)}`)
      .then(res => {
        if (res.status === 503) return { paused: true };
        return res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`));
      }),
    marksModule,
  ])
    .then(([data, mod]) => {
      recommendMarksModule = mod;
      if (!raceFactors || raceFactors.raceId !== rid) return;
      raceFactors = data.paused ? { raceId: rid, status: "paused", data: null } : { raceId: rid, status: "done", data };
      if (selectedRace && selectedRace.id === rid) { renderPace(); applyPredictedPopularity(); }
    })
    .catch(() => {
      if (!raceFactors || raceFactors.raceId !== rid) return;
      raceFactors = { raceId: rid, status: "error", data: null };
      if (selectedRace && selectedRace.id === rid) renderPace();
    });
}

// { message }(取得中・失敗等)か { data }
function raceFactorsState() {
  const st = raceFactors && raceFactors.raceId === selectedRace.id ? raceFactors : null;
  if (!st || st.status === "loading") return { message: "読み込み中…" };
  if (st.status === "paused") return { message: "D1の使用量が多いため一時停止中です" };
  if (st.status === "error" || !st.data) return { message: "取得に失敗しました" };
  if (!st.data.pace_type) return { message: "このレースのコース・距離が未登録のため出せません" };
  return { data: st.data };
}

// ある要素のベスト5(データのある馬を順位順に)
function paceFactorTopItems(data, f) {
  return data.horses
    .filter(h => !h.factors[f].missing)
    .sort((a, b) => a.factors[f].rank - b.factors[f].rank)
    .slice(0, PACE_TOP_N)
    .map(h => ({
      rank: h.factors[f].rank,
      labelHtml: `${paceHorseLabelHtml(h)}${f === "jockey" ? `<span class="pace-top-jockey">${escapeHtml(h.jockey || "")}</span>` : ""}`,
      valueHtml: escapeHtml(h.factors[f].value || ""),
    }));
}

function paceRecommendPaceHtml() {
  const { data, message } = raceFactorsState();
  if (!data) return `<div class="pace-reco-block"><h4>展開が有利な馬</h4><p class="pace-none">${escapeHtml(message)}</p></div>`;
  const label = { high: "ハイペース", slow: "スローペース", middle: "ミドルペース" }[data.pace_type];
  return `<div class="pace-reco-block"><h4>展開が有利な馬<span class="pace-reco-pace pace-reco-${data.pace_type}">${label}予想</span></h4>
    ${paceTopListHtml(paceFactorTopItems(data, "pace"), "記録のある馬がいません")}</div>`;
}

function paceRecommendNumberHtml() {
  const head = `<div class="pace-reco-block"><h4>有利な馬番</h4>`;
  const { data, message } = raceFactorsState();
  if (!data) return `${head}<p class="pace-none">${escapeHtml(message)}</p></div>`;
  const empty = data.horses.some(h => h.horse_number === null || h.horse_number === undefined)
    ? "馬番が確定していないため出せません"
    : "馬番帯別の記録がありません";
  return `${head}${paceTopListHtml(paceFactorTopItems(data, "number"), empty)}</div>`;
}

function paceRecommendJockeyHtml() {
  const head = `<div class="pace-reco-block"><h4>騎手</h4>`;
  const { data, message } = raceFactorsState();
  if (!data) return `${head}<p class="pace-none">${escapeHtml(message)}</p></div>`;
  return `${head}${paceTopListHtml(paceFactorTopItems(data, "jockey"), "騎手の記録がありません")}</div>`;
}

// ---- 総合推奨馬(2026-10-13追加。docs/design/screens.md「総合推奨馬」) ----
// 展開・馬番・騎手の各並びの順位を 100(1位)〜0(最下位)の等間隔の点にし(データの無い馬は50点)、
// 重視度の比率(%)を掛けて合計する。比率は全ユーザー共通(GET /api/pace-weights)。重賞はその重賞の比率、無ければ標準の比率。
// 比率はペース予想ごとに持てる(2026-10-14。取得結果の paces からこのレースのペース予想の比率を使う)。
const PACE_FACTOR_LABELS = { pace: "展開", number: "馬番", jockey: "騎手", time: "補正タイム", sexage: "性齢", weight: "馬体重", course: "同コース", week: "週目" };
// サーバー側 _lib/pace-score.js の PACE_FACTORS と同じ(後ろ3つは2026-10-14追加)
const PACE_FACTOR_KEYS = ["pace", "number", "jockey", "time", "sexage", "weight", "course", "week"]; // 週目は2026-10-15追加
let paceWeights = null; // { key, status: "loading"|"done"|"error", data }

// 比率の取得のキー(重賞+コース。2026-10-14 からコースの比率もあるため、コースが違えば取り直す)
function paceWeightsKey() {
  const r = selectedRace;
  return `${r?.graded ? `g${r.graded.id}` : "-"}|${r?.track || ""}|${r?.course_type || ""}|${r?.distance || ""}`;
}

function ensurePaceWeights(force = false) {
  if (!selectedRace || !isPaceView()) return;
  const key = paceWeightsKey();
  if (!force && paceWeights && paceWeights.key === key) return;
  paceWeights = { key, status: "loading", data: null };
  const g = selectedRace.graded;
  // レースも渡す(そのコースの比率を見るため。2026-10-14)。比率は読むだけ(計算は夜間の定時実行・管理者の「今すぐ計算」)
  authedFetch(`/api/pace-weights?race_id=${encodeURIComponent(selectedRace.id)}${g ? `&graded_race_id=${encodeURIComponent(g.id)}` : ""}`)
    .then(res => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then(data => {
      if (!paceWeights || paceWeights.key !== key) return;
      paceWeights = { key, status: "done", data };
      if (selectedRace && paceWeightsKey() === key) renderPace();
    })
    .catch(() => {
      if (!paceWeights || paceWeights.key !== key) return;
      paceWeights = { key, status: "error", data: null };
      if (selectedRace && paceWeightsKey() === key) renderPace();
    });
}

// 比率の変更・保存・自動計算は管理画面「重賞・予想」タブだけで行う(2026-10-14 ユーザー要望)。以前はこの欄に管理者だけ
// 比率の入力(保存前の試し計算つき)・保存・今すぐ計算のボタンがあった。この画面は比率を読んで軸・相手を出すだけ。

// このレースのペース予想("high"|"middle"|"slow"。まだ取得中・出せないときは null = 全ペース共通の比率を使う)
function paceCurrentType() {
  return raceFactorsState().data?.pace_type || null;
}

// 比率の取得結果から、このレースのペース予想に使う比率を選ぶ(2026-10-14。選ぶ順はサーバーの getPaceWeights)
function paceEffectiveWeights(d, pace) {
  return (pace && d.paces?.[pace]) || d;
}

// 軸指数・相手指数(2026-10-14。docs/design/screens.md「軸指数・相手指数」)と推奨馬の印(◎〇▲☆。「推奨馬の印(◎〇▲☆)」)の規則は
// サーバーと共用の public/recommend-marks.js に1か所(2026-11-24。以前はここに paceIndexOf・paceRecommendMarks として同じ規則を書いていた)。
// race-factors の取得と一緒に動的 import する(ensureRaceFactors。このファイルは ES モジュールではないため)
let recommendMarksModule = null;
// 推奨馬の役割の説明(2026-12-31。public/recommend-marks.js の ROLE_MARKS と同じ並び)
const PACE_ROLE_NOTES = ["軸指数+相手指数の1位", "◎を除いた仮想着順の最上位。◎と競りそう・負けても3着内に来そうな馬", "展開の点が出走馬の上位3分の1の馬(◎〇を除く)のうち、予想人気の最上位",
  "予想単勝10倍以上の馬(◎〇▲を除く)のうち、展開の点が上位3分の1で仮想着順の最上位。いなければ10倍以上の馬の仮想着順の最上位"];
let finishCalcModule = null; // public/finish-calc.js(2026-12-22)
let betAdviceModule = null;  // public/bet-advice.js(2026-12-22)
let raceSimModule = null;    // public/race-sim.js(2026-12-22。レースシミュレーション)
let raceSimInput = null;     // 推奨馬の描画で作る、シミュレーションの材料(仮想着順の並び・脚質)
let raceSimStop = null;      // 動いているシミュレーションを止める関数
let paceTotalSort = "total"; // 表の並び "total" | "axis" | "partner"(レースを切り替えても保つ。既定は合計〈2026-11-04 ユーザー要望。以前は軸指数〉)

// 軸・相手それぞれの比率(このレースのペース予想の比率)
function paceKindWeights(ws, pace) {
  return {
    axis: paceEffectiveWeights(ws.data, pace),
    partner: paceEffectiveWeights(ws.data.partner || ws.data, pace),
  };
}

// ---- その日の傾向で調整(2026-12-07 ゲストの要望・仕様確認済み。docs/design/screens.md「その日の傾向で調整」) ----
// 見る人が、その日の競馬場の傾向(逃げ・先行が残る/差しが届く・有利な馬番)に合わせて、総合推奨馬の軸指数・相手指数へ点を足す。
// 足すのはこの画面の表と推奨馬の印(◎〇△★)、2026-12-22〜 仮想着順・硬荒・おすすめの買い目も。自信度・予想人気・推奨馬比較・サーバーの記録は標準の点のまま。
// 保存はブラウザ(localStorage)に「開催日×競馬場」ごと。馬番は距離で傾向が違うため「開催日×競馬場×距離」ごと。ログインは要らない(ゲストも使える)。
// 操作はボタンとスライドバーだけ(ユーザー要望: キー入力ではなく)。D1 は読まない
const TUNE_KEY_PREFIX = "kb-pace-tune:";
const TUNE_MAX = 5;          // 足す点の上限(軸指数・相手指数に直接足す)
const TUNE_KEEP_DAYS = 7;    // これより古い開催日の設定は消す
const TUNE_STYLE_GROUPS = { front: ["逃げ", "先行"], back: ["差し", "追込"] };
let paceTuneOpen = false;
function paceTuneKey(race) { return `${TUNE_KEY_PREFIX}${race.race_date}:${race.track}`; }
function loadPaceTune(race) {
  try {
    const v = JSON.parse(localStorage.getItem(paceTuneKey(race)) || "null");
    return v && typeof v === "object" ? { style: v.style || "", styleLv: Number(v.styleLv) || 0, nums: v.nums && typeof v.nums === "object" ? v.nums : {} } : { style: "", styleLv: 0, nums: {} };
  } catch { return { style: "", styleLv: 0, nums: {} }; }
}
function savePaceTune(race, tune) {
  try {
    localStorage.setItem(paceTuneKey(race), JSON.stringify(tune));
    // 古い開催日の設定を消す
    const limit = new Date(Date.now() - TUNE_KEEP_DAYS * 86400000).toISOString().slice(0, 10);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(TUNE_KEY_PREFIX) && k.slice(TUNE_KEY_PREFIX.length, TUNE_KEY_PREFIX.length + 10) < limit) localStorage.removeItem(k);
    }
  } catch { /* 保存できなくても表示は変える */ }
}
function paceTuneNum(tune, race, maxNum) {
  const n = tune.nums?.[String(race.distance || "")] || {};
  const from = Math.min(Math.max(1, Number(n.from) || 1), maxNum);
  const to = Math.min(Math.max(from, Number(n.to) || maxNum), maxNum);
  return { from, to, lv: Math.min(TUNE_MAX, Math.max(0, Number(n.lv) || 0)) };
}
// その馬に足す点(脚質と馬番の合計)と内訳
function paceTuneBonusOf(h, tune, num) {
  let v = 0;
  const notes = [];
  if (tune.style && tune.styleLv > 0 && (TUNE_STYLE_GROUPS[tune.style] || []).includes(h.style)) { v += tune.styleLv; notes.push(`${h.style}+${tune.styleLv}`); }
  const hn = Number(h.horse_number);
  if (num.lv > 0 && Number.isInteger(hn) && hn >= num.from && hn <= num.to) { v += num.lv; notes.push(`${hn}番+${num.lv}`); }
  return { v, note: notes.join("・") };
}
function paceTuneHtml(race, tune, num, maxNum) {
  const active = (tune.style && tune.styleLv > 0) || num.lv > 0;
  const styleBtn = (val, label) => `<button type="button" class="pace-tune-btn ${tune.style === val ? "active" : ""}" data-tune-style="${val}">${label}</button>`;
  const course = `${race.course_type || ""}${race.distance ? `${race.distance}m` : ""}`;
  return `
    <details class="pace-tune" ${paceTuneOpen ? "open" : ""}>
      <summary>その日の傾向で調整${active ? ` <span class="pace-tune-on">調整中</span>` : ""}<small>(${escapeHtml(`${race.race_date.slice(5).replace("-", "/")} ${race.track}`)}の全レースに効きます・この画面だけ)</small></summary>
      <div class="pace-tune-row">
        <span class="pace-tune-label">脚質</span>
        ${styleBtn("back", "差し・追込が有利")}${styleBtn("", "標準")}${styleBtn("front", "逃げ・先行が有利")}
      </div>
      <div class="pace-tune-row">
        <span class="pace-tune-label">強さ</span>
        <input type="range" min="0" max="${TUNE_MAX}" step="1" value="${tune.styleLv}" data-tune="styleLv" ${tune.style ? "" : "disabled"} aria-label="脚質の強さ">
        <output class="pace-tune-val">+${tune.styleLv}</output>
      </div>
      <div class="pace-tune-row">
        <span class="pace-tune-label">有利な馬番<small>(${escapeHtml(course)})</small></span>
        <input type="range" min="1" max="${maxNum}" step="1" value="${num.from}" data-tune="from" aria-label="有利な馬番の始め">
        <output class="pace-tune-val">${num.from}番</output>〜
        <input type="range" min="1" max="${maxNum}" step="1" value="${num.to}" data-tune="to" aria-label="有利な馬番の終わり">
        <output class="pace-tune-val">${num.to}番</output>
      </div>
      <div class="pace-tune-row">
        <span class="pace-tune-label">強さ</span>
        <input type="range" min="0" max="${TUNE_MAX}" step="1" value="${num.lv}" data-tune="numLv" aria-label="馬番の強さ">
        <output class="pace-tune-val">+${num.lv}</output>
      </div>
      <p class="pace-tune-note">当てはまる馬の軸指数・相手指数に、強さの点を足します(脚質は前走の位置取り)。仮想着順・推奨馬の印・硬荒・おすすめの買い目・総合推奨馬の表が変わり、自信度・予想人気は変わりません。
        <button type="button" class="ghost-btn pace-tune-reset" ${active ? "" : "disabled"}>元に戻す</button></p>
    </details>`;
}
// 調整の操作。値を変えたら保存して描き直す(ドラッグ中は数字だけ変える)
function setupPaceTune() {
  const box = recommendEl?.querySelector(".pace-tune");
  if (!box || !selectedRace) return;
  const race = selectedRace;
  box.addEventListener("toggle", () => { paceTuneOpen = box.open; });
  const update = (fn) => {
    const tune = loadPaceTune(race);
    fn(tune);
    savePaceTune(race, tune);
    renderPace();
  };
  box.querySelectorAll("[data-tune-style]").forEach((b) => b.addEventListener("click", () => update((t) => {
    t.style = b.dataset.tuneStyle;
    if (t.style && !t.styleLv) t.styleLv = 2;
    if (!t.style) t.styleLv = 0;
  })));
  box.querySelectorAll("input[data-tune]").forEach((inp) => {
    const out = inp.nextElementSibling;
    inp.addEventListener("input", () => { if (out) out.textContent = inp.dataset.tune.endsWith("Lv") ? `+${inp.value}` : `${inp.value}番`; });
    inp.addEventListener("change", () => update((t) => {
      const v = Number(inp.value);
      if (inp.dataset.tune === "styleLv") { t.styleLv = v; return; }
      const d = String(race.distance || "");
      const cur = { ...(t.nums[d] || {}) };
      if (inp.dataset.tune === "numLv") cur.lv = v;
      else cur[inp.dataset.tune] = v;
      if (cur.from && cur.to && cur.from > cur.to) { if (inp.dataset.tune === "from") cur.to = cur.from; else cur.from = cur.to; }
      t.nums[d] = cur;
    }));
  });
  box.querySelector(".pace-tune-reset")?.addEventListener("click", () => update((t) => {
    t.style = ""; t.styleLv = 0;
    delete t.nums[String(race.distance || "")];
  }));
}

function paceTotalSectionHtml(entries) {
  const head = `<h3 class="pace-heading">総合推奨馬</h3>`;
  const ws = paceWeights && paceWeights.key === paceWeightsKey() ? paceWeights : null;
  if (!ws || ws.status === "loading") return `${head}<p class="pace-none">読み込み中…</p>`;
  if (ws.status === "error" || !ws.data) return `${head}<p class="pace-none">比率を取得できませんでした</p>`;
  const kw = paceKindWeights(ws, paceCurrentType());
  // 比率・出どころ・過去の成績の表示は2026-10-14にユーザー要望で外した(比率は重賞検索の検証・管理画面で見る)

  const { data: rf, message } = raceFactorsState();
  if (!rf) return `${head}<p class="pace-none">${escapeHtml(message)}</p>`;
  // 点数(偏差値)はサーバー(race-factors)で計算済み。データの無い要素は設定の点で入っている(missing)
  // 総合点へ直接足す評価点(間隔。2026-10-15。サーバーの total_adjust)
  const { indexedHorse, pickRecommended, pickRoles, ROLE_MARKS, ROLE_LABELS } = recommendMarksModule;
  // その日の傾向で調整(2026-12-07): 見る人が設定した点を軸指数・相手指数へ足す(この画面だけ)
  const tune = loadPaceTune(selectedRace);
  const maxNum = Math.max(1, ...rf.horses.map(h => Number(h.horse_number) || 0), rf.horses.length);
  const tuneNum = paceTuneNum(tune, selectedRace, maxNum);
  const rows = rf.horses.map(h => {
    const b = paceTuneBonusOf(h, tune, tuneNum);
    const adj = Number(h.total_adjust?.value) || 0; // 相手指数だけ別の点(partner_value)は前走中央の加点(2026-12-30)
    return { e: h, f: h.factors, extra: h.total_adjust, tune: b, horse_number: h.horse_number, ...indexedHorse(h.factors, { value: adj + b.v, partner_value: (Number(h.total_adjust?.partner_value ?? adj) || 0) + b.v }, kw.axis, kw.partner) };
  });
  rows.forEach(x => { x.total = x.axis + x.partner; });
  // 裏で使う4頭(総合・爆走・安定・展開)。先頭が◎。硬・荒とおすすめの買い目に使い、画面には出さない(2026-12-31〜)
  const base = pickRecommended(rows).map(({ x }) => x);
  // 仮想着順(2026-12-22〜 その日の傾向で調整した点を当てる。調整が無ければサーバーの並びのまま)
  const adds = rows.map(x => Number(x.tune?.v) || 0);
  const tuned = adds.some(v => v !== 0);
  const calc = rf.finish?.calc;
  const finishHorses = tuned && calc && finishCalcModule ? finishCalcModule.finishFromScores(finishCalcModule.tunedFinishScores(calc, adds), calc) : rf.finish?.horses || null;
  // 硬・荒とおすすめの買い目(調整した印・仮想着順で出し直す。自信度はサーバーの標準の点のまま)
  const pickIdx = base.map(x => rows.indexOf(x));
  const rough = betAdviceModule && finishHorses ? betAdviceModule.roughnessOf(pickIdx, finishHorses) : rf.rough || null;
  const advice = betAdviceModule ? betAdviceModule.betAdviceOf({ local: Boolean(rf.local), graded: Boolean(rf.graded_race), rough, confidence: rf.confidence, table: rf.advice_table || null, pushed: Boolean(rf.push?.pushed), pushP: rf.push?.p ?? null }) : rf.advice || null;
  // レースシミュレーション(2026-12-22): 仮想着順(調整した並び)と脚質。描画は renderPace の後(setupRaceSim)
  raceSimInput = finishHorses && finishHorses.length === rf.horses.length ? {
    distance: selectedRace.distance, track: selectedRace.track, courseType: selectedRace.course_type, direction: selectedRace.course_direction, paceType: rf.pace_type,
    horses: rf.horses.map((h, i) => ({ num: h.horse_number, waku: h.waku_number, style: h.style, posRatio: h.pos_ratio, rank: finishHorses[i]?.rank, time: finishHorses[i]?.time })),
  } : null;
  // 予想人気(2026-12-07。サーバーの popularity。horses と同じ並び)
  const popOf = new Map(Array.isArray(rf.popularity) ? rf.horses.map((h, i) => [h, rf.popularity[i]]) : []);
  const popCol = popOf.size > 0;
  // 画面に出す推奨馬の4つの役割(2026-12-31。◎単勝・〇相手・▲展開・☆穴馬。public/recommend-marks.js の pickRoles)。該当なしは null
  const roles = pickRoles(pickIdx[0], rows.map((x, i) => ({
    horse_number: x.horse_number, pace: x.f.pace?.missing ? null : x.f.pace?.score, rank: finishHorses?.[i]?.rank, pop: rf.popularity?.[i]?.rank, odds: rf.popularity?.[i]?.odds,
  }))).map((i) => (i == null ? null : rows[i]));
  const markOf = (x) => ROLE_MARKS[roles.findIndex((r) => r?.e === x.e)] || ""; // 表の行は paceRanked が複製したものなので、元の馬(e)で比べる
  // 予想を反映(2026-12-31〜): 推奨馬の4つの役割と、残りの仮想着順の1〜4位
  const byRank6 = finishHorses ? rows.map((x, i) => ({ x, r: finishHorses[i]?.rank })).filter(o => o.r >= 1 && o.r <= 6).sort((a, b) => a.r - b.r) : [];
  const byRank = byRank6.filter(o => o.r <= 4);
  paceAdviceShown = advice;
  paceAdviceBuy = byRank.length && byRank[0].r === 1 ? {
    axis: byRank[0].x.e.horse_number,
    finish24: byRank.slice(1).map(o => o.x.e.horse_number),
    finish26: byRank6.slice(1).map(o => o.x.e.horse_number), // 仮想2〜6位(重賞の表の相手。2026-12-25)
    picks: base.map(x => x.e.horse_number),
    index: betAdviceModule?.adviceIndexOrder ? betAdviceModule.adviceIndexOrder(rows.map(x => x.e.horse_number), rows.map(x => x.total)) : [], // 地方の馬単の相手(2026-12-31)
  } : null;
  paceRecommendForApply = {
    finish: byRank.map(o => ({ horse_number: o.x.e.horse_number, rank: o.r })),
    picks: roles.map((x, k) => (x ? { horse_number: x.e.horse_number, mark: ROLE_MARKS[k] } : null)).filter(Boolean),
  };
  // 推奨馬は印だけ(2026-10-25 ユーザー要望。根拠の指数は出さない。指数は下の表)
  // 「予想を反映」(2026-10-26): 押した人の予想印のうち、この4頭の印だけを上書きする(ゲストは予想印が無いので出さない)
  const pickHtml = `
    <div class="pace-pick">
      ${paceAdviceHtml(advice)}
      <div class="pace-pick-row">
        ${base.length ? roles.map((x, k) => `<span class="pace-chip pace-role" title="${escapeAttr(PACE_ROLE_NOTES[k])}"><b class="pace-pick-mark">${ROLE_MARKS[k]}</b><small class="pace-pick-label">${escapeHtml(ROLE_LABELS[k])}</small> ${x ? paceHorseLabelHtml(x.e) : `<span class="pace-none">該当なし</span>`}</span>`).join("") : `<span class="pace-none">—</span>`}
        ${base.length && !GUEST_VIEW ? `<button type="button" class="ghost-btn pace-apply-marks-btn">予想を反映</button><span class="pace-apply-marks-msg ticket-sub"></span>` : ""}</div>
      ${rf.data_shortage?.flagged ? `<p class="pace-data-shortage" title="初競馬場かつ初距離の馬・補正タイムのデータが無い馬が出走馬の2割以上。補正タイムが当てになりにくいレースです">データ不足(初競馬場・初距離 ${rf.data_shortage.count}頭/${rf.data_shortage.total}頭)</p>` : ""}
      ${paceConfidenceHtml(rf.confidence)}
      ${courseBiasLineHtml(rf.course_bias)}
    </div>`;
  // データ不足の注記(2026-11-04。地方だけ。サーバーの race-factors の data_shortage。印・複・ワは変えない)
  const sortKey = ["axis", "partner"].includes(paceTotalSort) ? paceTotalSort : "total";
  const ranked = paceRanked(rows, x => -Math.round(x[sortKey] * 10));
  // 点は偏差値(2026-10-14〜)。データ無しの点は管理画面の設定(サーバーで入っている)
  const cell = (x) => (x.missing ? `<span class="pace-none" title="データ無し">−(${Math.round(x.score)})</span>` : `<span title="${escapeAttr(x.value || "")}">${Math.round(x.score)}</span>`);
  const sortTh = (key, label) =>
    `<th><button type="button" class="pace-sort-btn pace-total-sort-btn ${sortKey === key ? "active" : ""}" data-total-sort="${key}">${label}${sortKey === key ? " ▼" : ""}</button></th>`;
  const body = ranked.map(x => `
    <tr class="${markOf(x) ? "pace-total-top" : ""}">
      <td class="pace-total-mark">${markOf(x)}</td>
      <td>${x.rank}</td>
      <td class="pace-time-horse">${paceHorseLabelHtml(x.e)}${x.extra?.note ? ` <small class="pace-none" title="軸指数・相手指数へ直接足し引きした点">${escapeHtml(x.extra.note)}</small>` : ""}</td>
      ${popCol ? `<td class="pace-pred-pop">${predictedPopularityText(popOf.get(x.e))}</td>` : ""}
      <td>${sortKey === "total" ? `<strong>${x.total.toFixed(1)}</strong>` : x.total.toFixed(1)}${x.tune?.v ? ` <small class="pace-tune-plus" title="その日の傾向で調整した点(軸指数・相手指数にそれぞれ足した)">${escapeHtml(x.tune.note)}</small>` : ""}</td>
      <td>${sortKey === "axis" ? `<strong>${x.axis.toFixed(1)}</strong>` : x.axis.toFixed(1)}</td>
      <td>${sortKey === "partner" ? `<strong>${x.partner.toFixed(1)}</strong>` : x.partner.toFixed(1)}</td>
      ${PACE_FACTOR_KEYS.map(f => `<td>${cell(x.f[f])}</td>`).join("")}
    </tr>`).join("");
  // 2026-12-22〜 先頭に調整と仮想着順。2026-12-23〜 その下に推奨馬(おすすめの買い目・4頭の印・予想を反映・自信度)、
  // レースシミュレーション、総合推奨馬の見出しと表の順(ユーザー要望。以前は推奨馬の印がシミュレーションの下の見出しの中)
  return `${paceTuneHtml(selectedRace, tune, tuneNum, maxNum)}${paceFinishSectionHtml(rf, finishHorses, tuned)}${pickHtml}${raceSimSectionHtml()}${head}
    <div class="table-wrap">
      <table class="horse-history-table pace-time-table pace-total-table">
        <thead><tr><th></th><th>順位</th><th>馬</th>${popCol ? `<th title="${escapeAttr(PREDICTED_POPULARITY_NOTE)}">予想人気</th>` : ""}${sortTh("total", "合計")}${sortTh("axis", "軸指数")}${sortTh("partner", "相手指数")}${PACE_FACTOR_KEYS.map(f => `<th>${PACE_FACTOR_LABELS[f]}</th>`).join("")}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

// 「予想を反映」(2026-10-26 ユーザー要望。docs/design/screens.md「推奨馬の印(◎〇▲☆)」): 押した人の予想印へ上書きする。
// 2026-12-22〜(ユーザー要望・仕様確認済み): 仮想着順の1位◎・2位○・3位▲・4位△、推奨馬の総合(◎)・安定(△)の馬は△、爆走(〇)・展開(★)の馬は☆。
//   同じ馬に重なれば強い印(◎>○>▲>△>☆)。仮想着順はその日の傾向で調整した並び。△・☆は複数頭に付くことがある
//   (以前〈〜2026-12-21〉: 推奨の4頭の印 ◎〇▲☆ をそのまま付けた)
// 2026-12-31〜(ユーザー要望・仕様確認済み): 役割の ◎単勝→◎・〇相手→○・▲展開→▲・☆穴馬→☆、残りの仮想着順の1〜4位→△。以前は仮想着順の順に◎○▲△と、総合・安定△、爆走・展開☆
// 対象の馬以外の印は変えない(同じ印がほかの馬に付いていても消さない)。馬番が未確定の馬は付けられない
let paceRecommendForApply = { finish: [], picks: [] }; // 最後に描いた仮想着順の1〜4位と推奨馬の役割
const APPLY_FINISH_MARK = "△"; // 役割の付かない仮想着順の1〜4位
const APPLY_PICK_MARKS = { "◎": "◎", "〇": "○", "▲": "▲", "☆": "☆" }; // 推奨馬の役割の印 → 予想印
const APPLY_STRENGTH = ["◎", "○", "▲", "△", "☆"];
function recommendApplyTargets() {
  const out = new Map(); // 馬番 -> 印
  const put = (hn, mark) => {
    if (hn === null || hn === undefined || !mark) return;
    if (!out.has(Number(hn))) out.set(Number(hn), mark); // 役割の印が先
  };
  paceRecommendForApply.picks.forEach(x => put(x.horse_number, APPLY_PICK_MARKS[x.mark]));
  paceRecommendForApply.finish.forEach(x => put(x.horse_number, APPLY_FINISH_MARK));
  return [...out].map(([horse_number, mark]) => ({ horse_number, mark })).sort((a, b) => APPLY_STRENGTH.indexOf(a.mark) - APPLY_STRENGTH.indexOf(b.mark) || a.horse_number - b.horse_number);
}
async function applyRecommendMarks(btn) {
  const msg = btn.parentElement.querySelector(".pace-apply-marks-msg");
  const targets = recommendApplyTargets();
  if (!targets.length) { if (msg) msg.textContent = "馬番が確定していないため反映できません"; return; }
  btn.disabled = true;
  const nums = new Set(targets.map(x => x.horse_number));
  prediction.marks = (prediction.marks || []).filter(x => !nums.has(Number(x.horse_number)));
  for (const x of targets) prediction.marks.push({ horse_number: x.horse_number, mark: x.mark });
  applyPrediction(); // 出馬表・馬柱の印へすぐ反映してから保存する
  const ok = await savePredictionMarks();
  btn.disabled = false;
  if (!ok) { if (msg) msg.textContent = "印の保存に失敗しました。もう一度押してください"; return; }
  const all = [...paceRecommendForApply.finish, ...paceRecommendForApply.picks];
  const skipped = all.some(x => x.horse_number === null || x.horse_number === undefined);
  const noFinish = !paceRecommendForApply.finish.length;
  if (msg) msg.textContent = `予想印に反映しました(${targets.map(x => `${x.mark}${x.horse_number}`).join(" ")}${noFinish ? "。仮想着順がまだ無いため推奨馬の印だけ" : ""}${skipped ? "。馬番未確定の馬は反映していません" : ""})`;
}

// 総合推奨馬の表の並べ替え(合計〈2026-10-25。2026-11-04〜既定・左端〉 / 軸指数 / 相手指数)
function setupPaceTotalSort() {
  recommendEl?.querySelectorAll(".pace-total-sort-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      paceTotalSort = btn.dataset.totalSort;
      renderPace();
    });
  });
}

function paceRecommendSectionHtml(entries) {
  return `
    ${paceTotalSectionHtml(entries)}
    <h3 class="pace-heading">推奨馬</h3>
    <div class="pace-reco">
      ${paceRecommendPaceHtml()}
      ${paceRecommendNumberHtml()}
      ${paceRecommendJockeyHtml()}
    </div>`;
}

// ⑤ 補正タイム順位(2026-10-12追加。docs/design/data-search.md「競馬場傾向タブ」): 全場・同距離の走を、競馬場と馬場の
//    補正値で「今回の競馬場・良馬場」に換算したタイム(horse-best の corrected)の速い順。補正値の元はデータ検索「競馬場傾向」。
// Rt順(2026-12-12 ユーザー要望。docs/design/screens.md「Rt順」): 近5走(このレースより前・取消/除外を除く)のレーティングの最高の高い順。
// 前走のRt・Rtのある走の数も出す。Rt は JRA公式PC版の結果の一部のレースだけに載る(race_results.rating)。horseHistory を使う(追加の通信なし)
function paceRatingSectionHtml(entries) {
  const heading = `<h3 class="pace-heading">Rt順(近5走の最高)</h3>`;
  const date = String(selectedRace.race_date || "");
  const ranked = [];
  const none = [];
  for (const e of entries) {
    const runs = (horseHistory[normalizeHorseName(e.horse_name)] || [])
      .filter(r => r && (!date || String(r.race_date || "") < date) && r.status !== "scratched" && r.status !== "excluded")
      .slice(0, 5);
    const rated = runs.filter(r => r.rating != null && Number.isFinite(Number(r.rating)));
    if (!rated.length) { none.push(e); continue; }
    const best = rated.reduce((a, b) => (Number(b.rating) > Number(a.rating) ? b : a));
    const last = runs[0] && runs[0].rating != null ? Number(runs[0].rating) : null;
    ranked.push({ e, best, max: Number(best.rating), last, n: rated.length, runs: runs.length });
  }
  const sorted = paceRanked(ranked, x => -x.max).sort((a, b) => a.rank - b.rank || (b.last ?? -1) - (a.last ?? -1) || paceNumberOf(a.e) - paceNumberOf(b.e));
  const rtText = (v) => (Number.isInteger(v) ? String(v) : Number(v).toFixed(1));
  const rows = sorted.map(x => `
      <tr>
        <td>${x.rank}</td>
        <td class="pace-time-horse">${paceHorseLabelHtml(x.e)}</td>
        <td><strong>${rtText(x.max)}</strong></td>
        <td title="${escapeAttr(x.best.race_name || "")}">${escapeHtml([formatDateMd(x.best.race_date), x.best.track, x.best.race_name, x.best.finish_position != null ? `${x.best.finish_position}着` : null].filter(Boolean).join(" "))}</td>
        <td>${x.last != null ? rtText(x.last) : "—"}</td>
        <td>${x.n}/${x.runs}</td>
      </tr>`).join("");
  none.sort((a, b) => paceNumberOf(a) - paceNumberOf(b));
  return `${heading}
    ${sorted.length ? `
      <div class="table-wrap">
        <table class="horse-history-table pace-time-table">
          <thead><tr><th>順位</th><th>馬</th><th>最高Rt</th><th>その走</th><th>前走Rt</th><th title="近5走のうちRtのある走の数">Rtのある走</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>` : `<p class="pace-none">近5走にRtのある馬はいません(Rt は JRA公式の結果の一部のレースだけに載ります)</p>`}
    ${sorted.length && none.length ? `<p class="pace-time-none"><span>Rtなし</span>${none.map(e => `<span class="pace-chip">${paceHorseLabelHtml(e)}</span>`).join("")}</p>` : ""}`;
}

function paceCorrectedSectionHtml(entries) {
  const course = formatCourseText(selectedRace.course_type, selectedRace.distance);
  // 2026-10-16: 全場の同じ距離に加えて、同じ競馬場の ±200m の走も距離を換算して使う
  // 2026-11-02: このコースを走ったことがある馬は、このコースの走だけを使う(±200m・ほかの競馬場・直近2走は混ぜない)
  // 2026-10-16: 初コースの馬は過去5走を換算するようにしたので、見出しは「どこに換算したか」だけにした
  const heading = `<h3 class="pace-heading">補正タイム順位(${escapeHtml(selectedRace.track || "")}${escapeHtml(course || "")}に換算)</h3>`;
  const st = horseBest && horseBest.raceId === selectedRace.id ? horseBest : null;
  if (!st || st.status === "loading") return `${heading}<p class="pace-none">読み込み中…</p>`;
  if (st.status === "error" || !st.data) return `${heading}<p class="pace-none">取得に失敗しました</p>`;
  if (!st.data.condition || !selectedRace.track) return `${heading}<p class="pace-none">このレースの競馬場・コース・距離が未登録のため出せません</p>`;

  const ranked = [];
  const none = [];
  for (const e of entries) {
    const c = (st.data.horses || {})[normalizeHorseName(e.horse_name)]?.corrected;
    if (c) ranked.push({ e, c });
    else none.push(e);
  }
  const sorted = paceRanked(ranked, x => x.c.corrected_seconds);
  const top = sorted.length ? sorted[0].c.corrected_seconds : 0;
  const secText = (sec) => {
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    return m ? `${m}:${s.toFixed(1).padStart(4, "0")}` : s.toFixed(1);
  };
  const adjText = (a) => (Math.abs(a) < 0.005 ? "±0.0" : `${a > 0 ? "+" : "−"}${Math.abs(a).toFixed(1)}`);
  const rows = sorted.map((x, i) => `
      <tr>
        <td>${x.rank}</td>
        <td class="pace-time-horse">${paceHorseLabelHtml(x.e)}</td>
        <td><strong>${secText(x.c.corrected_seconds)}</strong>${x.c.partial ? `<span title="補正値が出せない部分を0として計算">※</span>` : ""}${
          // 何走の平均か(2026-10-16。直近1年の走〈無ければ全期間〉の、最速と最遅を除いた平均)。右の列は使った中の最速の走
          // 初コース(この競馬場のこの距離を走ったことがない。2026-10-16): 同じ芝ダの過去5走を換算した平均。「初コース」と添える
          // 同コースと過去5走の換算を混ぜた馬(2026-11-08): 「同コース+過去5走」
          x.c.mode === "mix"
            ? `<br><small class="pace-none" title="${escapeAttr(`このコースの${x.c.runs_used}走の平均 ${secText(x.c.course_seconds)} と、同じ芝ダの過去${x.c.last_total}走をこの競馬場・距離に換算した平均 ${secText(x.c.last_seconds)} を ${x.c.same_weight}:1 で混ぜた値(新しい走ほど重く数える)。右の列はこのコースの走の最速`)}">同コース+過去${x.c.last_total}走</small>`
            : x.c.mode === "last"
            ?`<br><small class="pace-none" title="${escapeAttr(`この競馬場のこの距離は初めてのため、同じ芝ダの過去${x.c.runs_total}走をこの競馬場・距離に換算${x.c.runs_total > 2 ? "し、最速と最遅を除いた" : "した"}平均(新しい走ほど重く数える)。最速は ${secText(x.c.fastest_seconds)}`)}">初コース・${x.c.runs_used}走平均</small>`
            : x.c.runs_used > 1 ? `<br><small class="pace-none" title="${escapeAttr(`${x.c.recent_only ? "直近1年" : "全期間"}のこのコースの${x.c.runs_total}走${x.c.runs_total > 2 ? "から最遅を除いた" : "の"}平均(新しい走ほど重く数える)。最速は ${secText(x.c.fastest_seconds)}`)}">${x.c.runs_used}走平均</small>` : ""}</td>
        <td>${i === 0 ? "—" : `+${(x.c.corrected_seconds - top).toFixed(1)}`}</td>
        <td>${escapeHtml(x.c.time_text)}${x.c.run_distance ? `<br><small class="pace-none" title="${x.c.run_distance}mの走をこの競馬場・距離に換算(補正の列は競馬場・馬場と距離の換算の合計)">${x.c.run_distance}m換算</small>` : ""}</td>
        <td>${escapeHtml(x.c.track || "—")}</td>
        <td>${escapeHtml(x.c.track_condition || "—")}</td>
        <td>${adjText(x.c.adj)}</td>
        <td>${x.c.run_last3f != null ? Number(x.c.run_last3f).toFixed(1) : "—"}</td>
        <td>${x.c.weight_carried != null ? Number(x.c.weight_carried).toFixed(1) : "—"}${x.c.kg_adj ? ` <small title="今回の斤量${x.c.today_weight != null ? Number(x.c.today_weight).toFixed(1) : ""}kgとの差の補正(補正タイムに含む)">(${adjText(x.c.kg_adj)})</small>` : ""}</td>
        <td>${escapeHtml(x.c.jockey || "—")}</td>
        <td title="${escapeAttr(x.c.race_name || "")}">${escapeHtml([formatDateMd(x.c.race_date), x.c.finish_position != null ? `${x.c.finish_position}着` : null].filter(Boolean).join(" "))}</td>
      </tr>`).join("");
  none.sort((a, b) => paceNumberOf(a) - paceNumberOf(b));
  return `${heading}
    ${sorted.length ? `
      <div class="table-wrap">
        <table class="horse-history-table pace-time-table">
          <thead><tr><th>順位</th><th>馬</th><th>補正タイム</th><th>差</th><th>元のタイム</th><th>競馬場</th><th>馬場</th><th>補正</th><th>上がり3F</th><th>斤量</th><th>騎手</th><th>その走</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>` : `<p class="pace-none">この距離を走ったことのある馬はいません</p>`}
    ${none.length ? `<p class="pace-time-none"><span>走なし</span>${none.map(e => `<span class="pace-chip">${paceHorseLabelHtml(e)}</span>`).join("")}</p>` : ""}`;
}

// ---------- 仮想着順(2026-12-07。docs/design/screens.md「仮想着順」。計算はサーバーの _lib/popularity.js の predictFinish) ----------
// race-factors の finish({ cond, cond_assumed, horses: [{ rank, win, time }], calc }。horses と同じ並び)を仮想の着順に並べる。
// 2026-12-22〜 推奨馬タブの先頭に出し、その日の傾向で調整した点を public/finish-calc.js で当てて並べ直す。追加の通信は無い
function finishTimeText(sec) {
  if (sec == null) return "—";
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return m ? `${m}:${s.toFixed(1).padStart(4, "0")}` : s.toFixed(1);
}
// 推奨馬タブの先頭(2026-12-22〜。以前は仮想着順タブ)。horses: 仮想着順(出走馬の並び。調整した点で出し直したもの)、tuned: 調整中か
function paceFinishSectionHtml(rf, horses, tuned) {
  const head = `<h3 class="pace-heading">仮想着順${tuned ? ` <span class="pace-tune-on">調整中</span>` : ""}</h3>`;
  const fin = rf.finish;
  if (!fin || !Array.isArray(horses) || horses.length !== rf.horses.length) return `${head}<p class="pace-none">まだ出せません(式は夜間の計算で作ります)</p>`;
  const pops = Array.isArray(rf.popularity) ? rf.popularity : [];
  const items = rf.horses.map((h, i) => ({ h, f: horses[i], p: pops[i] })).sort((a, b) => a.f.rank - b.f.rank);
  const winTime = items[0]?.f.time ?? null;
  const rows = items.map(({ h, f, p }) => {
    const gap = f.time != null && winTime != null && f.rank > 1 ? `+${(f.time - winTime).toFixed(1)}` : "";
    return `<tr>
      <td>${f.rank}</td>
      <td class="pace-time-horse">${paceHorseLabelHtml(h)}</td>
      <td><strong>${finishTimeText(f.time)}</strong></td>
      <td>${gap}</td>
      <td>${(f.win * 100).toFixed(f.win < 0.1 ? 1 : 0)}%</td>
      <td class="pace-pred-pop">${predictedPopularityText(p)}</td>
    </tr>`;
  }).join("");
  const cond = fin.cond_assumed ? `馬場 ${escapeHtml(fin.cond)}(未発表のため${escapeHtml(fin.cond)}として計算)` : `馬場 ${escapeHtml(fin.cond)}`;
  return `${head}
    <p class="finish-note">${cond}</p>
    <div class="table-wrap">
      <table class="horse-history-table finish-table">
        <thead><tr><th>着順</th><th>馬</th><th>タイム</th><th>着差</th><th title="式で見た1着になる見込み">勝つ見込み</th><th title="${escapeAttr(PREDICTED_POPULARITY_NOTE)}">予想人気</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// レースシミュレーション(2026-12-22 ユーザー要望。仮想着順の下)。材料が無ければ出さない。ゲストも見られる
function raceSimSectionHtml() {
  if (!raceSimInput || !raceSimModule) return "";
  // 開け閉めできる(2026-12-22 ユーザー要望)。開いているかは端末に覚える(最初は開く)
  return `<details class="race-sim-box" ${raceSimOpen() ? "open" : ""}>
    <summary class="pace-heading">レースシミュレーション</summary>
    <p class="finish-note">近走の位置取りと予想ペースで序盤の隊列を作り、残り約600mから仮想着順の着差へ寄せた予測の動きです。コースは1周と直線の長さだけ合わせた楕円です。</p>
    <div class="race-sim"></div>
  </details>`;
}

const RACE_SIM_OPEN_KEY = "raceSimOpen";
function raceSimOpen() {
  try { return localStorage.getItem(RACE_SIM_OPEN_KEY) !== "0"; } catch { return true; }
}

function setupRaceSim() {
  if (raceSimStop) { raceSimStop(); raceSimStop = null; }
  const box = recommendEl?.querySelector(".race-sim-box");
  const root = box?.querySelector(".race-sim");
  if (!root || !raceSimInput || !raceSimModule) return;
  if (!box.dataset.bound) {
    box.dataset.bound = "1";
    box.addEventListener("toggle", () => {
      try { localStorage.setItem(RACE_SIM_OPEN_KEY, box.open ? "1" : "0"); } catch { /* 保存できなくても開閉はできる */ }
      if (box.open) setupRaceSim();
      else { if (raceSimStop) { raceSimStop(); raceSimStop = null; } root.innerHTML = ""; }
    });
  }
  if (!box.open) return; // 閉じている間は作らない(開いたときに作る)
  const sim = raceSimModule.buildRaceSim(raceSimInput);
  if (!sim) { root.innerHTML = `<p class="pace-none">距離・仮想着順が無いため出せません</p>`; return; }
  raceSimStop = raceSimModule.mountRaceSim(root, sim);
}

function renderPace() {
  if (!paceEl || !selectedRace) return;
  raceSimInput = null;
  const entries = paceEntries();
  if (!entries.length) {
    paceEl.innerHTML = `<p class="prediction-no-entries">出走馬が登録されていません。</p>`;
    if (recommendEl) recommendEl.innerHTML = paceEl.innerHTML;
    return;
  }
  paceEl.innerHTML = paceStyleSectionHtml(entries) + paceCorrectedSectionHtml(entries) + paceRatingSectionHtml(entries) + paceJockeySectionHtml();
  if (recommendEl) recommendEl.innerHTML = paceRecommendSectionHtml(entries);
  paceEl.querySelectorAll(".pace-sort-btn[data-sort]").forEach(btn => { // 騎手の表だけ(総合推奨馬の表は data-total-sort)
    btn.addEventListener("click", () => {
      paceJockeySort = btn.dataset.sort;
      renderPace();
    });
  });
  setupPaceTotalSort();
  setupPaceTune();
  recommendEl?.querySelector(".pace-apply-marks-btn")?.addEventListener("click", (e) => applyRecommendMarks(e.currentTarget));
  recommendEl?.querySelector(".pace-advice-buy-btn")?.addEventListener("click", (e) => registerAdviceBets(e.currentTarget));
  // 予算の欄: 数字以外は打てない・↑↓で百の位を1ずつ・Enter で登録(2026-12-23)
  const budgetEl = recommendEl?.querySelector(".pace-advice-budget-input");
  setupHundredsInputKeys(budgetEl, { emptyBase: 0, onStep: (v) => saveAdviceBudget(v), onEnter: () => recommendEl.querySelector(".pace-advice-buy-btn")?.click() });
  budgetEl?.addEventListener("input", () => saveAdviceBudget(budgetEl.value));
  setupRaceSim();
  // 展開・時計タブを表示中なら騎手成績・比率を取得する(取得済み・別タブ表示中なら何もしない)。
  ensureJockeyCourse();
  ensurePaceWeights();
  ensureRaceFactors();
}
