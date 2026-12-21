// 予想登録画面「展開・時計」タブの推奨馬の先頭に出す、おすすめの買い目(2026-12-22。ユーザー要望・仕様確認済み)。
// 仕様は docs/design/screens.md「おすすめの買い目(硬・荒×自信度)」。DB を使わない。
// レースの目印「硬」「荒」(_lib/race-signals.js の roughnessOf。推奨馬の印と仮想着順の重なり)と自信度「高」「低」(_lib/race-confidence.js)の組で、
// 中央・地方それぞれの買い目を決める。数字は 2026-12-21 の手元の集計(約2万レース。印は今の採点、仮想着順は保存済みの式)の回収率とレース数。
// 集計し直したら ADVICE の数字と買い目を直す。点数は1レースあたりの平均
const SIGS = ["硬", "", "荒"]; // 無印は ""
const CONFS = ["高", "", "低"]; // 自信度の無印(中)は ""

// [買い目, 過去の回収率(%), 点数] の並び。skip は見送りの案内(買い目より先に出す)
const ADVICE = {
  jra: {
    "硬|高": { n: 432, skip: "人気どおりに収まりやすく妙味が薄い。見送りか少額", bets: [["3連単 ◎1着→〇▲☆", 71, 6], ["単勝 ◎", 73, 1]] },
    "硬|": { n: 796, bets: [["3連単 ◎1着→〇▲☆", 117, 6], ["馬連 ◎→〇▲☆", 92, 3]] },
    "硬|低": { n: 254, skip: "見送り(どの買い方も回収率60%台以下)", bets: [] },
    "|高": { n: 2137, bets: [["単勝 ◎", 90, 1], ["3連単 ◎1着→〇▲☆", 89, 6]] },
    "|": { n: 6178, bets: [["馬連 ◎→〇▲☆", 102, 3], ["単勝 ◎", 92, 1]] },
    "|低": { n: 2155, skip: "見送りか少額", bets: [["単勝 ◎", 79, 1]] },
    "荒|高": { n: 105, skip: "過去のレースが少ない", bets: [["単勝 ◎", 87, 1]] },
    "荒|": { n: 714, bets: [["単勝 ◎", 123, 1], ["3連単 ◎1着→〇▲☆と仮想1〜3位", 179, 22], ["馬連 ◎→〇▲☆と仮想1〜3位", 113, 5]] },
    "荒|低": { n: 412, skip: "見送り(荒れるが◎も来にくい)", bets: [] },
  },
  nar: {
    "硬|高": { n: 307, bets: [["3連単 ◎1着→〇▲☆", 92, 6], ["単勝 ◎", 86, 1]] },
    "硬|": { n: 707, bets: [["単勝 ◎", 87, 1]] },
    "硬|低": { n: 205, bets: [["馬連 ◎→〇▲☆", 92, 3]] },
    "|高": { n: 1236, bets: [["単勝 ◎", 82, 1]] },
    "|": { n: 3566, bets: [["単勝 ◎", 90, 1], ["馬連 ◎→〇▲☆", 85, 3]] },
    "|低": { n: 1195, skip: "見送りか少額", bets: [["単勝 ◎", 82, 1]] },
    "荒|高": { n: 24, skip: "過去のレースが少ない。広く流す3連単は不向き", bets: [["単勝 ◎", 102, 1]] },
    "荒|": { n: 142, skip: "広く流す3連単は不向き", bets: [["単勝 ◎", 88, 1]] },
    "荒|低": { n: 96, skip: "過去のレースが少ない。広く流す3連単は不向き", bets: [["単勝 ◎", 118, 1]] },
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
    bets: a.bets.map(([text, ret, points]) => ({ text, ret, points })),
  };
}
