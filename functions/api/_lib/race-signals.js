// 予想登録画面「展開・時計」タブの点数(GET /api/data-search/race-factors)の計算と、馬券購入画面のレース一覧の目印「複」「ワ」(2026-11-01)。
// 仕様は docs/design/screens.md「総合推奨馬」「レース一覧の目印(複・ワ)」。
import { parseJsonSafe } from "./graded-race-search.js";
import { loadHorseAliasMapCached, buildHorseSearchKeys, applyHorseAliasMap, horseAliasKeyOf } from "./horse-alias.js";
import { loadJockeyAliasMapCached } from "./jockey-alias.js";
import { getRaceLineups } from "./race-lineup-cache.js";
import { getRaceTimes } from "./race-time-cache.js";
import { createFactorContext, computeRaceFactors, FACTOR_KEYS, GLOBAL_ADJUST_KEYS, isLocalRace } from "./race-factors.js";
import { getDistanceRatios } from "./distance-ratios.js";
import { getCourseHistory } from "./course-history.js";
import { loadCourseBias, loadCourseBiasManual, courseBiasOf } from "./course-bias.js";
import { getPaceScoreSettings } from "./pace-settings.js";
import { getPaceWeights, gradedPastOf, indexedHorse, pickRecommended } from "./pace-score.js";
import { loadGradedRaceMapCached, gradedRaceOf } from "./race-classification.js";
import { memoizedKeyed, textFingerprint } from "./memo-cache.js";
import { tryComputeLease, releaseComputeLease, waitForComputed } from "./compute-lease.js";
import { confidenceTotals, raceConfidenceOf, loadRaceConfidence } from "./race-confidence.js";
import { runBatchInChunks } from "./http.js";
import { popularityHistoryOf, popularityInputOf, popularityPedigreeOf, predictPopularity, predictFinish, loadPopularityModel } from "./popularity.js";
import { storedConfOf, isPushTarget, loadAdviceMarkContext, dayPushesOf } from "./bet-advice-marks.js";
import { loadBetAdviceTable } from "./bet-advice-table.js";
import { pushProbOf } from "./push-pick.js";
import { loadNarGrades } from "./nar-grades.js";
import { loadTransfer, loadTransferManual, transferOf } from "./jra-transfer.js";

// 呼び出し側が読む races の列(race-factors・race-signal・race-signals で同じ)
// track_condition(2026-12-07)は仮想着順のゴールタイム用(同じ行。読みは増えない。目印の指紋には入れない)
export const RACE_FACTOR_COLUMNS = "id, race_date, track, course_type, distance, track_condition, race_name, class_flags, entries";

// 出走取消の印(entries[].scratched。2026-10-15)の馬は採点・ペース予想から外す
export function raceFactorEntries(race) {
  return (parseJsonSafe(race.entries, []) || []).filter((e) => e && e.horse_name && !e.scratched);
}

// 点数を出せるレースか(出走馬・コース・距離・日付がある)
export function canScoreRace(race) {
  return Boolean(raceFactorEntries(race).length && race.course_type && race.distance && race.race_date);
}

// race-factors の応答の本体。同じ実行環境で60秒、同じレース・同じ出走馬表の結果を使い回す(2026-10-16。D1 の負荷軽減)。週末は同じレースを
// 何人も(ゲストを含む)開き、1回あたり数百行の戦績を読んでいた。出走馬表やコースが変われば名前が変わるので、
// 出馬表の取り込み直しはすぐ反映される。他のレースの結果の取り込み・比率の変更は最大60秒遅れる。
// 2026-11-01: レース一覧の目印(race-signal)と同じ使い回しにするため、race-factors.js からここへ移した
// 2026-11-18〜 計算した結果は表 race_factors_cache(@STEP: race_factors_cache)にレースごとに保存し、指紋が同じ間は計算せずに使う。
export async function getRaceFactorsBody(db, race) {
  const entries = raceFactorEntries(race);
  if (!entries.length || !race.course_type || !race.distance || !race.race_date) return { pace_type: null, counts: null, horses: [] };
  const memoName = `race_factors:${race.id}:${race.race_date}|${race.track}|${race.course_type}|${race.distance}|${race.race_name}|${race.class_flags}:${textFingerprint(race.entries)}`;
  return memoizedKeyed(memoName, () => loadOrComputeRaceFactorsBody(db, race, entries), 60 * 1000);
}

