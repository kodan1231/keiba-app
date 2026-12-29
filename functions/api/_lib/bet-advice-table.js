// おすすめの買い目の表(2026-12-23 ユーザー要望・仕様確認済み。docs/design/screens.md「おすすめの買い目」)。
// 夜間の計算(scripts/pace-nightly.mjs の 2a。推奨馬比較の採点のついで)が public/bet-advice.js の buildAdviceTable で作り、
// POST /api/cron/pick-stats で app_settings の1行(key = bet_advice。数KB)に保存する。
// 読むのは予想登録画面の race-factors(おすすめの買い目)と管理画面「重賞・予想」タブ(/api/admin/bet-advice)。
import { memoized } from "./memo-cache.js";
import { readSetting, saveComputedSetting } from "./app-settings.js";
import { isAdviceTable } from "../../../public/bet-advice.js";
import { readAdviceActual } from "./bet-advice-actual.js";
import { raceClassOf, gradedRaceOf } from "./race-classification.js";
import { openGradeStepOf, JRA_TRACKS } from "../../../public/race-class.js";

// 中央の重賞(G1〜G3)か(2026-12-25。おすすめの買い目の重賞の表・重賞の Rt の読み込みで共用)。gradedMap: loadGradedRaceMap の戻り値。
// 条件に G の語が無い昔の重賞も重賞一覧で当てる(openGradeStepOf: 0 = OP・1 = L・2 = G3・3 = G2・4 = G1)
export function isJraGradedRace(race, gradedMap) {
  if (!race || !JRA_TRACKS.includes(String(race.track || "").trim()) || raceClassOf(race) !== "open") return false;
  return openGradeStepOf({ ...race, graded: gradedMap ? gradedRaceOf(gradedMap, race) : null }) >= 2;
}

export const BET_ADVICE_KEY = "bet_advice";

export async function saveBetAdviceTable(db, table) {
  return saveComputedSetting(db, BET_ADVICE_KEY, table);
}

// 2026-12-29〜 実際の購入の回収率(_lib/bet-advice-actual.js。「推」「非推奨」を決める)も一緒に読んで actual に付ける(主キーで1行増える)
async function readTable(db) {
  const [t, actual] = await Promise.all([readSetting(db, BET_ADVICE_KEY), readAdviceActual(db).catch(() => null)]);
  return isAdviceTable(t) ? { ...t, actual } : null;
}

// 読み取り(主キーで1行)。fresh でなければ同じ実行環境で2分使い回す。無い・形が違えば null
export async function loadBetAdviceTable(db, { fresh = false } = {}) {
  return fresh ? readTable(db) : memoized(BET_ADVICE_KEY, () => readTable(db));
}
