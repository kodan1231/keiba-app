// 予想登録画面の推奨馬に出す、おすすめの買い目と、レースの目印「硬」「荒」の判定(2026-12-22。ユーザー要望・仕様確認済み。ES モジュール・依存なし)。
// 仕様は docs/design/screens.md「レース一覧の目印(硬・荒)」「おすすめの買い目(硬・荒×自信度)」。
// サーバー(_lib/race-signals.js・data-search/race-factors.js・夜間の計算)と予想登録画面(その日の傾向で調整した印・仮想着順で出し直す)が共用する。

// レース一覧の目印「硬」「荒」: 推奨馬の印 ◎〇△★ の4頭のうち、仮想着順の1〜4位にも入る頭数(重なり)で、
// 4頭なら「硬」、0〜1頭なら「荒」、2〜3頭は無印。出走5頭未満は出さない(_lib/race-signals.js の SIGNAL_MIN_RUNNERS と同じ)。
// pickIdx: 印の付いた馬の出走馬の並びでの位置、finishHorses: 仮想着順の horses(出走馬の並び)→ { level, overlap } | null
export const ROUGH_HARD_OVERLAP = 4;
export const ROUGH_ROUGH_OVERLAP_MAX = 1;
const ROUGH_MIN_RUNNERS = 5;
export function roughnessOf(pickIdx, finishHorses) {
  if (!Array.isArray(pickIdx) || !pickIdx.length || !Array.isArray(finishHorses) || finishHorses.length < ROUGH_MIN_RUNNERS) return null;
  const overlap = pickIdx.filter((i) => Number(finishHorses[i]?.rank) >= 1 && Number(finishHorses[i].rank) <= 4).length;
  const level = overlap >= ROUGH_HARD_OVERLAP ? "硬" : overlap <= ROUGH_ROUGH_OVERLAP_MAX ? "荒" : "";
  return { level, overlap };
}
// レースの目印「硬」「荒」(上の roughnessOf。推奨馬の印と仮想着順の重なり)と自信度「高」「低」(_lib/race-confidence.js)の組で、
// 中央・地方それぞれの買い目を決める。2026-12-22〜 買い目は仮想着順の1位(仮想1位)を軸にする(ユーザー要望・仕様確認済み。以前は◎軸)。
// 数字は 2026-12-22 の手元の集計(約2万レース。推奨馬の印は ◎総合・〇爆走・△安定・★展開 の今の選び方、仮想着順は保存済みの式)の
// 回収率(%)とレース数。点数は1レースあたりの平均。
// 2026-12-23〜 夜間の計算が buildAdviceTable で表を作り直して保存し(app_settings の bet_advice)、betAdviceOf はその表(table)を使う。
// 下の ADVICE は表がまだ無い・形が違うときの予備(ユーザー要望・仕様確認済み)
const SIGS = ["硬", "", "荒"]; // 無印は ""
const CONFS = ["高", "", "低"]; // 自信度の無印(中)は ""

const B = {
  tanPick: "単勝 ◎", // 2026-12-31。推奨馬の◎(総合)
  stPick: "3連単 ◎1着→仮想上位4頭", // 2026-12-31。相手は◎を除いた仮想着順の上位4頭(12点)
  umatanPick: "馬単 ◎→〇▲☆", // 2026-12-31。2027-01-01〜 相手は画面の印の〇▲☆(該当なしは除く。以前は指数の上位3頭)
  tan: "単勝 仮想1位",
  fuku: "複勝 仮想1位",
  umaren: "馬連 仮想1位→仮想2〜4位",
  wide: "ワイド 仮想1位→仮想2〜4位", // 2026-12-29 ユーザー要望「券種はすべてからの選択でいい」(枠連は馬番から枠の組を作れないので入れない)
  // 下の3つは中央の重賞の表だけ。「総合・爆走・安定・展開」は裏で使う4頭(recommend-marks.js の pickRecommended。2026-12-31〜 画面の推奨馬は別の選び方の4つの役割)
  wideBox: "ワイド 仮想1〜4位BOX", // 2027-01-01。中央の「推」のレースを選ぶ物差し(functions/api/_lib/push-pick.js)。買い目としては使わない(同じ日に馬連へ変更)
  umarenPicks: "馬連 仮想1位→仮想2〜4位と総合・爆走・安定・展開の馬",
  umatan: "馬単 仮想1位→仮想2〜4位",
  trio: "3連複 仮想1位軸→仮想2〜4位",
  st: "3連単 仮想1位1着→仮想2〜4位",
  st3: "3連単 仮想1位1着→仮想2〜4位と総合・爆走・安定の馬",
  stPicks: "3連単 仮想1位1着→仮想2〜4位と総合・爆走・安定・展開の馬",
};
const FEW = "過去のレースが少ない";
// 中央・地方のおすすめの買い目(2026-12-31 ユーザー要望「複勝は完全になし」「推奨馬の印馬は無関係？」「回収率が高いのであれば4回に1回でも問題ない」・仕様確認済み):
// 目印・自信度の組によらず ◎(総合)を軸にする。組ごとに違う買い目を選ぶと過去の偶然を追ってしまい、仮想1位を軸にするより◎の単勝の方が
// 回収率が高かった(学習に使っていない14,541レースで 中央 86.0%・地方 84.9%。docs/design/screens.md)。
// 中央の重賞の表だけは今までどおり、仮想1位を軸にした買い目(GRADED_KINDS)から choosePortfolio で選ぶ
// 同じ日にさらに変更(ユーザー要望「中央と地方は明確に成績が異なる」「地方は馬単で良さげ」「◎が1着だった時の回収率を上げるのが目的なので三連単で◎→仮想順位4着までを入れる」):
// 単勝 ◎ 7割に、◎が勝ったときの上積みを3割足す。中央は3連単(12点なので1点100円に要る1,200円 = 4,000円の3割)、地方は馬単(3点)。
// 学習に使っていないレースで、3連単 ◎1着→仮想上位4頭 89.9%(払戻の大きい10レースを除くと 54.8%)、馬単 ◎→指数上位3頭 92.5%(同 75.1%)、単勝 ◎ 中央 86.0%・地方 84.9%
// 2027-01-01〜 買い目に使うのは仮想着順の順位か画面の印だけ(ユーザー指定)。地方の馬単の相手を指数の上位3頭から〇▲☆にした(同じ試算で 82.9%)
export const ADVICE_MAIN_KIND = "tanPick";
export const ADVICE_MAIN = {
  jra: { kinds: [ADVICE_MAIN_KIND, "stPick"], share: [0.7, 0.3], points: [1, 12] },
  nar: { kinds: [ADVICE_MAIN_KIND, "umatanPick"], share: [0.7, 0.3], points: [1, 3] },
};

