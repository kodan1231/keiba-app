// おすすめの買い目の表(2026-12-23 ユーザー要望・仕様確認済み。docs/design/screens.md「おすすめの買い目」)。
// 夜間の計算(scripts/pace-nightly.mjs の 2a。推奨馬比較の採点のついで)が public/bet-advice.js の buildAdviceTable で作り、
// POST /api/cron/pick-stats で app_settings の1行(key = bet_advice。数KB)に保存する。
// 読むのは予想登録画面の race-factors(おすすめの買い目)と管理画面「重賞・予想」タブ(/api/admin/bet-advice)。
import { memoized } from "./memo-cache.js";
import { readSetting, saveComputedSetting } from "./app-settings.js";
import { isAdviceTable } from "../../../public/bet-advice.js";

export const BET_ADVICE_KEY = "bet_advice";

export async function saveBetAdviceTable(db, table) {
  return saveComputedSetting(db, BET_ADVICE_KEY, table);
}

async function readTable(db) {
  const t = await readSetting(db, BET_ADVICE_KEY);
  return isAdviceTable(t) ? t : null;
}

// 読み取り(主キーで1行)。fresh でなければ同じ実行環境で2分使い回す。無い・形が違えば null
export async function loadBetAdviceTable(db, { fresh = false } = {}) {
  return fresh ? readTable(db) : memoized(BET_ADVICE_KEY, () => readTable(db));
}