// ---- 点数の保存(2026-11-18 ユーザー要望・仕様確認済み。docs/design/screens.md「展開・時計の点数の保存」) ----
// 以前は開くたびに出走馬の全戦績(1回約1,800行。7日で約1,000回・約190万行)を読んで計算していた。週末は同じレースを何人も開く。
// 保存した点数を使い回し、次のどれかが変わったときだけ計算し直す(指紋 race_factors_cache.fp):
//   - 出走馬表・コース・距離・日付・レース名・条件
//   - 比率・評価点(getPaceWeights)・点数の設定(getPaceScoreSettings)・重賞の過去の年
//   - 距離の換算の比・展開の物差し(夜間の計算〈scripts/pace-nightly.mjs 2a〉が新しい結果を入れて作り直したとき = 他のレースの結果の反映)
//   - 騎手名・馬名エイリアス(data_versions の版)
//   - FACTOR_BODY_VERSION(点数の規則〈_lib/race-factors.js〉・応答の形を変えたら必ず上げる。上げないと古い規則の点数が残る)
// 他のレースの結果(騎手の成績・勝ちタイム等)は、夜間の計算が物差しを作り直したときに反映する(ユーザー判断。その日のうちは反映しない)。
// 表が無い(マイグレーション前)・読めない・保存できないときは、以前どおり毎回計算する(保存は best-effort)。
// 2: 2026-11-20 騎手の点を「人気から見込む3着内率との差」に変えた
// 3: 2026-12-05 騎手の点を「格」と「腕」を割合(比率の行の jockey_mix)で混ぜた値に変えた
// 4: 2026-12-07 予想人気の材料(馬ごとの prev〈近3走の人気・着順・頭数〉と騎手の parts〈格・腕〉)を応答に入れた
// 5: 2026-12-07 同日 予想人気の材料を増やした(prev の代わりに hist〈近走・時計差・クラス・間隔・替わり・乗り替わり〉と ped〈調教師・父〉)
// 6: 2026-12-07 同日 馬ごとの脚質 style(「逃げ」「先行」「差し」「追込」| null)を入れた(予想登録画面の「その日の傾向で調整」)
const FACTOR_BODY_VERSION = 16; // 16: 条件戦の対照表(予想人気の材料のクラス)・前走中央の加点・C級等のレースに重賞名の格を当てない(2026-12-30)。 // 15: 地方の重賞の一覧で途中で切れたレース名も当てる(2026-12-28)。 // 14: 海外のレースの勝ちタイムで予想人気の材料の時計差を出す(2026-12-28)。 // 13: 地方の重賞の格を管理画面の一覧と段で当てる(2026-12-28。_lib/nar-grades.js)。 // 12: 予想人気の式の版4(近走でいちばん高い格)・地方の大きな交流重賞の格(2026-12-28)。 // 11: 海外の走を補正タイムから外し、海外の格を読む(2026-12-28。docs/design/overseas-runs.md)。7: 各馬に pos_ratio(2026-12-22)。8: 予想人気の材料のクラスで牝馬限定のオープン以上を下げる(2026-12-23)。
// 9: 予想人気の材料のクラスにオープンの中の格の段(OP〜G1。2026-12-24)。10: コースの傾向の点を total_adjust に足す(2026-12-25。_lib/course-bias.js)

async function factorInputs(db, race) {
  const [scoreSettings, gradedMap, distanceRatios, courseHistory, versions, biasAuto, biasManual, nar, transferAuto, transferManual] = await Promise.all([
    getPaceScoreSettings(db), // データ無しの点・評価点の既定値(2026-10-14。app_settings 1行。2分使い回し)
    loadGradedRaceMapCached(db),
    getDistanceRatios(db), // 同じ馬の組から出した距離の比(2026-10-16。app_settings 1行。10分使い回し)
    getCourseHistory(db).catch(() => null), // 展開・同コースの物差し(2026-11-07。app_settings 1行。10分使い回し)
    db.prepare("SELECT name, version FROM data_versions WHERE name IN ('snap:jockey_aliases', 'horse_aliases')").all().then((r) => r.results || []).catch(() => []),
    // コースの傾向(2026-12-25。自動〈夜間に数えた〉と手動〈管理画面〉。app_settings 各1行・2分使い回し)
    loadCourseBias(db).catch(() => null),
    loadCourseBiasManual(db).catch(() => ({})),
    // 地方の重賞の一覧と格の段(2026-12-28。app_settings 3行・2分使い回し。_lib/nar-grades.js)
    loadNarGrades(db).catch(() => null),
    // 前走中央の加点(2026-12-30。自動〈夜間〉と手動〈管理画面〉。app_settings 各1行・2分使い回し。地方のレースだけ)
    isLocalRace(race) ? loadTransfer(db).catch(() => null) : null,
    isLocalRace(race) ? loadTransferManual(db).catch(() => null) : null,
  ]);
  const transfer = transferOf(race, transferAuto, transferManual, nar);
  const courseBias = courseBiasOf(biasAuto, biasManual, race);
  const graded = gradedRaceOf(gradedMap, race);
  const [weights, past] = await Promise.all([
    getPaceWeights(db, graded ? graded.id : 0, race),
    graded ? gradedPastOf(db, graded.id, race) : null,
  ]);
  const key = JSON.stringify([
    FACTOR_BODY_VERSION, scoreSettings, graded ? graded.id : 0, weights, past,
    distanceRatios?.computedAt || null, courseHistory?.computedAt || null,
    versions.map((v) => `${v.name}=${v.version}`).sort(), courseBias, nar?.sig || null, transfer,
  ]);
  // graded(2026-12-24): 今回のレースの重賞一覧で当たった格(予想人気の材料のクラスの段。条件に G の語が無いレース用)
  return { scoreSettings, distanceRatios, courseHistory, weights, past, key, graded: graded ? { grade: graded.grade, is_jump: !!graded.is_jump } : null, courseBias, nar, transfer };
}

export function raceFactorsFingerprint(race, inputsKey) {
  return textFingerprint(`${race.race_date}|${race.track}|${race.course_type}|${race.distance}|${race.race_name}|${race.class_flags}|${race.entries}|${inputsKey}`);
}