// local: 地方のレースか、graded: 中央の重賞(G1〜G3)か(2026-12-25)、rough: roughnessOf の戻り値(null なら出さない)、
// confidence: raceConfidenceOf の戻り値(null なら出さない)
// → { area: "中央"|"中央の重賞"|"地方", sig: "硬"|"荒"|"", conf: "高"|"低"|"", races, skip: 文字列|null, bets: [{ text, ret, points }],
//      graded_note: 文字列|null(重賞だが重賞の表の組が少なく中央の表を使ったとき) } | null
// table: 夜間の計算が作った表(buildAdviceTable の戻り値。省略・形が違えば ADVICE_MAIN の買い目だけを返し、過去の成績〈races・ret・plan〉は null)
// 2026-12-25〜(ユーザー要望・仕様確認済み): 中央の重賞は表の graded(重賞だけで数えた同じ9つの組)を使う。その組が ADVICE_MIN_RACES 件未満
// (または表に graded が無い)なら中央の表
// pushed・pushP(2027-01-01): 中央だけ。その日その競馬場の「推」に選ばれたレースか(functions/api/_lib/push-pick.js の choosePushes)と、当たる見込み。
//   推なら買い目は ADVICE_PUSH_KIND 1つ(重賞も)。過去の成績(plan)は同じ選び方で選んだレースのもの(table.push.check。別の買い目で数えた値なら出さない)
export function betAdviceOf({ local, graded = false, rough, confidence, table = null, pushed = false, pushP = null }) {
  if (!rough || !confidence) return null;
  const sig = SIGS.includes(rough.level) ? rough.level : "";
  const conf = CONFS.includes(confidence.level) ? confidence.level : "";
  const area = local ? "nar" : "jra";
  const key = `${sig}|${conf}`;
  const base = { area: local ? "地方" : "中央", sig, conf, graded_note: null };
  if (isAdviceTable(table)) {
    const g = !local && graded && table.graded && typeof table.graded === "object" ? table.graded[key] : null;
    const useGraded = Boolean(g && Array.isArray(g.bets) && g.bets.length && Number(g.n) >= ADVICE_MIN_RACES);
    if (!local && graded && !useGraded) base.graded_note = `重賞だけの似た過去のレースが少ない(${Number(g?.n) || 0}件)ため、中央の表`;
    if (useGraded) base.area = "中央の重賞";
    const c = useGraded ? g : table[area][key];
    if (!c || !Array.isArray(c.bets)) return null;
    // wide: 相手の数(2026-12-25〜 重賞の表は5 = 仮想2〜6位。表に書いてある値。無ければ3)
    const wide = useGraded ? adviceWideOf(c) : ADVICE_WIDE;
    const bets = c.bets.filter(([kind]) => B[kind]).map(([kind, ret, pts]) => ({ text: adviceBetText(kind, wide), ret, points: Math.max(1, Math.round(Number(pts) || 1)), kind }));
    // 実際の購入の回収率(2026-12-29〜。中央の重賞も中央の組)。status: "push"(推)|"ng"(非推奨)|null(無印)
    const actual = adviceActualOf(table.actual, area, sig, conf);
    if (!local && pushed && actual?.status !== "ng") {
      const ck = table.push?.check;
      const ok = Number(ck?.races) > 0 && ck.kind === ADVICE_PUSH_KIND;
      return {
        ...base, graded_note: null, wide: ADVICE_WIDE, races: null, skip: null, actual, push: true, push_top: true, push_p: Number(pushP) > 0 ? Number(pushP) : null, pass: false,
        bets: [{ text: adviceBetText(ADVICE_PUSH_KIND), ret: null, points: 3, kind: ADVICE_PUSH_KIND }], shares: [1],
        plan: ok ? { ret: ck.ret, hit: ck.hit, a: ck.a, b: ck.b, x3: ck.x3 ?? null, n: Number(ck.races) } : null,
        computed_at: table.computed_at || null,
      };
    }
    return {
      ...base,
      wide,
      races: Number(c.n) || 0,
      skip: c.skip || null,
      actual,
      push: actual?.status === "push",
      pass: actual?.status === "ng", // 非推奨(2026-12-29〜 実際の購入の回収率が80%未満の組)
      bets,
      // 予算の配分(2026-12-29〜 表が組ごとに選ぶ。無ければ 6:4)と、その配分で買ったときの過去の回収率・的中率(plan)
      shares: adviceSharesOf(c, bets.length),
      plan: c.plan && Number.isFinite(c.plan.ret) ? { ret: c.plan.ret, hit: c.plan.hit, a: c.plan.a, b: c.plan.b, x3: Number.isFinite(c.plan.x3) ? c.plan.x3 : null } : null,
      computed_at: table.computed_at || null,
    };
  }
  return {
    ...base,
    wide: ADVICE_WIDE,
    races: null,
    skip: null,
    actual: null,
    push: false,
    pass: false,
    bets: ADVICE_MAIN[area].kinds.map((kind, i) => ({ text: B[kind], ret: null, points: ADVICE_MAIN[area].points[i], kind })),
    shares: [...ADVICE_MAIN[area].share],
    plan: null,
  };
}

