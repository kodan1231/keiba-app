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
// 回収率(%)とレース数。集計し直したら ADVICE の数字と買い目を直す。点数は1レースあたりの平均
const SIGS = ["硬", "", "荒"]; // 無印は ""
const CONFS = ["高", "", "低"]; // 自信度の無印(中)は ""

const B = {
  tan: "単勝 仮想1位",
  fuku: "複勝 仮想1位",
  umaren: "馬連 仮想1位→仮想2〜4位",
  umarenPicks: "馬連 仮想1位→仮想2〜4位と推奨馬",
  umatan: "馬単 仮想1位→仮想2〜4位",
  trio: "3連複 仮想1位軸→仮想2〜4位",
  st: "3連単 仮想1位1着→仮想2〜4位",
  st3: "3連単 仮想1位1着→仮想2〜4位と◎〇△",
  stPicks: "3連単 仮想1位1着→仮想2〜4位と推奨馬",
};
const KIND_OF = Object.fromEntries(Object.entries(B).map(([k, v]) => [v, k])); // 買い目の文 → 種類(B のキー)
const FEW = "過去のレースが少ない";
// [買い目, 過去の回収率(%), 点数] の並び。skip は先に出す案内(見送り・レースが少ない等)
const ADVICE = {
  jra: {
    "硬|高": { n: 441, bets: [[B.umatan, 112, 3], [B.tan, 99, 1]] },
    "硬|": { n: 855, bets: [[B.st, 99, 6], [B.fuku, 89, 1]] },
    "硬|低": { n: 231, bets: [[B.tan, 101, 1], [B.umatan, 93, 3]] },
    "|高": { n: 2185, skip: "人気どおりに収まりやすく妙味が薄い。買うなら少額", bets: [[B.fuku, 88, 1], [B.tan, 82, 1]] },
    "|": { n: 6216, bets: [[B.st3, 100, 11], [B.st, 96, 6]] },
    "|低": { n: 2193, bets: [[B.trio, 139, 3], [B.st, 122, 6]] },
    "荒|高": { n: 85, skip: FEW, bets: [[B.umarenPicks, 116, 6], [B.fuku, 97, 1]] },
    "荒|": { n: 601, bets: [[B.st3, 119, 21], [B.stPicks, 96, 31]] },
    "荒|低": { n: 379, bets: [[B.umarenPicks, 94, 6], [B.tan, 88, 1]] },
  },
  nar: {
    "硬|高": { n: 312, bets: [[B.fuku, 90, 1], [B.tan, 81, 1]] },
    "硬|": { n: 764, skip: "人気どおりに収まりやすく妙味が薄い。見送りか少額", bets: [[B.fuku, 84, 1]] },
    "硬|低": { n: 220, bets: [[B.umaren, 85, 3], [B.fuku, 82, 1]] },
    "|高": { n: 1208, bets: [[B.fuku, 92, 1], [B.tan, 91, 1]] },
    "|": { n: 3521, bets: [[B.fuku, 85, 1], [B.tan, 84, 1]] },
    "|低": { n: 1226, bets: [[B.st, 102, 6], [B.umatan, 101, 3]] },
    "荒|高": { n: 19, skip: FEW, bets: [[B.fuku, 95, 1]] },
    "荒|": { n: 119, skip: FEW, bets: [[B.umatan, 139, 3], [B.st, 130, 6]] },
    "荒|低": { n: 97, skip: FEW, bets: [[B.st, 151, 6], [B.umaren, 141, 3]] },
  },
};

// local: 地方のレースか、rough: roughnessOf の戻り値(null なら出さない)、confidence: raceConfidenceOf の戻り値(null なら出さない)
// → { area: "中央"|"地方", sig: "硬"|"荒"|"", conf: "高"|"低"|"", races, skip: 文字列|null, bets: [{ text, ret, points }] } | null
export function betAdviceOf({ local, rough, confidence }) {
  if (!rough || !confidence) return null;
  const sig = SIGS.includes(rough.level) ? rough.level : "";
  const conf = CONFS.includes(confidence.level) ? confidence.level : "";
  const a = ADVICE[local ? "nar" : "jra"][`${sig}|${conf}`];
  if (!a) return null;
  return {
    area: local ? "地方" : "中央",
    sig,
    conf,
    races: a.n,
    skip: a.skip || null,
    bets: a.bets.map(([text, ret, points]) => ({ text, ret, points, kind: KIND_OF[text] || null })),
  };
}

// 「買い目を登録」(2026-12-23 ユーザー要望): おすすめの買い目の種類(betAdviceOf の bets[].kind)から、かごに入れる組み合わせを作る。
// axis: 仮想1位の馬番、finish24: 仮想2〜4位の馬番、picks: 推奨馬の4頭(◎〇△★の順)の馬番。取消の馬は渡す前に除くこと。
// 相手: 仮想2〜4位(と、種類によって推奨馬4頭・◎〇△)から軸を除いた馬。
// → { bet_type, method, combos: [[馬番…]] } | null(作れないとき)。順番の無い券種(馬連・3連複)は馬番の小さい順
export function adviceBetCombos(kind, { axis, finish24 = [], picks = [] }) {
  const a = Number(axis);
  if (!Number.isInteger(a) || a <= 0) return null;
  const uniq = (list) => [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== a))];
  const base = uniq(finish24);
  const partnersOf = { umarenPicks: uniq([...finish24, ...picks]), stPicks: uniq([...finish24, ...picks]), st3: uniq([...finish24, ...picks.slice(0, 3)]) };
  const p = partnersOf[kind] || base;
  const asc = (c) => [...c].sort((x, y) => x - y);
  const pairs = (list) => list.flatMap((x, i) => list.slice(i + 1).map((y) => [x, y]));
  let out = null;
  if (kind === "tan" || kind === "fuku") out = { bet_type: kind, method: "normal", combos: [[a]] };
  else if (kind === "umaren" || kind === "umarenPicks") out = { bet_type: "umaren", method: "nagashi", combos: p.map((x) => asc([a, x])) };
  else if (kind === "umatan") out = { bet_type: "umatan", method: "nagashi", combos: p.map((x) => [a, x]) };
  else if (kind === "trio") out = { bet_type: "sanrenpuku", method: "nagashi", combos: pairs(p).map(([x, y]) => asc([a, x, y])) };
  else if (kind === "st" || kind === "st3" || kind === "stPicks") {
    out = { bet_type: "sanrentan", method: "nagashi", combos: p.flatMap((x) => p.filter((y) => y !== x).map((y) => [a, x, y])) };
  }
  return out && out.combos.length ? out : null;
}