// 同じレースを別の実行環境で同時に計算しないよう、計算の前に印(_lib/compute-lease.js。名前 factors:<レースid>・30秒)を取る(2026-12-29)。
// 取れなければ、ほかが保存するのを最大4秒(0.5秒ごとに保存の行を1行読む)待って使う。待ちきれない・印の表が無いときは自分で計算する。
// 以前は点数の版を上げた直後などに同じレースを何人かが同時に開くと、それぞれが計算していた(1回約800行)
const FACTOR_LEASE_MS = 30 * 1000;
async function readSavedFactors(db, raceId, fp) {
  try {
    const row = await db.prepare("SELECT fp, body FROM race_factors_cache WHERE race_id = ?").bind(raceId).first();
    if (row && row.fp === fp) return JSON.parse(row.body);
  } catch {
    // 表が無い等。計算する
  }
  return null;
}
async function loadOrComputeRaceFactorsBody(db, race, entries) {
  const inputs = await factorInputs(db, race);
  const fp = raceFactorsFingerprint(race, inputs.key);
  const raceId = Number(race.id);
  const saved = await readSavedFactors(db, raceId, fp);
  if (saved) return saved;
  const leaseName = `factors:${raceId}`;
  const lease = await tryComputeLease(db, leaseName, FACTOR_LEASE_MS);
  if (lease === "busy") {
    const waited = await waitForComputed(() => readSavedFactors(db, raceId, fp));
    if (waited) return waited;
  }
  try {
    return await computeAndSaveRaceFactors(db, race, entries, inputs, fp);
  } finally {
    if (lease === "ok") await releaseComputeLease(db, leaseName);
  }
}
async function computeAndSaveRaceFactors(db, race, entries, inputs, fp) {
  const body = await computeRaceFactorsBody(db, race, entries, inputs);
  try {
    await db
      .prepare(
        `INSERT INTO race_factors_cache (race_id, fp, body, computed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(race_id) DO UPDATE SET fp = excluded.fp, body = excluded.body, computed_at = excluded.computed_at`
      )
      .bind(Number(race.id), fp, JSON.stringify(body), new Date().toISOString())
      .run();
  } catch (e) {
    console.error("race_factors_cache save failed (ignored)", e?.message || e);
  }
  return body;
}

async function computeRaceFactorsBody(db, race, entries, inputs) {
  const [horseAliasMap, jockeyAliasMap, lineups, raceTimes] = await Promise.all([
    loadHorseAliasMapCached(db),
    loadJockeyAliasMapCached(db),
    getRaceLineups(db),
    getRaceTimes(db),
  ]);
  const { scoreSettings, distanceRatios, courseHistory, weights, past, courseBias, nar, transfer } = inputs;
  const prevRaceId = past?.prevId ?? null;
  // 重賞・コースの評価点に無い項目(後から足した前年の同レース等)は設定の既定値
  // 間隔(2026-10-15)など全レース共通の項目は、いつも設定の既定値
  const adjust = { ...scoreSettings.adjust, ...(weights.adjust || {}) };
  for (const k of GLOBAL_ADJUST_KEYS) adjust[k] = scoreSettings.adjust[k];
  const { searchKeyToKey } = buildHorseSearchKeys(horseAliasMap, entries.map((e) => e.horse_name));
  const searchKeys = [...searchKeyToKey.keys()];
  const runsByHorse = new Map();
  // IN句のキー数: 出走馬の馬名+逆引きエイリアス。重賞の特別登録を手で入れると頭数に上限が無く(2026-10-15)、
  // 100バインドを超えうるため90件ずつ(+日付1)に分ける
  for (let i = 0; i < searchKeys.length; i += 90) {
    const keys = searchKeys.slice(i, i + 90);
    const { results } = await db
      .prepare(
        `SELECT rr.horse_key, rr.race_id, rr.status, rr.finish_position, rr.corner_positions, rr.time_text, rr.final_furlong_time,
                rr.body_weight, rr.jockey, rr.weight_carried, rr.win_popularity, rr.rating, r.race_date, r.race_number, r.track, r.course_type, r.distance, r.track_condition,
                r.win_time_text
           FROM race_results rr JOIN races r ON r.id = rr.race_id
          WHERE rr.horse_key IN (${keys.map(() => "?").join(",")}) AND r.race_date < ?`
      )
      .bind(...keys, race.race_date)
      .all();
    for (const row of results || []) {
      const key = searchKeyToKey.get(row.horse_key);
      if (!key) continue;
      if (!runsByHorse.has(key)) runsByHorse.set(key, []);
      runsByHorse.get(key).push(row);
    }
  }

  const keyOfEntry = (e) => horseAliasKeyOf(applyHorseAliasMap(horseAliasMap, e.horse_name));
  const runners = entries.map((e) => ({ key: keyOfEntry(e), horse_number: e.horse_number ?? null, jockey: e.jockey || null, sex_age: e.sex_age || null, weight_carried: e.weight_carried ?? null }));
  const ctx = createFactorContext(lineups, raceTimes, jockeyAliasMap, nar || null);
  // 予想人気の調教師・父(2026-12-07。馬情報 horses。主キー相当の一意索引で出走馬の数だけ。IN のキーは出走馬の数〈特別登録で18を超えうる〉なので90件ずつ)
  const pedigreeByKey = new Map();
  const runnerKeys = [...new Set(runners.map((r) => r.key).filter(Boolean))];
  for (let i = 0; i < runnerKeys.length; i += 90) {
    const keys = runnerKeys.slice(i, i + 90);
    try {
      const { results } = await db.prepare(`SELECT horse_key, sire, trainer FROM horses WHERE horse_key IN (${keys.map(() => "?").join(",")})`).bind(...keys).all();
      for (const row of results || []) pedigreeByKey.set(row.horse_key, row);
    } catch (e) {
      console.error("horses for popularity failed (ignored)", e?.message || e);
    }
  }
  const rf = computeRaceFactors(ctx, race, runners, runsByHorse, { missingScore: scoreSettings.missing_score, adjust, prevRaceId, gradedPastIds: past?.pastIds || null, weightSecPerKg: scoreSettings.weight_sec_per_kg, distanceRatios, courseHistory, jockeyMix: weights.jockey_mix, courseBias, transfer });

  const raceForHist = { ...race, graded: inputs.graded || null }; // 格の段の当て先(2026-12-24)
  const horses = entries.map((e, i) => {
    const key = runners[i].key;
    const factors = {};
    for (const f of FACTOR_KEYS) {
      const v = rf.factors[f].get(key);
      factors[f] = { score: Math.round(v.score * 10) / 10, rank: v.rank, value: v.value, missing: v.missing };
      // 騎手の格・腕(2026-12-07。予想人気の材料)
      if (f === "jockey" && Array.isArray(v.parts)) factors[f].parts = v.parts.map((x) => Math.round(x * 10) / 10);
    }
    // total_adjust: 総合点(軸指数・相手指数)へ直接足す点と内訳(間隔。2026-10-15。無ければ value 0)
    const ta = rf.totalAdjust.get(key) || { value: 0, note: "" };
    // hist・ped: 予想人気の材料(2026-12-07。_lib/popularity.js の popularityHistoryOf・popularityPedigreeOf)
    const hist = popularityHistoryOf(runsByHorse.get(key), raceForHist, e.jockey || null, ctx);
    const ped = popularityPedigreeOf(pedigreeByKey.get(key));
    return { horse_name: e.horse_name, horse_number: e.horse_number ?? null, waku_number: e.waku_number ?? null, jockey: e.jockey || null, factors, total_adjust: ta, hist, ped, style: rf.styles?.get(key) || null,
      // 近走3回の最初の角の位置の平均(0〜1。レースシミュレーション。2026-12-22)
      pos_ratio: rf.posRatios?.get(key) != null ? Math.round(rf.posRatios.get(key) * 1000) / 1000 : null };
  });
  // course_bias(2026-12-25): このレースのコースの傾向({ style: { dir, lv }, num: { from, to, lv }, manual: { style, num } } | null。予想登録画面に出す)
  return { pace_type: rf.pace_type, counts: rf.counts, horses, data_shortage: dataShortageOf(race, rf, runners), course_bias: courseBias || null };
}