// 予算の配分。cell.share(表が選んだ配分。合計1)が買い目の数と合えばそれ、無ければ上6割・下4割(1つなら全部)
export function adviceSharesOf(cell, n) {
  const s = Array.isArray(cell?.share) ? cell.share.map(Number) : null;
  if (s && s.length === n && s.every((v) => v > 0 && v <= 1) && Math.abs(s.reduce((t, v) => t + v, 0) - 1) < 0.01) return s;
  return n === 1 ? [1] : BUDGET_SHARES.slice(0, n);
}

// ---- 夜間の計算で買い目の表を作り直す(2026-12-23 ユーザー要望・仕様確認済み。docs/design/screens.md「おすすめの買い目」) ----
// 中央・地方 × 硬・無印・荒 × 自信度 高・中・低 の18の組ごとに、9種類の買い目(B。軸は仮想1位)の過去の回収率を数え、
// 回収率の高い順に2つを選ぶ。似た過去のレースが ADVICE_MIN_RACES 件未満なら「過去のレースが少ない」、
// 1位の回収率が ADVICE_SKIP_RET% 未満なら「妙味が薄い。見送りか少額」と案内する(買い目は出す)。
// 2026-12-29〜 選び方は choosePortfolio(1つか2つの買い目と予算の配分を、前半・後半の小さい方の回収率+的中率で選ぶ)。見送りの判断は選んだ配分の回収率
// 2026-12-31〜 中央・地方は買い目を選ばず ADVICE_MAIN_KIND(単勝 ◎)に固定し、組ごとの過去の成績だけを数える(版 2)。選ぶのは中央の重賞の表だけ
// 版 3(同じ日): 固定する買い目を ADVICE_MAIN(中央 単勝+3連単・地方 単勝+馬単)に
export const BET_ADVICE_VERSION = 4; // 4(2027-01-01): 地方の馬単の相手を〇▲☆に、重賞の候補から裏の4頭を使う買い目を外した
export const ADVICE_MIN_RACES = 150;
export const ADVICE_SKIP_RET = 85;
export const ADVICE_KINDS = Object.keys(B);
// 中央の「推」のレースの買い目(2027-01-01 ユーザー指定「馬連で1着から2〜4着へ流す」。3点。最初の版は wideBox だった)
export const ADVICE_PUSH_KIND = "umaren";
// 画面に出さない裏の4頭を使う買い目。おすすめには使わない(2027-01-01 ユーザー指定「予想着順の順位か、印しか買い目に使わない」。scripts/analysis の比べ用に作り方だけ残す)
const HIDDEN_KINDS = ["umarenPicks", "st3", "stPicks"];
const GRADED_KINDS = ADVICE_KINDS.filter((k) => k !== "wideBox" && !HIDDEN_KINDS.includes(k) && !Object.values(ADVICE_MAIN).some((m) => m.kinds.includes(k))); // 重賞の表の候補(2026-12-31 も今までどおり。◎を軸にした買い目は重賞だけでは確かめていない)
export const ADVICE_SIGS = SIGS;
export const ADVICE_CONFS = CONFS;
// 相手の数(2026-12-25 ユーザー要望・試算で確認済み): ふつうは仮想2〜4位の3頭、中央の重賞の表は仮想2〜6位の5頭(ADVICE_GRADED_WIDE)。
// 重賞はフルゲートが多く人気薄が2・3着に来やすいため。重賞の表は選び方も「大きい払戻の上位2件を除いた回収率」(ADVICE_TRIM)。
// 5分割の交差検証で、重賞の当たったレース 22.7%→41.0%・回収率(予算6:4)73%→90%。重賞以外は今の選び方の方がよいので変えない
export const ADVICE_WIDE = 3;
export const ADVICE_GRADED_WIDE = 5;
export const ADVICE_TRIM = 2;
export function adviceWideOf(cell) {
  const w = Number(cell?.wide);
  return Number.isInteger(w) && w >= ADVICE_WIDE && w <= 6 ? w : ADVICE_WIDE;
}
// 買い目の文。相手が5頭なら「仮想2〜4位」を「仮想2〜6位」に
export function adviceBetText(kind, wide = ADVICE_WIDE) {
  const t = B[kind] || "";
  return wide > ADVICE_WIDE ? t.replace("仮想2〜4位", `仮想2〜${wide + 1}位`) : t;
}
// 「推」と「非推奨」(2026-12-29 ユーザー要望「ここまで推が出るようにする」「80%未満の場合は非推奨となるように表示する」・仕様確認済み「実際の購入の回収率」):
// 管理画面で選んだ利用者(おすすめの買い目どおりに買っている利用者)の実際の購入を組ごとに数えた回収率(functions/api/_lib/bet-advice-actual.js。
// 表の actual に付けて読む)が ADVICE_PUSH_RET% 以上なら「推」、ADVICE_NG_RET% 未満なら「非推奨」、その間と購入の無い組は無印。
// 以前(同じ日の午前)は表の試算で前半・後半のどちらかが100%未満の組を「見送り推奨」にしていたが、「推」が全体の約2%しか出ないためやめた
// 2027-01-01〜 「推」をこの回収率で決めるのは地方だけ。中央の推は1日1競馬場で最大2レース(betAdviceOf の pushed)。「非推奨」は中央・地方とも同じ
export const ADVICE_PUSH_RET = 90;
export const ADVICE_NG_RET = 80;
// 組のレースがこれより少なければ回収率にかかわらず無印(2026-12-31 ユーザー承認。17〜25レースの組が大きな的中1本で「推」になっていた)
export const ADVICE_ACTUAL_MIN_RACES = 30;
// actual: { cells: { "jra|荒|": { n, a, p, hit } } } | null、area: "jra"|"nar" → { n, ret, hit, few, status: "push"|"ng"|null } | null(few: レースが少なく判定しない)
export function adviceActualOf(actual, area, sig, conf) {
  const c = actual?.cells?.[`${area}|${sig}|${conf}`];
  if (!c || !(Number(c.a) > 0) || !(Number(c.n) > 0)) return null;
  const ret = Math.round((Number(c.p) / Number(c.a)) * 1000) / 10;
  const few = Number(c.n) < ADVICE_ACTUAL_MIN_RACES;
  return { n: Number(c.n), ret, few, hit: Math.round((Number(c.hit) / Number(c.n)) * 1000) / 10, status: few ? null : ret >= ADVICE_PUSH_RET && area === "nar" ? "push" : ret < ADVICE_NG_RET ? "ng" : null };
}
const ORDERED_BETS = new Set(["umatan", "sanrentan"]);

