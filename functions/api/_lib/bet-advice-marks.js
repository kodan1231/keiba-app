// 馬券購入画面のレース一覧の「推」(2026-12-25 ユーザー要望・仕様確認済み。docs/design/screens.md「おすすめの買い目の「推」」)。
// 管理画面「重賞・予想」タブの「おすすめの買い目」の表の1行(中央・中央の重賞・地方 × 硬・無印・荒 × 自信度 高・中・低)ごとにオンオフを持ち、
// オンの組に当たるレースに「推」を出す。予想登録画面のおすすめの買い目は今までどおり全部出す(オンオフはマークだけ)。
// 組は予想登録画面と同じ betAdviceOf で決める(中央の重賞は重賞の表の組が150件未満なら中央の組)。目印「硬」「荒」と自信度は表 race_signals
// (列 signals・conf。conf は 2026-12-25〜 @STEP: race_signals_conf。それより前に計算した行は null で「推」は出ない)
import { memoized, invalidateMemo } from "./memo-cache.js";
import { readSetting, writeSetting } from "./app-settings.js";
import { loadBetAdviceTable, isJraGradedRace } from "./bet-advice-table.js";
import { loadGradedRaceMapCached } from "./race-classification.js";
import { isLocalRace } from "./race-factors.js";
import { choosePushes } from "./push-pick.js";
import { betAdviceOf, adviceActualOf, ADVICE_SIGS, ADVICE_CONFS } from "../../../public/bet-advice.js";

export const ADVICE_MARKS_KEY = "bet_advice_marks";
export const ADVICE_MARK_AREAS = ["jra", "graded", "nar"];

// 組のキー "jra|硬|高"(無印・自信度中は空)。正しい形でなければ null
export function adviceMarkKey(area, sig, conf) {
  if (!ADVICE_MARK_AREAS.includes(area) || !ADVICE_SIGS.includes(sig) || !ADVICE_CONFS.includes(conf)) return null;
  return `${area}|${sig}|${conf}`;
}

// オンの組(Set)。D1: 主キーで1行・2分使い回し
export async function loadAdviceMarks(db, { fresh = false } = {}) {
  const read = async () => {
    const v = await readSetting(db, ADVICE_MARKS_KEY);
    return new Set((Array.isArray(v?.on) ? v.on : []).filter((k) => typeof k === "string" && adviceMarkKey(...k.split("|"))));
  };
  return fresh ? read() : memoized(ADVICE_MARKS_KEY, read);
}

export async function saveAdviceMarks(db, onSet) {
  const on = [...onSet].filter((k) => adviceMarkKey(...String(k).split("|"))).sort();
  await writeSetting(db, ADVICE_MARKS_KEY, { updated_at: new Date().toISOString(), on });
  invalidateMemo(ADVICE_MARKS_KEY);
  return on;
}

// 目印を保存するときの自信度の値(race_signals.conf): "高"|"中"|"低"、出せなければ ""
export function storedConfOf(confidence) {
  if (!confidence) return "";
  return confidence.level === "高" || confidence.level === "低" ? confidence.level : "中";
}

// 一覧の判定に使うもの(表〈実際の購入の回収率つき〉・重賞一覧)。2026-12-29〜 管理画面のオンオフは使わない(on は互換のため残す)
export async function loadAdviceMarkContext(db) {
  const on = new Set();
  const [table, gradedMap] = await Promise.all([loadBetAdviceTable(db).catch(() => null), loadGradedRaceMapCached(db).catch(() => null)]);
  return { on, table, gradedMap };
}

// 1レースの「推」: 2026-12-29〜 実際の購入の回収率が90%以上の組(betAdviceOf の push。予想登録画面と同じ判定)なら買い目の文(「単勝 仮想1位・馬連 …」)、
// それ以外は null。以前は管理画面でオンにした組(ctx.on)に出していた(ユーザー要望「推奨マークで開いたら非推奨でした、はおかしい」)。
// sig: 保存した目印("硬"|"荒"|"")、conf: 保存した自信度("高"|"中"|"低"|""|null。"" と null は出さない)
// 2027-01-01〜 中央は pushed(その日その競馬場の推に選ばれたか。dayPushesOf)のレースだけ
export function adviceMarkOf(ctx, race, sig, conf, pushed = false) {
  if (!ctx || !conf) return null;
  const a = betAdviceOf({ local: isLocalRace(race), graded: isJraGradedRace(race, ctx.gradedMap), rough: { level: sig || "" }, confidence: { level: conf === "中" ? "" : conf }, table: ctx.table, pushed });
  if (!a || !a.bets.length || !a.push) return null;
  return a.bets.map((b) => b.text).join("・");
}

// 中央の「推」(2027-01-01。push-pick.js)の対象か: 中央の平地
export const isPushTarget = (race) => !isLocalRace(race) && String(race?.course_type || "").trim() !== "障害";

// その日の中央の推のレース(id の Set)。races: その日のレース、savedOf: id → race_signals の行 | undefined、isPending: (race, 行) → 計算待ちか
export function dayPushesOf(ctx, races, savedOf, isPending) {
  if (!ctx?.table?.push) return new Set();
  const rows = (races || []).filter(isPushTarget).map((race) => {
    const id = Number(race.id), s = savedOf(id);
    const conf = s?.conf === "中" ? "" : s?.conf;
    return {
      id, day: `${race.race_date}|${String(race.track || "").trim()}`, p: Number(s?.push_p) || 0, ready: !isPending(race, s),
      ng: !s?.conf || adviceActualOf(ctx.table.actual, "jra", s.signals || "", conf)?.status === "ng",
    };
  });
  return choosePushes(rows);
}