// データ不足の注記(2026-11-04 ユーザー要望・仕様確認済み。docs/design/screens.md「データ不足の注記」)。地方のレースだけ。
// 初競馬場かつ初距離(その競馬場の同じ芝ダも、その距離も走ったことがない。評価点の印 fd・ft)の馬と、補正タイムのデータが無い馬が
// 出走馬の DATA_SHORTAGE_SHARE 以上なら flagged。補正タイムが当てになりにくい(南関東の試算: 補正タイム1位の3着内 58.7% → 51.1%)。
// 中央は換算が多くても当たりが落ちないため出さない(null)。印・複・ワは変えず、予想登録画面に注記を出すだけ
export const DATA_SHORTAGE_SHARE = 0.2;
function dataShortageOf(race, rf, runners) {
  if (!isLocalRace(race) || !runners.length) return null;
  let count = 0;
  for (const r of runners) {
    const f = rf.flags.get(r.key);
    if (rf.factors.time.get(r.key)?.missing || (f?.fd && f?.ft)) count++;
  }
  return { count, total: runners.length, flagged: count / runners.length >= DATA_SHORTAGE_SHARE };
}

// ---- レース一覧の目印(2026-11-01 ユーザー要望。試算は docs/design/screens.md「レース一覧の目印(複・ワ)」) ----
// 合計 = 軸指数+相手指数(予想登録画面の総合推奨馬の表と同じ計算)。◎〇は推奨馬の印(pickRecommended)
//   (以前〈〜2026-11-07〉: 複 = ◎の合計125以上で合計2位と10点以上の差、ワ = ◎〇の合計がどちらも120以上でほかの馬は全部10点以上下)
//   両方を満たせば両方。出走が SIGNAL_MIN_RUNNERS 頭未満のレースは出さない(試算の対象外)
// 2026-11-07〜(ユーザー要望・仕様確認済み): 合計の数値の条件(◎125以上・◎〇120以上)をやめ、差だけにした
//   複: 合計1位 − 合計2位 ≥ 8、ワ: 合計2位 − 合計3位 ≥ 6(以前は ◎〇 で見ていた。合計の1位・2位にした)
// 2026-12-01〜(ユーザー要望・仕様確認済み): 「複」「ワ」をやめ、自信度「高」「低」にした(_lib/race-confidence.js)。
//   ◎の複勝の見込みを過去のレースから作った式で出し、中央・地方それぞれ直近1年の上位20%を「高」、下位20%を「低」。
//   式は夜間の計算が作る。まだ無ければ目印は出さない。予想登録画面には「同じ組の実際の◎複勝率」も出す
export const SIGNAL_MIN_RUNNERS = 5;
// 規則を変えたら上げる(保存済みの目印の指紋が変わり、全部計算し直しになる)。
// 3(2026-11-10): 推奨馬の印(列 marks)も保存するようにしたので、保存済みの行に印を入れるため計算し直す
// 4(2026-11-23): ▲の選び方を「残りの補正タイムの点+軸指数の1位」に変えたので、保存済みの印を計算し直す
// 5(2026-12-01): 目印を「複」「ワ」から自信度「高」「低」に変えたので計算し直す
// 6(2026-12-22): 目印を自信度「高」「低」から、推奨馬の印と仮想着順の重なりの「硬」「荒」に変えたので計算し直す
// 7(2026-12-22): 推奨馬の選び方を ◎総合・〇爆走・△安定・★展開 に変えたので、印と目印を計算し直す
const SIGNAL_RULE_VERSION = 7;