export function isAdviceTable(t) {
  return Boolean(t && t.v === BET_ADVICE_VERSION && t.jra && typeof t.jra === "object" && t.nar && typeof t.nar === "object");
}

// 1レースの軸・相手。pickIdx: 推奨馬の4頭の出走馬の並びでの位置(◎〇△★の順)、finishHorses: 仮想着順の horses(出走馬の並び)、
// numbers: 出走馬の並びの馬番 → { axis, finish24, finish26, picks, roles } | null(仮想1位が無い)。finish26: 仮想2〜6位(重賞の表の相手。2026-12-25)
// opt.roles(2027-01-01): 画面の印 ◎〇▲☆ の出走馬の並びでの位置(recommend-marks.js の pickRoles の戻り値。該当なしは null)→ roles はその馬番(地方の馬単の相手。省略時は空)
export function adviceRaceOf(pickIdx, finishHorses, numbers, { roles = null } = {}) {
  if (!Array.isArray(finishHorses) || !Array.isArray(numbers)) return null;
  const at = (rank) => { const i = finishHorses.findIndex((h) => Number(h?.rank) === rank); return i >= 0 ? Number(numbers[i]) : null; };
  const axis = at(1);
  if (!(axis > 0)) return null;
  const finish26 = [2, 3, 4, 5, 6].map(at).filter((n) => n > 0);
  return { axis, finish24: [2, 3, 4].map(at).filter((n) => n > 0), finish26, picks: (pickIdx || []).map((i) => Number(numbers[i])), roles: (roles || []).map((i) => (i == null ? null : Number(numbers[i]))) }; // 番号の無い馬も詰めない(先頭がいつも◎。相手にするときは adviceBetCombos が除く)
}

// 1レースの買い目(B の全種類)の払戻。payouts: races.payouts(JSON を解いたもの)→ { kind: { pts, ret } }(ret は100円あたりの払戻の合計。
// その券種の払戻が無いレースは入れない)
// wide: 相手の数(3 = 仮想2〜4位、5 = 仮想2〜6位。race.finish26 が要る)
export function adviceReturnsOf(race, payouts, wide = ADVICE_WIDE) {
  const out = {};
  if (!race || !payouts) return out;
  const keyOf = (bet, c) => (ORDERED_BETS.has(bet) ? c.map(Number) : c.map(Number).sort((x, y) => x - y)).join("-");
  for (const kind of ADVICE_KINDS) {
    const r = adviceBetCombos(kind, race, wide);
    if (!r) continue;
    const list = Array.isArray(payouts[r.bet_type]) ? payouts[r.bet_type] : [];
    if (!list.length) continue;
    const rate = new Map();
    for (const p of list) { const k = keyOf(r.bet_type, Array.isArray(p?.combo) ? p.combo : []); rate.set(k, (rate.get(k) || 0) + (Number(p?.rate) || 0)); }
    let ret = 0;
    for (const c of r.combos) ret += rate.get(keyOf(r.bet_type, c)) || 0;
    out[kind] = { pts: r.combos.length, ret };
  }
  return out;
}

// rows: [{ local, graded: 中央の重賞(G1〜G3)か, sig: "硬"|"荒"|"", conf: "高"|"低"|"", date: 開催日(2026-12-29〜。前半・後半に分ける), returns: adviceReturnsOf の戻り値,
//          returns_wide: 重賞の行だけ。相手 ADVICE_GRADED_WIDE 頭で数えた adviceReturnsOf(2026-12-25。無ければ returns) }]
// → { v, races, jra: { "硬|高": { n, skip, bets: [[kind, 回収率%, 平均点数]](1つか2つ), share: [予算の割合](2026-12-29), plan: { ret, hit, a, b, x3 }(その配分での
//      回収率・的中率・前半・後半の回収率・予算の3倍以上戻ったレースの割合〈x3。2026-12-31〉), all: { kind: [回収率%, 的中率%, 平均点数] } } }, nar: {…}, check: { races, old, new }(選び方の確かめ),
//      graded: {…}(2026-12-25〜。中央の重賞だけで数えた同じ形。重賞は jra にも入る〈jra では相手3頭〉。
//              組に wide〈相手の数〉・trim〈除いた大きい払戻の件数〉、all の4つ目に上位 trim 件を除いた回収率%。選ぶのはその値の高い順), graded_races }
export function buildAdviceTable(rows) {
  const acc = { jra: {}, nar: {}, graded: {} };
  let races = 0, gradedRaces = 0;
  const add = (area, row, returns) => {
    const c = (acc[area][`${row.sig}|${row.conf}`] ||= { n: 0, b: {}, list: [] });
    c.n++;
    const m = {}; // 種類 → 予算1円あたりの払戻(2026-12-29。組み合わせと配分を選ぶため)
    for (const [kind, v] of Object.entries(returns || {})) {
      if (!B[kind] || HIDDEN_KINDS.includes(kind) || !(v?.pts > 0)) continue;
      const b = (c.b[kind] ||= { r: 0, pts: 0, ret: 0, hit: 0, top: [] });
      b.r++;
      b.pts += v.pts;
      const ret = Number(v.ret) || 0;
      b.ret += ret;
      m[kind] = ret / (v.pts * 100);
      if (ret > 0) {
        b.hit++;
        // 大きい払戻の上位 ADVICE_TRIM 件だけ持つ
        b.top.push(ret);
        b.top.sort((x, y) => y - x);
        if (b.top.length > ADVICE_TRIM) b.top.length = ADVICE_TRIM;
      }
    }
    c.list.push({ date: String(row.date || ""), m });
  };
  for (const row of rows || []) {
    if (!row || !SIGS.includes(row.sig) || !CONFS.includes(row.conf)) continue;
    add(row.local ? "nar" : "jra", row, row.returns);
    races++;
    if (!row.local && row.graded) { add("graded", row, row.returns_wide || row.returns); gradedRaces++; }
  }
  const out = { v: BET_ADVICE_VERSION, races, graded_races: gradedRaces, jra: {}, nar: {}, graded: {} };
  const check = { races: 0, old: { a: 0, p: 0, hit: 0 }, new: { a: 0, p: 0, hit: 0 } };
  const axis = { n: 0, v: 0, pick: 0 }; // 軸だけの比べ(2026-12-31): 同じレースの単勝 仮想1位 と 単勝 ◎
  for (const area of ["jra", "nar", "graded"]) {
    const isGraded = area === "graded";
    for (const [key, c] of Object.entries(acc[area])) {
      const all = {};
      for (const kind of ADVICE_KINDS) {
        const b = c.b[kind];
        if (!b || !b.pts) continue;
        all[kind] = [Math.round(b.ret / b.pts), Math.round((b.hit / b.r) * 1000) / 10, Math.round((b.pts / b.r) * 10) / 10];
        if (isGraded) all[kind].push(Math.round((b.ret - b.top.reduce((s, v) => s + v, 0)) / b.pts));
      }
      const list = [...c.list].sort((x, y) => x.date.localeCompare(y.date));
      const trim = isGraded ? 1 : 0; // 重賞は前半・後半それぞれで大きい払戻の1件を除く(合わせて ADVICE_TRIM 件)
      const pick = isGraded ? choosePortfolio(list, trim) : evalPortfolio(list, ADVICE_MAIN[area].kinds, ADVICE_MAIN[area].share, 0);
      let bets = [], share = null, plan = null;
      if (pick) {
        bets = pick.kinds.map((k) => [k, all[k]?.[0] ?? 0, all[k]?.[2] ?? 1]);
        share = pick.share;
        plan = { ret: pick.all, hit: pick.hit, a: pick.a, b: pick.b, x3: pick.x3 };
      } else if (!isGraded) {
        // レースが少なくて前半・後半に分けられない組も、買い目は出す
        bets = ADVICE_MAIN[area].kinds.map((k, i) => [k, all[k]?.[0] ?? null, all[k]?.[2] ?? ADVICE_MAIN[area].points[i]]);
        share = [...ADVICE_MAIN[area].share];
      }
      // 「推」「非推奨」は実際の購入の回収率で決める(adviceActualOf。2026-12-29〜)。表の案内はレースが少ないときだけ
      const skip = c.n < ADVICE_MIN_RACES ? FEW : null;
      const cell = { n: c.n, skip, bets, share, plan, all };
      out[area][key] = isGraded ? { ...cell, wide: ADVICE_GRADED_WIDE, trim: ADVICE_TRIM } : cell;
      // 選び方の確かめ(中央・地方だけ): 後半で買ったときの、前の選び方(仮想1位を軸に前半で選ぶ。〜2026-12-30)と今の買い目(ADVICE_MAIN)の比べ
      if (!isGraded && list.length >= 20) {
        const half = Math.floor(list.length / 2);
        const A = list.slice(0, half), Bh = list.slice(half);
        const oldPick = choosePortfolio(A, 0);
        const newPick = ADVICE_MAIN[area];
        check.races += Bh.length;
        for (const { m } of Bh) if (m.tan != null && m.tanPick != null) { axis.n++; axis.v += m.tan; axis.pick += m.tanPick; }
        for (const [o, pk] of [[check.old, oldPick], [check.new, newPick]]) {
          if (!pk) continue;
          for (const r of Bh) { const v = portfolioReturn(r.m, pk.kinds, pk.share); if (v == null) continue; o.a++; o.p += v; if (v > 0) o.hit++; }
        }
      }
    }
  }
  const pct = (o) => ({ races: o.a, ret: o.a ? Math.round((o.p / o.a) * 1000) / 10 : null, hit: o.a ? Math.round((o.hit / o.a) * 1000) / 10 : null });
  out.check = { races: check.races, old: pct(check.old), new: pct(check.new),
    axis: { races: axis.n, v: axis.n ? Math.round((axis.v / axis.n) * 1000) / 10 : null, pick: axis.n ? Math.round((axis.pick / axis.n) * 1000) / 10 : null } };
  return out;
}