// レース一覧の目印「硬」「荒」(2026-12-22)の判定 roughnessOf は public/bet-advice.js(予想登録画面と共用。その日の傾向で調整した印・仮想着順でも使う)
export { roughnessOf, ROUGH_HARD_OVERLAP, ROUGH_ROUGH_OVERLAP_MAX } from "../../../public/bet-advice.js";
import { roughnessOf } from "../../../public/bet-advice.js";
import { pickRoles, ROLE_MARKS, ROLE_RECORD_TAG } from "../../../public/recommend-marks.js";
// 総合推奨馬の表と同じ軸指数・相手指数(body: getRaceFactorsBody の戻り値、weights: getPaceWeights の戻り値)
function indexedHorses(body, weights) {
  const pick = (d) => (body.pace_type && d.paces?.[body.pace_type]) || d;
  const wa = pick(weights), wp = pick(weights.partner || weights);
  return body.horses.map((h) => ({
    horse_number: h.horse_number,
    horse_name: h.horse_name,
    ...indexedHorse(h.factors, h.total_adjust, wa, wp),
  }));
}

// 推奨馬の役割の印(◎〇▲☆。予想登録画面と同じ pickRoles)→ [[印, 馬番(未確定は null), 馬名], ..., [ROLE_RECORD_TAG, null, ""]](2026-11-10。推奨馬比較タブの記録用)。
// 2026-12-31〜 役割の印。同じ字の昔の印と見分けるため最後に ROLE_RECORD_TAG の1件を足す(総括の◎との比較は◎だけを見るので影響しない)。
// popularity・finish: popularityAndFinishOfBody の戻り値。点数を出せないレースは []
export function racePicksOf(body, weights, { popularity = null, finish = null } = {}) {
  if (!body.pace_type || !body.horses.length) return [];
  const roles = pickRoles(pickIndexesOf(body, weights)[0], body.horses.map((h, i) => ({
    horse_number: h.horse_number, pace: h.factors.pace?.missing ? null : h.factors.pace?.score, rank: finish?.horses?.[i]?.rank, pop: popularity?.[i]?.rank, odds: popularity?.[i]?.odds,
  })));
  const list = roles.map((i, k) => (i == null ? null : [ROLE_MARKS[k], body.horses[i].horse_number ?? null, body.horses[i].horse_name || ""])).filter(Boolean);
  return list.length ? [...list, [ROLE_RECORD_TAG, null, ""]] : [];
}

// 自信度(2026-12-01)。body: getRaceFactorsBody の戻り値、weights: getPaceWeights の戻り値、model: loadRaceConfidence の戻り値、
// race: レース(競馬場・芝ダ)→ { level: "高"|"低"|"", rate, n } | null(出せない・式が無い)
export function raceConfidenceOfBody(body, weights, model, race) {
  if (!model || !body.pace_type || body.horses.length < SIGNAL_MIN_RUNNERS) return null;
  const totals = confidenceTotals(indexedHorses(body, weights));
  if (!totals) return null;
  const [t1, t2, t3] = totals;
  return raceConfidenceOf(model, { t1, t2, t3, field: body.horses.length, local: isLocalRace(race), turf: String(race.course_type || "").trim() === "芝" });
}

// 裏で使う4頭(pickRecommended。総合・爆走・安定・展開の順)の、出走馬の並び(body.horses)での位置
function pickIndexesOf(body, weights) {
  if (!body.pace_type || !body.horses.length) return [];
  const horses = indexedHorses(body, weights);
  return pickRecommended(horses).map((p) => horses.indexOf(p.x)).filter((i) => i >= 0);
}

export const todayJst = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

// 保存した目印が今のレースに合うかを見る指紋(出走馬表・コース・レース名・条件)
export function raceSignalFingerprint(race) {
  return textFingerprint(`r${SIGNAL_RULE_VERSION}|${race.race_date}|${race.track}|${race.course_type}|${race.distance}|${race.race_name}|${race.class_flags}|${race.entries}`);
}

// 保存した目印を計算し直すか。出走馬表等が変わった、または今日以降のレースで今日より前に計算した(比率・ほかのレースの結果が
// 夜のうちに変わるため、1日1回は計算し直す)。過去のレースは出走馬表が変わったときだけ
export function raceSignalStale(race, saved, today = todayJst()) {
  if (!saved || saved.fp !== raceSignalFingerprint(race)) return true;
  return race.race_date >= today && saved.computed_on < today;
}