// ---- 買い目の組み合わせと予算の配分を選ぶ(2026-12-29 ユーザー要望「券種はすべてからの選択でいい。回収率、的中率が上がる買い目をおすすめに」
// 「比率も含めておすすめを変更」・aitestuser の総括〈期間を分けずに選んだ三連単が後半で崩れた〉から) ----
// 候補: 1つの買い目(全額)と、2つの買い目の組み合わせ × 配分(ADVICE_SHARE_STEPS。上の買い目の割合)。
// レースを日付で前半・後半に分け、各レースの「予算1円あたりの払戻」(配分で混ぜる)の平均を回収率とし、
// 点 = min(前半の回収率, 後半の回収率) + ADVICE_HIT_WEIGHT × 的中率(どれかの買い目が当たったレースの割合 %) の高いものを選ぶ。
// 片方の期間だけの大当たりで選ばれないように小さい方の期間を使い、的中率も少し足す(回収率と的中率の両方を上げる)。
// trim: 前半・後半それぞれで除く大きい払戻の件数(重賞の表)。レースが ADVICE_PICK_MIN 件未満の組み合わせは選ばない
export const ADVICE_SHARE_STEPS = [0.8, 0.6, 0.5];
export const ADVICE_HIT_WEIGHT = 0.1;
const ADVICE_PICK_MIN = 20;
function portfolioReturn(m, kinds, share) {
  let v = 0;
  for (let i = 0; i < kinds.length; i++) { const x = m[kinds[i]]; if (x == null) return null; v += share[i] * x; }
  return v;
}
function evalPortfolio(list, kinds, share, trim) {
  const half = Math.floor(list.length / 2);
  const part = (l) => {
    const vals = [];
    let hit = 0, x3 = 0, n = 0;
    for (const r of l) { const v = portfolioReturn(r.m, kinds, share); if (v == null) continue; n++; vals.push(v); if (v > 0) hit++; if (v >= 3 - 1e-9) x3++; }
    if (trim && vals.length > trim) { vals.sort((x, y) => y - x); vals.splice(0, trim); }
    return { n: vals.length, ret: vals.length ? (vals.reduce((t, v) => t + v, 0) / vals.length) * 100 : null, hit, x3, races: n };
  };
  const A = part(list.slice(0, half)), Bh = part(list.slice(half)), all = part(list);
  if (A.n < ADVICE_PICK_MIN / 2 || Bh.n < ADVICE_PICK_MIN / 2) return null;
  const hitPct = all.n ? (all.hit / all.n) * 100 : 0;
  const r1 = (v) => Math.round(v * 10) / 10;
  return { kinds, share, a: r1(A.ret), b: r1(Bh.ret), all: r1(all.ret), hit: r1(hitPct), x3: r1(all.races ? (all.x3 / all.races) * 100 : 0), score: Math.min(A.ret, Bh.ret) + ADVICE_HIT_WEIGHT * hitPct };
}
function choosePortfolio(list, trim = 0) {
  if (list.length < ADVICE_PICK_MIN) return null;
  const kinds = GRADED_KINDS.filter((k) => list.some((r) => r.m[k] != null));
  let best = null;
  const consider = (p) => { if (p && (!best || p.score > best.score)) best = p; };
  for (const k of kinds) consider(evalPortfolio(list, [k], [1], trim));
  for (const k1 of kinds) for (const k2 of kinds) {
    if (k1 === k2) continue;
    for (const s of ADVICE_SHARE_STEPS) {
      if (s === 0.5 && k1 > k2) continue; // 半々は順番違いが同じ
      consider(evalPortfolio(list, [k1, k2], [s, Math.round((1 - s) * 10) / 10], trim));
    }
  }
  return best;
}
// 画面へ渡す形(all を除く。race-factors の応答の advice_table)
export function adviceTableForClient(t) {
  if (!isAdviceTable(t)) return null;
  // share・plan(2026-12-29。予算の配分と、その配分での過去の回収率・的中率)
  const strip = (m) => Object.fromEntries(Object.entries(m).map(([k, c]) => { const o = { n: c.n, skip: c.skip || null, bets: c.bets }; if (c.wide) o.wide = c.wide; if (c.share) o.share = c.share; if (c.plan) o.plan = c.plan; return [k, o]; }));
  // actual(2026-12-29): 実際の購入の回収率の組(画面が出し直すときも「推」「非推奨」を同じに決めるため)
  return { v: t.v, computed_at: t.computed_at || null, jra: strip(t.jra), nar: strip(t.nar), graded: t.graded && typeof t.graded === "object" ? strip(t.graded) : null,
    actual: t.actual?.cells ? { cells: t.actual.cells } : null,
    push: t.push?.check ? { check: t.push.check } : null };
}

export const ADVICE_BET_TEXT = B;

// 「買い目を登録」の予算(2026-12-23 ユーザー要望・仕様確認済み): 予算(円)を並んでいる買い目へ割り振り、各買い目の1点あたりの金額(円)を返す。
// - 上の買い目に6割、下の買い目に4割(1つだけなら全部)。同じ買い目の中は全部同じ金額(100円単位)で、割り当ての中に収まる一番大きい額。
// - 2026-12-25〜(ユーザー要望): 予算が全部の買い目の1点100円の合計(adviceMinBudget)以上なら、まず全部を1点100円ずつ押さえる。
//   割り当てで100円に届かない買い目は100円にし、その分は他の買い目(下から)を100円ずつ下げて合わせる。
//   以前は上の買い目を先に上げてしまい、予算を増やすと下の買い目が買えなくなることがあった(上3点・下6点で900円は両方、1,000円は上だけ)。
//   予算が合計に足りなければ、上の買い目から順に1点100円で買えるものだけ買う。
// - 残り: 単勝・複勝(1点の買い目。single)があればそこへ全部入れる。無ければ上の買い目から順に、1点100円ずつ上げられるだけ上げる。
// - 合計は予算を超えない。bets: [{ points, single }] → [1点あたりの円(0 = 買えない)]
export const BUDGET_SHARES = [0.6, 0.4];
// 全部の買い目を1点100円ずつ買う額(円)。bets: [{ points }]。予算の最低額(2026-12-25)
export function adviceMinBudget(bets) {
  return (bets || []).reduce((s, b) => s + Math.max(0, Math.floor(Number(b?.points) || 0)) * 100, 0);
}
// shares(2026-12-29): 買い目ごとの予算の割合(表が選んだ配分。adviceSharesOf)。省略時は上6割・下4割
export function allocateAdviceBudget(budget, bets, sharesIn = null) {
  const total = Math.floor(Number(budget) / 100) * 100;
  const list = (bets || []).map((b) => ({ points: Math.max(0, Math.floor(Number(b?.points) || 0)), single: Boolean(b?.single) }));
  const units = list.map(() => 0);
  if (!(total > 0) || !list.length) return units;
  const shares = Array.isArray(sharesIn) && sharesIn.length === list.length ? sharesIn.map((v) => Number(v) || 0) : list.length === 1 ? [1] : list.map((_, i) => BUDGET_SHARES[i] ?? 0);
  const used = () => list.reduce((s, b, i) => s + b.points * units[i], 0);
  if (total >= adviceMinBudget(list)) {
    list.forEach((b, i) => { if (b.points) units[i] = Math.max(100, Math.floor((total * shares[i]) / (b.points * 100)) * 100); });
    // 100円に上げた分で予算を超えたら、100円より多い買い目を下から100円ずつ下げる
    for (let i = list.length - 1; used() > total && i >= 0; ) {
      if (units[i] > 100) units[i] -= 100;
      else i--;
    }
  } else {
    list.forEach((b, i) => { if (b.points && total - used() >= b.points * 100) units[i] = 100; });
  }
  let left = total - used();
  const single = list.findIndex((b, i) => b.single && b.points === 1 && units[i] > 0);
  const singleAny = single >= 0 ? single : list.findIndex((b) => b.single && b.points === 1);
  if (singleAny >= 0 && left >= 100) { units[singleAny] += Math.floor(left / 100) * 100; left = total - used(); }
  for (let moved = true; moved && left >= 100; ) {
    moved = false;
    for (let i = 0; i < list.length; i++) {
      if (list[i].points && units[i] && left >= list[i].points * 100) { units[i] += 100; left -= list[i].points * 100; moved = true; break; }
    }
  }
  return units;
}