// body(getRaceFactorsBody の戻り値)から目印と推奨馬の印を出す。比率は主キーで最大3行。
// 戻り値: { signals: "" | "硬" | "荒", marks: JSON 文字列(racePicksOf。点数を出せなければ ""), confidence: raceConfidenceOfBody の戻り値(予想登録画面の自信度), rough: roughnessOf の戻り値 }
// 読み取りは比率(主キーで最大3行)と自信度の式・予想人気の式(どちらも主キーで1行。2分使い回し)
export async function signalsOfBody(db, race, body) {
  if (!body.pace_type) return { signals: "", marks: "", confidence: null, rough: null, pushP: isPushTarget(race) ? 0 : null };
  const gradedMap = await loadGradedRaceMapCached(db);
  const graded = gradedRaceOf(gradedMap, race);
  const [weights, model] = await Promise.all([
    getPaceWeights(db, graded ? graded.id : 0, race),
    loadRaceConfidence(db).catch(() => null),
  ]);
  const confidence = raceConfidenceOfBody(body, weights, model, race);
  // 目印「硬」「荒」は仮想着順との重なり(2026-12-22)。仮想着順の式(予想人気の式の fin)は夜間の計算が作る
  const popModel = await loadPopularityModel(db).catch(() => null);
  const { popularity, finish } = popModel ? await popularityAndFinishOfBody(db, race, body, weights) : { popularity: null, finish: null };
  const picks = racePicksOf(body, weights, { popularity, finish });
  const rough = roughnessOf(pickIndexesOf(body, weights), finish?.horses);
  // 中央の「推」の見込み(2027-01-01。push-pick.js。式はおすすめの買い目の表の push。2分使い回し)。地方・障害・式が無ければ null
  const pushP = isPushTarget(race) ? pushProbOf((await loadBetAdviceTable(db).catch(() => null))?.push, finish?.calc?.s) : null;
  // noModel: 仮想着順の式がまだ無い(夜間の計算の前)。保存の計算日を空にして、次に一覧を開いたときに計算し直させる
  return { signals: rough?.level || "", marks: picks.length ? JSON.stringify(picks) : "", confidence, rough, noModel: !popModel?.fin, weights, pushP };
}

// 予想人気・予想オッズの目安(2026-12-07。_lib/popularity.js。docs/design/screens.md「予想人気・予想オッズ」)。
// body: getRaceFactorsBody の戻り値、weights: getPaceWeights の戻り値 → [{ rank, odds }](body.horses と同じ並び)| null。
// 読み取りは式の1行(主キー。2分使い回し)だけ。式がまだ無い(夜間の計算の前)・点数を出せないレースは null
export async function popularityOfBody(db, race, body, weights) {
  return (await popularityAndFinishOfBody(db, race, body, weights)).popularity;
}

// 予想人気と仮想着順・ゴールタイム(2026-12-07。_lib/popularity.js の predictFinish。docs/design/screens.md「仮想着順」)を一緒に出す。
// 式は同じ1行(popularity_model の fin)なので読みは増えない → { popularity, finish }(どちらも出せなければ null)
export async function popularityAndFinishOfBody(db, race, body, weights) {
  if (!body.pace_type || !weights || body.horses.length < 2) return { popularity: null, finish: null };
  const model = await loadPopularityModel(db).catch(() => null);
  if (!model) return { popularity: null, finish: null };
  const inputs = indexedHorses(body, weights).map((x, i) => popularityInputOf(body.horses[i].factors, x.axis, x.partner, body.horses[i].hist, body.horses[i].ped));
  return { popularity: predictPopularity(model, inputs, { local: isLocalRace(race) }), finish: predictFinish(model, inputs, race) };
}

// 推奨馬の印(列 marks。2026-11-10 @STEP: race_pick_records)も保存する。列がまだ無ければ(マイグレーション前)以前の形で保存する
// 自信度(列 conf。2026-12-25 @STEP: race_signals_conf。馬券購入画面の「推」の組を決める)も保存する。列がまだ無ければ以前の形
// 中央の「推」の見込み(列 push_p。2027-01-01 @STEP: race_signals_push)も同じ
async function saveRaceSignal(db, race, { signals, marks, confidence, noModel = false, pushP = null }) {
  const args = [Number(race.id), race.race_date, raceSignalFingerprint(race), signals, noModel ? "" : todayJst()];
  try {
    await db
      .prepare(
        `INSERT INTO race_signals (race_id, race_date, fp, signals, computed_on, marks, conf, push_p) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(race_id) DO UPDATE SET race_date = excluded.race_date, fp = excluded.fp, signals = excluded.signals, computed_on = excluded.computed_on,
           marks = excluded.marks, conf = excluded.conf, push_p = excluded.push_p`
      )
      .bind(...args, marks || null, storedConfOf(confidence), pushP)
      .run();
    return;
  } catch (e) {
    if (!/no column|no such column|has no column/i.test(String(e?.message || e))) throw e;
  }
  try {
    await db
      .prepare(
        `INSERT INTO race_signals (race_id, race_date, fp, signals, computed_on, marks, conf) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(race_id) DO UPDATE SET race_date = excluded.race_date, fp = excluded.fp, signals = excluded.signals, computed_on = excluded.computed_on,
           marks = excluded.marks, conf = excluded.conf`
      )
      .bind(...args, marks || null, storedConfOf(confidence))
      .run();
    return;
  } catch (e) {
    if (!/no column|no such column|has no column/i.test(String(e?.message || e))) throw e;
  }
  try {
    await db
      .prepare(
        `INSERT INTO race_signals (race_id, race_date, fp, signals, computed_on, marks) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(race_id) DO UPDATE SET race_date = excluded.race_date, fp = excluded.fp, signals = excluded.signals, computed_on = excluded.computed_on,
           marks = excluded.marks`
      )
      .bind(...args, marks || null)
      .run();
  } catch (e) {
    if (!/no column|no such column|has no column/i.test(String(e?.message || e))) throw e;
    await db
      .prepare(
        `INSERT INTO race_signals (race_id, race_date, fp, signals, computed_on) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(race_id) DO UPDATE SET race_date = excluded.race_date, fp = excluded.fp, signals = excluded.signals, computed_on = excluded.computed_on`
      )
      .bind(...args)
      .run();
  }
}