// 「買い目を登録」(2026-12-23 ユーザー要望): おすすめの買い目の種類(betAdviceOf の bets[].kind)から、かごに入れる組み合わせを作る。
// 2026-12-31〜 tanPick(単勝 ◎)・stPick(3連単)・umatanPick(馬単)は仮想1位でなく picks の先頭(◎)を軸(1着)にする。
// 相手は、stPick が仮想着順(axis・finish26)の上位から◎を除いた4頭、umatanPick が roles(画面の印)の〇▲☆(該当なしは除く)。
// axis: 仮想1位の馬番、finish24: 仮想2〜4位の馬番、picks: 推奨馬の4頭(◎〇△★の順)の馬番。取消の馬は渡す前に除くこと。
// 相手: 仮想2〜4位(と、種類によって推奨馬4頭・◎〇△)から軸を除いた馬。
// wide(2026-12-25): 相手の仮想着順の数。3より大きければ finish26(仮想2〜6位)の先頭 wide 頭を使う(重賞の表。betAdviceOf の wide)
// → { bet_type, method, combos: [[馬番…]] } | null(作れないとき)。順番の無い券種(馬連・3連複)は馬番の小さい順
export function adviceBetCombos(kind, { axis, finish24 = [], finish26 = null, picks = [], roles = [] }, wide = ADVICE_WIDE) {
  if (kind === "wideBox") {
    const numbers = [...new Set([axis, ...finish24].map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((x, y) => x - y);
    if (numbers.length < 4) return null;
    return { bet_type: "wide", method: "box", combos: numbers.flatMap((x, i) => numbers.slice(i + 1).map((y) => [x, y])), structure: { numbers } };
  }
  if (kind === "tanPick" || kind === "stPick" || kind === "umatanPick") {
    const top = Number(picks?.[0]);
    if (!Number.isInteger(top) || top <= 0) return null;
    if (kind === "tanPick") return { bet_type: "tan", method: "normal", combos: [[top]] };
    const from = kind === "stPick" ? [axis, ...(finish26 || finish24)] : (roles || []).slice(1);
    const mate = [...new Set(from.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== top))].slice(0, kind === "stPick" ? 4 : 3);
    const combos = kind === "stPick" ? mate.flatMap((x) => mate.filter((y) => y !== x).map((y) => [top, x, y])) : mate.map((x) => [top, x]);
    if (!combos.length) return null;
    return { bet_type: kind === "stPick" ? "sanrentan" : "umatan", method: "nagashi", combos, structure: { axis: [top], partners: [...mate].sort((x, y) => x - y), multi: false, axis_positions: { 1: top } } };
  }
  const a = Number(axis);
  if (!Number.isInteger(a) || a <= 0) return null;
  const uniq = (list) => [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== a))];
  const fin = wide > ADVICE_WIDE && Array.isArray(finish26) ? finish26.slice(0, wide) : finish24;
  const base = uniq(fin);
  const partnersOf = { umarenPicks: uniq([...fin, ...picks]), stPicks: uniq([...fin, ...picks]), st3: uniq([...fin, ...picks.slice(0, 3)]) };
  const p = partnersOf[kind] || base;
  const asc = (c) => [...c].sort((x, y) => x - y);
  const pairs = (list) => list.flatMap((x, i) => list.slice(i + 1).map((y) => [x, y]));
  let out = null;
  if (kind === "tan" || kind === "fuku") out = { bet_type: kind, method: "normal", combos: [[a]] };
  else if (kind === "umaren" || kind === "umarenPicks") out = { bet_type: "umaren", method: "nagashi", combos: p.map((x) => asc([a, x])) };
  else if (kind === "wide") out = { bet_type: "wide", method: "nagashi", combos: p.map((x) => asc([a, x])) };
  else if (kind === "umatan") out = { bet_type: "umatan", method: "nagashi", combos: p.map((x) => [a, x]) };
  else if (kind === "trio") out = { bet_type: "sanrenpuku", method: "nagashi", combos: pairs(p).map(([x, y]) => asc([a, x, y])) };
  else if (kind === "st" || kind === "st3" || kind === "stPicks") {
    out = { bet_type: "sanrentan", method: "nagashi", combos: p.flatMap((x) => p.filter((y) => y !== x).map((y) => [a, x, y])) };
  }
  if (!out || !out.combos.length) return null;
  // 流しは馬券購入画面と同じ入力構造(tickets.structure)を付け、かご・履歴で「軸」「相手」と出す(2026-12-23)。
  // 着順のある券種(馬単・3連単)は軸を1着に置く(axis_positions)
  if (out.method === "nagashi") {
    out.structure = { axis: [a], partners: [...p].sort((x, y) => x - y), multi: false };
    if (out.bet_type === "umatan" || out.bet_type === "sanrentan") out.structure.axis_positions = { 1: a };
  }
  return out;
}