// 過去のレースの目印をまとめて書く(2026-12-01。POST /api/cron/race-signals から。夜間の計算を backfill_signals で手動実行したとき)。
// 過去の日は一覧で計算し直さないため、規則を変えた後に過去の分も出したいとき用。夜間の計算がメモリ上で出した「高」「低」だけを受け取る
// (無印のレースは書かない。過去の日は行が無ければ何も出ないため)。
// items: [[レースID, "硬"|"荒"], ...](1回最大 BACKFILL_SIGNALS_MAX 件。2026-12-22〜 以前は "高"|"低")。今日より前のレースで、点数を出せるものだけ書く。
// 2026-12-25〜 [レースID, "硬"|"荒"|"", 自信度 "高"|"中"|"低"|""] の形も受け取り、自信度(列 conf。馬券購入画面の「推」)も書く。
//   自信度があれば無印("")のレースも書く(「推」は無印の組にも付くため)。自信度の無い形は以前どおり硬・荒だけ
// 既にある行は目印と指紋だけ替える(推奨馬の印 marks と計算日は残す。結果の登録の直前の印の記録〈race_pick_records〉に関わるため)。
// 読み取り: races を主キーで件数分(90件ずつ)。書き込み: 件数分の行(+日付の索引)
export const BACKFILL_SIGNALS_MAX = 450;
export async function backfillPastRaceSignals(db, items) {
  const levelById = new Map();
  const confById = new Map();
  const pushById = new Map(); // 4つ目(2027-01-01): 中央の「推」の見込み(列 push_p)
  const CONF_OK = ["高", "中", "低", ""];
  for (const it of items) {
    const id = Number(it?.[0]);
    if (!Number.isInteger(id) || id <= 0) continue;
    const hasConf = it.length >= 3 && CONF_OK.includes(it[2]);
    if (it[1] === "硬" || it[1] === "荒" || (hasConf && it[1] === "")) levelById.set(id, it[1]);
    if (hasConf && levelById.has(id)) confById.set(id, it[2]);
    if (confById.has(id) && Number.isFinite(it[3]) && it[3] >= 0 && it[3] <= 1) pushById.set(id, it[3]);
  }
  const ids = [...levelById.keys()];
  const today = todayJst();
  const races = [];
  // IN に渡す数: 1回最大 BACKFILL_SIGNALS_MAX(450)件なので90件ずつ
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT ${RACE_FACTOR_COLUMNS} FROM races WHERE id IN (${part.map(() => "?").join(",")})`).bind(...part).all();
    races.push(...(results || []));
  }
  const stmts = races
    .filter((r) => r.race_date < today && canScoreRace(r))
    .map((r) => {
      const id = Number(r.id);
      if (pushById.has(id)) {
        return db
          .prepare(
            `INSERT INTO race_signals (race_id, race_date, fp, signals, computed_on, conf, push_p) VALUES (?, ?, ?, ?, '', ?, ?)
             ON CONFLICT(race_id) DO UPDATE SET race_date = excluded.race_date, fp = excluded.fp, signals = excluded.signals, conf = excluded.conf, push_p = excluded.push_p`
          )
          .bind(id, r.race_date, raceSignalFingerprint(r), levelById.get(id), confById.get(id), pushById.get(id));
      }
      if (confById.has(id)) {
        return db
          .prepare(
            `INSERT INTO race_signals (race_id, race_date, fp, signals, computed_on, conf) VALUES (?, ?, ?, ?, '', ?)
             ON CONFLICT(race_id) DO UPDATE SET race_date = excluded.race_date, fp = excluded.fp, signals = excluded.signals, conf = excluded.conf`
          )
          .bind(id, r.race_date, raceSignalFingerprint(r), levelById.get(id), confById.get(id));
      }
      return db
        .prepare(
          `INSERT INTO race_signals (race_id, race_date, fp, signals, computed_on) VALUES (?, ?, ?, ?, '')
           ON CONFLICT(race_id) DO UPDATE SET race_date = excluded.race_date, fp = excluded.fp, signals = excluded.signals`
        )
        .bind(id, r.race_date, raceSignalFingerprint(r), levelById.get(id));
    });
  // 文の数: 1回最大450件なので200件ずつ
  await runBatchInChunks(db, stmts);
  return { written: stmts.length };
}

// 1レースの目印を計算して保存する。保存は best-effort(失敗しても目印は返す)→ { signals, conf: 保存した自信度(storedConfOf) }
export async function computeAndSaveRaceSignal(db, race) {
  const out = await signalsOfBody(db, race, await getRaceFactorsBody(db, race));
  try {
    await saveRaceSignal(db, race, out);
  } catch (e) {
    console.error("race_signals save failed (ignored)", e);
  }
  return { signals: out.signals, conf: storedConfOf(out.confidence) };
}

// 比率・点数の設定を保存したとき、影響する今日以降のレースの保存済みの目印に「計算し直しが要る」印を付ける(2026-11-04)。
// 目印はここでは計算しない。計算日(computed_on)を空にするだけで、一覧を次に開いたときに raceSignalStale が拾い、2件ずつ計算し直される。
// scope: { all: true }(標準の比率・点数の設定)| { gradedId }(重賞の比率)| { course: { track, course_type, distance } }(コースの比率。
//   重賞のレースもコースのペースの比率を混ぜて使うので、そのコースのレースは全部)。
// 読み取り: 今日以降の races(race_date の索引。2〜3日分で約200行)+ 印を付ける race_signals(主キー。最大その件数)。
//   夜間の計算は比率を1件ずつ保存するので、1晩に数百回呼ばれても読み取りは数万行。
// 書き込み: まだ印の無い目印だけ(1日に今日以降のレースの数〈約200行〉まで)。失敗は無視
export async function markRaceSignalsStale(db, scope) {
  try {
    const { results } = await db
      .prepare("SELECT id, race_date, track, course_type, distance, race_name, class_flags FROM races WHERE race_date >= ?")
      .bind(todayJst())
      .all();
    let races = results || [];
    if (scope?.course) {
      const c = scope.course;
      // コースのキーは races の値から作る(_lib/pace-queue.js の courseKeyOf。前後の空白を除く)ので、同じ形にして比べる
      races = races.filter((r) => String(r.track || "").trim() === c.track && String(r.course_type || "").trim() === c.course_type && Number(r.distance) === Number(c.distance));
    } else if (scope?.gradedId) {
      const gradedMap = await loadGradedRaceMapCached(db);
      races = races.filter((r) => gradedRaceOf(gradedMap, r)?.id === Number(scope.gradedId));
    } else if (!scope?.all) {
      return;
    }
    const ids = races.map((r) => Number(r.id));
    // IN に渡す数: 今日以降のレース(2〜3日分で約200。取り込み次第でさらに増えうる)ので90件ずつ
    const stmts = [];
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      stmts.push(db.prepare(`UPDATE race_signals SET computed_on = '' WHERE computed_on <> '' AND race_id IN (${part.map(() => "?").join(",")})`).bind(...part));
    }
    if (stmts.length) await db.batch(stmts);
  } catch (e) {
    console.error("race_signals mark stale failed (ignored)", e);
  }
}

// 展開・時計タブ(race-factors)を開いたとき、そのレースの目印を今の点数で確かめ、保存した目印・指紋と違えば保存し直す(2026-11-04)。
// 騎手エイリアスの一括補正・比率の変更等で表の合計が変わっても、一覧の目印が当日中は古いまま残っていたため。
// 読み取り: 保存済みの目印1行(主キー)+ 比率(主キーで最大3行)。書き込みは違ったときだけ1行。失敗は無視(表が無い等)
// computed(省略可。2026-12-01): 呼び出し側が先に計算した signalsOfBody の戻り値(予想登録画面の応答に自信度を入れるため)
export async function syncRaceSignal(db, race, body, computed = null) {
  try {
    // 推奨馬の印(marks。2026-11-10)も比べる。列がまだ無ければ(マイグレーション前)saved.marks は undefined で、目印だけ比べる
    const [out, saved] = await Promise.all([
      computed || signalsOfBody(db, race, body),
      db.prepare("SELECT * FROM race_signals WHERE race_id = ?").bind(Number(race.id)).first(),
    ]);
    const sameMarks = !saved || !("marks" in saved) || (saved.marks || "") === out.marks;
    // 自信度(conf。2026-12-25)も比べる。列がまだ無ければ比べない
    const sameConf = !saved || !("conf" in saved) || saved.conf === storedConfOf(out.confidence);
    const samePush = !saved || !("push_p" in saved) || (saved.push_p ?? null) === (out.pushP ?? null);
    if (saved && saved.signals === out.signals && sameMarks && sameConf && samePush && saved.fp === raceSignalFingerprint(race)) return;
    await saveRaceSignal(db, race, out);
  } catch (e) {
    console.error("race_signals sync failed (ignored)", e);
  }
}

// 保存した目印が計算待ちか(2027-01-01 に race-signals.js から切り出し。一覧と予想登録画面で同じ判定にする)。過去の日は計算し直さない。
// 列を足す前の行(自信度 conf・中央の「推」の見込み push_p が NULL)も一度だけ計算し直す。push_p は式(table.push)があるときだけ
export function raceSignalPending(ctx, race, s, today = todayJst()) {
  if (race.race_date < today) return false;
  if (raceSignalStale(race, s, today) || ("conf" in s && s.conf == null)) return true;
  return Boolean(ctx?.table?.push) && "push_p" in s && s.push_p == null && isPushTarget(race);
}

// その日の保存済みの目印(id → 行)。表 race_signals が無ければ throw。列がまだ無ければ(マイグレーション前)有る列だけ
export async function loadDaySignals(db, date) {
  let last;
  for (const cols of [", conf, push_p", ", conf", ""]) {
    try {
      const { results } = await db.prepare(`SELECT race_id, fp, signals, computed_on${cols} FROM race_signals WHERE race_date = ?`).bind(date).all();
      return new Map((results || []).map((r) => [Number(r.race_id), r]));
    } catch (e) {
      if (!/no column|no such column|has no column/i.test(String(e?.message || e))) throw e;
      last = e;
    }
  }
  throw last;
}

// 予想登録画面: このレースが中央の「推」か → { pushed, p }。一覧と同じ材料・同じ判定(dayPushesOf)。
// D1: その日の races(約90行)+ race_signals(約90行)。中央の平地だけ・同じ日は30秒使い回す。1日約500回開いても約9万行
export async function racePushOf(db, race) {
  if (!isPushTarget(race)) return { pushed: false, p: null };
  const ctx = await loadAdviceMarkContext(db);
  if (!ctx.table?.push) return { pushed: false, p: null };
  const day = await memoizedKeyed(`race_pushes:${race.race_date}`, async () => {
    const [saved, { results }] = await Promise.all([
      loadDaySignals(db, race.race_date),
      db.prepare(`SELECT ${RACE_FACTOR_COLUMNS} FROM races WHERE race_date = ?`).bind(race.race_date).all(),
    ]);
    const ids = dayPushesOf(ctx, (results || []).filter(canScoreRace), (id) => saved.get(id), (r, s) => raceSignalPending(ctx, r, s));
    return new Map([...ids].map((id) => [id, saved.get(id)?.push_p ?? null]));
  }, 30 * 1000);
  const id = Number(race.id);
  return { pushed: day.has(id), p: day.get(id) ?? null };
}
