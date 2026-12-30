// 総合推奨馬の4要素(展開・馬番・騎手・補正タイム)の点数付け(2026-10-13追加)。
// 予想登録画面「展開・時計」タブ(GET /api/data-search/race-factors)と、重賞の比率の自動算出(_lib/pace-score.js の過去の年の採点)の
// 両方がこの1か所を使う(以前は画面〈prediction.js〉とサーバーに同じ規則を二重に持っていた)。仕様は docs/design/screens.md「総合推奨馬」。
//
// 規則(ユーザー確認済み。2026-10-13):
//   - 点は偏差値(2026-10-14 ユーザー要望で変更): 要素ごとに、データのある馬の元の値から 50 + 10 ×(値 − 平均)÷ 標準偏差。
//     全頭が同じ値なら全員50。データの無い馬は設定の点(既定40。管理画面で変更。_lib/pace-settings.js)。
//     元の値: 展開=ハイは補正タイム・スローは上がり3F(速いほど高い)・ミドルは両方の偏差値の平均、補正タイム=速いほど高い、
//     馬番・性齢・馬体重=帯の複勝率、騎手=平均に寄せた複勝率、同コース=掲示板内+1・外−1の合計。順位(rank)は表示用に残す。
//     以前(〜2026-10-14)は順位を100(1位)〜0(最下位)の等間隔にした点で、データ無しは25点(さらに前は50点)だった
//   - タイム(補正タイム): このレースより前の完走した走を、次の順で探して一番近い段の中の最速を使う
//       ①同じ芝ダ障・同じ距離 ②同じ芝ダ障・±200m ③同じ芝ダ障・全距離 ④芝⇔ダートの違い(障害は除く)
//     換算: 元のタイム − 走った競馬場の補正値 − 走った日の馬場の補正値(その走の芝ダ・距離の値)→ 距離が違えば
//       「今回の芝ダ・距離の平均勝ちタイム ÷ 走った芝ダ・距離の平均勝ちタイム」を掛ける(平均が出せなければ距離の比)
//       → 今回の競馬場の補正値を足す(_lib/track-trends.js)
//       → 斤量の補正(2026-10-15追加。ユーザー要望・仕様確認済み): (今回の斤量 − その走の斤量)× 1kgあたりの秒数(距離に関係なく一定。
//         既定0.1秒。管理画面で変更。_lib/pace-settings.js の weight_sec_per_kg)を足す(重くなれば遅く、軽くなれば速く)。
//         どちらかの斤量が分からなければ補正しない。斤量の補正込みのタイムで最速の走を選ぶ(weightAdjOf)
//   - 上がり3F: 同じ順で探し、一番近い段の中の最速(換算はしない。競馬場別の補正は今後)
//   - 展開: 前走の脚質でペースを予想(predictPace)し、ハイ=タイム順、スロー=上がり3F順、ミドル=両方の順位の合計順(両方ある馬)
//     2026-10-15 変更(ユーザー要望・仕様確認済み): ハイは「差し・追込」、スローは「逃げ・先行」を**必ず上**にし、その組の中を
//     タイム(スローは上がり3F)の速い順、有利でない組(脚質が分からない馬を含む)はその下で同じく速い順(paceFavoredRank)。
//     脚質は、取消・除外・中止を除きコーナーの通過順がある一番新しい走の最初のコーナー(runningStyleOf。前走が中止・直線なら遡る)。
//     ミドルは変えない。タイム(上がり)が無い馬は従来どおりデータ無し
//   - 馬番: 同コース(競馬場・芝ダ障・距離)の馬番帯別の複勝率順。その馬番帯の騎乗が20回未満なら、同じ競馬場・芝ダ障の全距離、
//     それも20回未満なら全競馬場の同じ芝ダ障。馬番帯は3頭ずつ(1-3, 4-6, 7-9, 10-12, 13-15, 16-18。numberGroupOf)。
//     2026-10-14 ユーザー要望で馬番ごと→馬番帯に変更(馬番ごとでは騎乗が少なく揺れが大きいため。枠番は頭数で
//     同じ馬番でも枠が変わる〈8番が8枠になる等〉ので使わない)。同じ馬番帯の馬は同じ順位・同じ点になる
//   - 騎手: 同コースの複勝率を、騎乗が少ないほどそのコースの平均に寄せた値(10騎乗分の平均を足して割る)の順。
//     同コースで騎乗が無ければ同じ競馬場・芝ダ障、それも無ければ全成績で同じように出す
//   以下3つは 2026-10-14 追加(ユーザー確認済み):
//   - 性齢: 同コースの性齢(牝3・牡4 等。そのレースの時点の年齢)別の複勝率順。今回の馬の性齢は出走馬表(過去の年の採点は結果)の値。
//     騎乗が20回未満なら同場→全場(馬番と同じ)
//   - 2026-11-07〜 馬番帯・性齢・体重帯の点は「過去の成績の組の偏差値」に変えた(重賞はその重賞の過去10年を優先。SCOPE_LABEL の下の注記)
//   - 馬体重: 前走(体重のある一番新しい走)の馬体重を20kg刻みの体重帯(〜439, 440-459, … 520〜)にし、同コースの体重帯別の
//     複勝率順(騎乗が20回未満なら同場→全場)。今回の馬体重は発走前に無いため前走を使う
//   - 同コース: その馬の同コース(競馬場・芝ダ障・距離)の過去の走ごとに、5着以内(掲示板)なら+1、6着以下なら−1 の合計の順。
//     同コースを走っていない馬は0(データ無しにはしない)。完走した走だけ数える
//   - 週目(week。2026-10-15追加。ユーザー要望・仕様確認済み): 開幕から何週目かで前有利・差し有利が変わるのを、過去の結果から数える。
//     週目は日付から推定する: 同じ競馬場で前の開催日から MEETING_GAP_DAYS(14日)以上空いたら開幕とみなし、開幕日からの日数 ÷ 7 で週を数える
//     (連続する開催〈4回東京→5回東京〉は続けて数える = 芝の傷みが続く「連続開催の何週目」)。週は2週ずつの帯にまとめる
//     (1-2週=1、3-4週=2、5-6週=3、7週〜=4。weekBandOf)。その馬の脚質の組(展開と同じ走の脚質。逃げ・先行=1/差し・追込=2)について、
//     同じ競馬場・芝ダ障の「今回と同じ週の帯」の複勝率 ÷ 「全部の週」の複勝率(1より大きいほど、この週はその脚質が普段より有利)。
//     同じ週の帯の騎乗が20回未満なら全競馬場の同じ芝ダ障で数える。脚質の分からない馬はデータ無し。過去の各馬の脚質は集計用キャッシュの
//     6つ目(脚質の組。_lib/race-lineup-cache.js の v5)
// 「このレースより前」: 戦績・同コース/同場の成績は日付で絞る。全競馬場の成績(馬番・騎手の最後の段)と補正値・平均勝ちタイムは
//   全期間(過去の年の採点ではわずかに先の情報が混ざる。年ごとに出し直すと重いため)。
import { runningStyleOf, firstCornerPosition, timeTextToSeconds } from "./graded-race-search.js";
import { buildTrackTrends, trackTimeOffsets, condOffOf, sameTrackDistanceRatio, TREND_MIN_RACES } from "./track-trends.js";
import { normalizeTrackConditionText, sexAgeCodeOf, sexAgeLabelOf, weightBandOf, WEIGHT_BAND_LABELS, LINEUP_STRIDE, styleGroupOf, STYLE_GROUP_LABELS } from "./race-lineup-cache.js";
import { applyJockeyAliasMap, jockeyAliasKeyOf } from "./jockey-alias.js";
import { pairDistanceRatioOf, pairBiasOf } from "./distance-ratios.js";
import { JRA_TRACKS } from "./guest.js";
import { PACE_FACTOR_KEYS } from "../../../public/recommend-marks.js";
import { courseBiasBonusOf } from "./course-bias.js";
import { isOverseasTrack } from "../../../public/race-class.js";
import { narOpenStepOf, remapOpenStep } from "./nar-grades.js";
import { condKeyOf } from "./class-levels.js";
import { transferPointsOf } from "./jra-transfer.js";

// 2026-10-14: sexage(性齢)・weight(馬体重)・course(同コース)を追加。2026-10-15: week(週目)を追加
// 2026-11-24〜 一覧は画面と共用の public/recommend-marks.js に1か所
export const FACTOR_KEYS = PACE_FACTOR_KEYS;
const POS_RATIO_RUNS = 3; // 近走の位置取りに使う走の数(レースシミュレーション。2026-12-22)
// 週目(2026-10-15)
const MEETING_GAP_DAYS = 14;
export const WEEK_BAND_LABELS = ["", "開幕1-2週", "3-4週", "5-6週", "7週〜"];
const DAY_MS = 86400000;
const dayNumOf = (iso) => Math.floor(Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`) / DAY_MS);
// 開幕日(日の通し番号)と対象日から週の帯(1〜4)
export function weekBandFrom(startDay, day) {
  const week = Math.floor((day - startDay) / 7) + 1;
  return Math.min(4, Math.max(1, Math.ceil(week / 2)));
}
const BOARD_POSITION = 5; // 同コース: 掲示板(5着以内)
export const DEFAULT_MISSING_SCORE = 40;
export const DEFAULT_WEIGHT_SEC_PER_KG = 0.1; // 斤量1kgあたりの補正の秒数の既定値(2026-10-15)

// 補正タイムに使う走を選んで平均する(2026-10-16。ユーザー要望・仕様確認済み)。補正タイム順位(horse-best)と共用。
// cands: [{ tier(1が一番近い), c(換算後の秒), date("YYYY-MM-DD"), x?(走), kgAdj? }]、raceDate: 今回の日付
//   1. 直近 TIME_RECENT_MONTHS か月(今回の日付より前)の走だけ。その中に1走も無ければ全部の走
//   2. その中で一番近い段(tier)の走だけ
//   3. 最速と最遅を1走ずつ除いた平均(2走以下はそのまま平均)
//      → 2026-10-25〜 **新しい走ほど重い平均**(重み = 0.5 ^ (今回までの日数 ÷ TIME_HALF_LIFE_DAYS)。60日前の走は半分、120日前は4分の1)。
//      ユーザー要望(10/25 京都10R: 補正タイム1位のルヴァンユニベールが、5か月前の好走が効いて近走の不振が表れず15着)。
//      手元の試算(南関東1,144R・重賞377R。各馬はそのレースより前の走だけ): 補正タイム1位の3着内率 南関東 52.3% → 54.4%・重賞 28.4% → 29.4%、
//      並びの一致 66.82% → 67.71%・58.77% → 59.34%(半減期30〜60日が最も良く、180日でほぼ今と同じ)
// 戻り値: { time(平均), tier, run(使った中の最速の走 x), fastest(その換算後の秒), kgAdj(使った走の斤量の補正の平均), used(平均に使った走数),
//   total(その段の走数), runs(使った走) } か null(走が無い)
export const TIME_RECENT_MONTHS = 12;
export const TIME_HALF_LIFE_DAYS = 60;
// 2026-10-25〜11-02 は、経験のある馬にも同じ芝ダの直近2走(TIME_LAST_RUNS_ALWAYS)を距離・競馬場が違っても入れていた
// (試算: 補正タイム1位の3着内率 南関東 52.3% → 54.2%・重賞 28.4% → 32.4%)。11-02 にユーザー判断で、同コースの走があればそれだけを使う形にした
// 今回のコース(同じ競馬場・芝ダ・距離)の走か(補正タイムの選び方。2026-11-02。horse-best と共用)
export function isSameCourse(run, race) {
  return run.track === race.track && run.course_type === race.course_type && Number(run.distance) === Number(race.distance);
}
// 初コース(今回の競馬場で今回の距離を完走したことがない)の馬に使う、同じ芝ダの過去の走の数(2026-10-16)
export const PAST_RUNS_FOR_NEW_COURSE = 5;
// 同コースの走がある馬の、同コースの平均の重み(同じ芝ダの過去5走の換算の平均を1として。2026-11-08 ユーザー要望・仕様確認済み)。
// 11-02〜11-08 は同コースの走だけを使い、1年前の大敗1走だけで低い点になった(11/8 みやこS のヴァルツァーシャル: 同コースはカノープスS 13着の1走だけで
// 43点、直近の重賞〈シリウスS 1着・平安S 2着〉は使われず)。試算(mirror。補正タイムの点の AUC・1位の3着内率): 同コースだけ 重賞 0.564・29.5% /
// 全コース 0.664・49.1% → 2:1 で 0.572・30.2% / 0.672・50.5%(1:1 は 0.578・29.3% / 0.673・49.8%。同コースを重めにする要望で 2:1)
export const TIME_SAME_COURSE_WEIGHT = 2;
// opts.recent: false なら直近1年に絞らない(初コースの馬の過去5走。2026-10-16)
// opts.dropFastest: false なら最速は除かず、3走以上のとき最遅だけ除く(同コースの走。2026-11-02 ユーザー要望)
export function pickTimeRuns(cands, raceDate, { recent: useRecent = true, dropFastest = true } = {}) {
  if (!cands || !cands.length) return null;
  const from = useRecent ? addMonthsIso(raceDate, -TIME_RECENT_MONTHS) : null;
  const recent = from ? cands.filter((r) => r.date >= from) : [];
  const pool = recent.length ? recent : cands;
  const tier = Math.min(...pool.map((r) => r.tier));
  const inTier = pool.filter((r) => r.tier === tier).sort((a, b) => a.c - b.c);
  const used = inTier.length > 2 ? inTier.slice(dropFastest ? 1 : 0, -1) : inTier;
  // 新しい走ほど重い平均(2026-10-25)。日付が読めない走は重み1
  const t0 = Date.parse(raceDate);
  const weightOf = (r) => {
    const days = (t0 - Date.parse(r.date)) / 86400000;
    return Number.isFinite(days) ? Math.pow(0.5, Math.max(0, days) / TIME_HALF_LIFE_DAYS) : 1;
  };
  const wSum = used.reduce((s, r) => s + weightOf(r), 0) || 1;
  const avg = (arr, f) => arr.reduce((s, r) => s + weightOf(r) * f(r), 0) / wSum;
  return {
    time: avg(used, (r) => r.c), tier, run: used[0].x ?? null, fastest: used[0].c,
    kgAdj: Math.round(avg(used, (r) => r.kgAdj || 0) * 100) / 100, used: used.length, total: inTier.length, runs: used,
  };
}

// 斤量の補正(秒)。今回・その走の斤量のどちらかが無ければ0
export function weightAdjOf(todayKg, runKg, secPerKg = DEFAULT_WEIGHT_SEC_PER_KG) {
  const a = Number(todayKg), b = Number(runKg);
  if (!(a > 0) || !(b > 0) || !Number.isFinite(Number(secPerKg))) return 0;
  return Math.round((a - b) * Number(secPerKg) * 100) / 100;
} // データの無い馬の点(偏差値)の既定値。実際の値は設定(_lib/pace-settings.js)
// 評価点(2026-10-14 ユーザー要望。仕様は docs/design/screens.md「評価点(初距離・初競馬場・継続騎乗)」):
//   - 初距離(first_distance): タイムの点から引く。今回と同じ芝ダ障・同じ距離を完走したことが無い馬
//     (他の距離・芝ダの走を換算すると、馬場・距離の補正が大きくずれることがある。例: 不良と記録された速い決着の1600mを
//      1800mへ換算し、実力より2秒速く出た)
//   - 初競馬場(first_track): タイムの点から引く。今回と同じ競馬場・同じ芝ダ障を完走したことが無い馬
//   - 継続騎乗(same_jockey): 騎手の点に足す。今回の騎手が、その馬に過去1回でも乗ったことがある(取消・除外の走は数えない)
//   - 前年の同レース(prev_board / prev_win。2026-10-14追加): 「同コース」の点に足す。重賞で、前年の同じ重賞を1着なら prev_win、
//     2〜5着(掲示板)なら prev_board(どちらか一方)。前年の同じ重賞のレースは呼び出し側が opts.prevRaceId で渡す(無ければ掛けない)
//   - 位置取り(position)は 2026-10-15 に追加した後、同日に展開の点へ脚質を入れたため削除した(ユーザー判断。二重になるため)
//   - 間隔(layoff。2026-10-15 ユーザー要望・仕様確認済み): 前走(取消・除外を除く一番新しい走。中止は含む)の6か月後の同じ日以降のレース
//     (例: 前走 4/20 → 10/20 以降。月末は短い月に合わせる)なら、**総合点(軸指数・相手指数)から直接**引く。どの要素の点も変えない。
//     **全レース共通**の値だけ(管理画面「評価点の既定値」。重賞・コースごとには持たない = GLOBAL_ADJUST_KEYS)。初出走の馬には掛けない。印 lo は 1/0
//   - 中央騎手(jra_jockey。2026-11-03 ユーザー要望・仕様確認済み): 騎手の点に足す。地方のレース(競馬場が中央10場〈JRA_TRACKS〉以外)で、
//     今回の騎手が中央所属。所属の情報は無いため、直前の12か月(今回の月は含まない。月ごとに数える)の騎乗で、中央10場の騎乗が地方の騎乗より
//     多い騎手を中央所属とみなす(ctx.jockeyHomeOf)。重賞・コースごとに自動で選ぶ(下限10。public/pace-search.js の ADJUST_MIN_BY_KEY)。印 cr は 1/0
//   - 地元騎手(home_jockey。2026-11-03 ユーザー要望・仕様確認済み): 騎手の点に足す。地方のレースで、同じ12か月に今回の競馬場で行われた
//     レース(集計用キャッシュにあるもの)が HOME_MIN_RACES(10)以上あり、今回の騎手がその HOME_MIN_SHARE(10%)を超える割合のレースに乗った
//     (その競馬場の所属とみなす。盛岡と水沢・南関東の4場など複数の競馬場もありうる。ユーザー確認済み)。中央騎手に当たる騎手は中央騎手を優先(両方は掛けない)。
//     同日の最初の案「一番多く乗った競馬場」は、取り込みの少ない競馬場の騎手を誤った(金沢の吉原寛人が、取り込みの多い大井の所属になった)。
//     下限5。印 ch は 1/0。中央騎手・地元騎手のどちらでもない騎手は加点なし
//   いずれもその要素のデータがある馬だけ(データ無しの点の馬には掛けない)。値は偏差値の点。重賞・コースごとに自動で選ぶか管理者が入力し、
//   無ければ管理画面の既定値(_lib/pace-settings.js)。どれを使うかは _lib/pace-score.js の getPaceWeights(adjust)
//   2026-11-04: 初距離・初競馬場の減点をやめた(ユーザー判断。RETIRED_ADJUST_KEYS。docs/design/screens.md「初距離・初競馬場の減点をやめた」)。
//   南関東・中央の8月以降の試算で、減点を受けた馬は合計の順位から見た期待より3着内が 南関東1.24倍・中央1.07倍多く(低く見すぎ)、
//   やめると 1.11倍・1.00倍。◎の3着内は 南関東 62.1% → 63.2%・中央 54.4% → 55.2%。保存済みの採点の adj の並びを変えないため
//   キーは残し、値はいつも0(設定・重賞・コースに値が残っていても掛けない)。印 fd・ft は採点にそのまま残す
export const ADJUST_KEYS = ["first_distance", "first_track", "same_jockey", "prev_board", "prev_win", "layoff", "jra_jockey", "home_jockey"];
export const RETIRED_ADJUST_KEYS = ["first_distance", "first_track"];
export const DEFAULT_ADJUST = { first_distance: 0, first_track: 0, same_jockey: 5, prev_board: 5, prev_win: 10, layoff: 5, jra_jockey: 10, home_jockey: 5 };
// 全レース共通の評価点(重賞・コースごとの評価点には持たない。設定の既定値だけ使う)
export const GLOBAL_ADJUST_KEYS = ["layoff"];
const ADJUST_LABEL = { first_distance: "初距離", first_track: "初競馬場", same_jockey: "継続騎乗", prev_board: "前年掲示板", prev_win: "前年1着", layoff: "間隔", jra_jockey: "中央騎手", home_jockey: "地元騎手" };
// 中央所属・地元(一番多く乗る競馬場)とみなすのに数える騎乗の期間(か月。今回の月の前の月から)
const JRA_JOCKEY_MONTHS = 12;
// 地元騎手: その競馬場のレースのこの割合を超えて乗れば地元(その競馬場のレースが HOME_MIN_RACES 以上あるときだけ)
const HOME_MIN_SHARE = 0.1;
const HOME_MIN_RACES = 10;
const monthIndexOf = (iso) => {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})/);
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
};
// 地方のレースか(中央10場以外。競馬場が無ければ false)
export function isLocalRace(race) {
  const t = String(race?.track || "").trim();
  return Boolean(t) && !JRA_TRACKS.includes(t);
}
const LAYOFF_MONTHS = 6;

// "YYYY-MM-DD" の months か月後の同じ日(無い日は月末)
export function addMonthsIso(iso, months) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const total = Number(m[1]) * 12 + Number(m[2]) - 1 + months;
  const y = Math.floor(total / 12), mo = total % 12;
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const d = Math.min(Number(m[3]), last);
  return `${y}-${String(mo + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// 総合点から直接足し引きする評価点(間隔)。flags: { lo }、adjust: 評価点。戻り値 { value(足す点。減点は負), note }
export function totalAdjustOf(flags, adjust) {
  const v = Number(adjust?.layoff) || 0;
  if (!flags?.lo || !v) return { value: 0, note: "" };
  return { value: -v, note: `${ADJUST_LABEL.layoff}−${v}` };
}

// 展開に有利な脚質か(ハイ=差し・追込、スロー=逃げ・先行。ミドル・脚質不明は false)
export function isFavoredStyle(paceType, style) {
  if (paceType === "high") return style === "差し" || style === "追込";
  if (paceType === "slow") return style === "逃げ" || style === "先行";
  return false;
}

// 有利な脚質を必ず上にし、組の中は速い順に並べる。list の各要素に fav(有利か)と t(小さいほど速い)。
// 戻り値は各要素に rank と v(大きいほど良い。偏差値の元の値)を付けたもの。v は「速さの偏差値 + 有利なら速さの幅より大きい底上げ」で、
// 有利な組の最下位が有利でない組の最上位より必ず上になる
export function paceFavoredRank(list) {
  if (!list.length) return [];
  const dev = deviations(list.map((x) => -x.t));
  const lift = Math.max(...dev) - Math.min(...dev) + 1;
  const withV = list.map((x, i) => ({ ...x, v: dev[i] + (x.fav ? lift : 0) }));
  return rankBy(withV, (x) => -x.v);
}

// 1頭の要素の点に評価点を掛ける。factors: { f: { score, missing, value, ... } }、flags: { fd, ft, cj, pb, pw, cr, ch }(0/1)、
// adjust: { first_distance, …, prev_win }(足りない項目は0)。戻り値は新しい factors(pace・time・jockey・course だけ作り直す)
export function applyAdjust(factors, flags, adjust) {
  if (!adjust || !flags) return factors;
  const out = { ...factors };
  const mod = (f, parts) => {
    const x = factors[f];
    if (!x || x.missing) return;
    let d = 0;
    const notes = [];
    for (const [k, sign, on] of parts) {
      const v = Number(adjust[k]) || 0;
      if (!on || !v) continue;
      d += sign * v;
      notes.push(`${ADJUST_LABEL[k]}${sign > 0 ? "+" : "−"}${v}`);
    }
    if (d) out[f] = { ...x, score: x.score + d, value: `${x.value || ""} ${notes.join(" ")}`.trim() };
  };
  // 初距離・初競馬場(タイムの点から引いていた)は 2026-11-04 にやめた(RETIRED_ADJUST_KEYS)
  mod("jockey", [["same_jockey", 1, flags.cj], ["jra_jockey", 1, flags.cr], ["home_jockey", 1, flags.ch]]);
  mod("course", [["prev_board", 1, flags.pb], ["prev_win", 1, flags.pw]]);
  return out;
}

// 値(大きいほど良い)の配列 → 偏差値の配列。全員同じ・1頭だけなら50
function deviations(vals) {
  const n = vals.length;
  if (!n) return [];
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / n);
  return vals.map((v) => (sd > 1e-9 ? 50 + (10 * (v - mean)) / sd : 50));
}
// 過去の結果の物差し(2026-11-07): 値の配列 → { mean, sd, n }(2つ未満なら null)。scoreOn: 物差しでの偏差値(物差しが無い・ばらつき0なら50)
function rulerOf(vals) {
  if (vals.length < 2) return null;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length);
  return { mean, sd, n: vals.length };
}
function scoreOn(ruler, v) {
  return ruler && ruler.sd > 1e-9 ? 50 + (10 * (v - ruler.mean)) / ruler.sd : 50;
}
const NUMBER_MIN_RIDES = 20;
const TIME_RULER_MIN_GRADED = 5; // 補正タイムの物差し: 重賞の過去の年(同じコース)の数
const TIME_RULER_MIN_RACES = 10; // 補正タイムの物差し: 同コースの過去のレースの数
const PACE_LABEL = { high: "ハイ", middle: "ミドル", slow: "スロー" };
// 同コースの合計 → 組("n" = 未出走。−2以下〜+3以上に丸める)。夜間の物差し(_lib/course-history.js)と同じ規則
export function courseSumGroupOf(ran, sum) {
  if (!ran) return "n";
  return String(Math.max(-2, Math.min(3, sum)));
}
const JOCKEY_PRIOR_RIDES = 10;
// 騎手の点の「格」の割合(2026-12-05 ユーザー要望・仕様確認済み。docs/design/screens.md「騎手の点(格と腕)」)。
// 騎手の点 = 格の偏差値 × a + 腕の偏差値 × (1 − a)。格 = 3着内率(騎乗が少ないほど平均に寄せる)、腕 = 人気から見込む3着内率との差。
// a は夜間の計算(public/pace-search.js)が重賞・コース・標準ごとに JOCKEY_MIX_VALUES から選び、比率の行の detail.jockey_mix に持つ。
// 無ければ DEFAULT_JOCKEY_MIX(試算: 全17,699レースで ◎の複勝 50.3%〈a=0〉→ 53.0%〈0.5〉→ 54.7%〈1〉、回収率はほぼ同じ)
export const DEFAULT_JOCKEY_MIX = 0.5;
export const JOCKEY_MIX_VALUES = [0, 0.25, 0.5, 0.75, 1];
export function normalizeJockeyMix(v) {
  const x = Number(v);
  return v != null && v !== "" && Number.isFinite(x) && x >= 0 && x <= 1 ? x : DEFAULT_JOCKEY_MIX;
}
const NEAR_DISTANCE = 200;
const NUMBER_GROUP_SIZE = 3;

// 馬番 → 馬番帯(1-3 → 1, 4-6 → 2, … 16-18 → 6)
export function numberGroupOf(hn) {
  return Math.ceil(Number(hn) / NUMBER_GROUP_SIZE);
}
const numberGroupLabel = (g) => `${(g - 1) * NUMBER_GROUP_SIZE + 1}-${g * NUMBER_GROUP_SIZE}番`;

export function predictPace(styles, fieldSize) {
  let nige = 0, senko = 0;
  for (const s of styles) {
    if (s === "逃げ") nige++;
    else if (s === "先行") senko++;
  }
  const front = nige + senko;
  return nige >= 2 || front >= fieldSize / 2 ? "high" : nige <= 1 && front <= fieldSize / 4 ? "slow" : "middle";
}

// 小さい順に並べて同値同順位
export function rankBy(list, valueOf) {
  const sorted = [...list].sort((a, b) => valueOf(a) - valueOf(b));
  let rank = 0;
  return sorted.map((x, i) => {
    if (i === 0 || valueOf(x) !== valueOf(sorted[i - 1])) rank = i + 1;
    return { ...x, rank };
  });
}

// ---- 共通の下ごしらえ(集計用キャッシュ・勝ちタイムのキャッシュから。同じ配列なら使い回す) ----

const contextCache = new WeakMap(); // lineups 配列 -> { raceTimes, ctx }

function newCounts() {
  return { rides: 0, first: 0, show: 0 };
}
// 騎手の騎乗(2026-11-20〜): 人気のある騎乗だけ別に数える。pr: 人気のある騎乗、ps: そのうち3着内、ex: その人気から見込む3着内率の合計
function addJockeyRide(m, k, pos, ex) {
  addRide(m, k, pos);
  if (ex == null) return;
  const c = m.get(k);
  c.pr = (c.pr || 0) + 1;
  c.ex = (c.ex || 0) + ex;
  if (pos >= 1 && pos <= 3) c.ps = (c.ps || 0) + 1;
}
// 人気から見込む3着内率(2026-11-20): 中央・地方 × 単勝人気ごとの、全レース(全期間)の3着内率。騎乗が POP_MIN_RIDES 未満の人気は null
const POP_MIN_RIDES = 30;
function buildPopShowRates(lineups) {
  const n = [new Map(), new Map()], sh = [new Map(), new Map()];
  const S = LINEUP_STRIDE;
  for (const r of lineups) {
    const flat = r.flat;
    if (!flat) continue;
    const j = JRA_TRACKS.includes(String(r.track || "").trim()) ? 1 : 0;
    for (let i = 0; i < flat.length; i += S) {
      const pop = flat[i + 7];
      if (!(pop > 0)) continue;
      n[j].set(pop, (n[j].get(pop) || 0) + 1);
      if (flat[i + 2] >= 1 && flat[i + 2] <= 3) sh[j].set(pop, (sh[j].get(pop) || 0) + 1);
    }
  }
  const rates = [new Map(), new Map()];
  for (const j of [0, 1]) for (const [pop, c] of n[j]) if (c >= POP_MIN_RIDES) rates[j].set(pop, (sh[j].get(pop) || 0) / c);
  return rates;
}
function addRide(m, k, pos) {
  let c = m.get(k);
  if (!c) m.set(k, (c = newCounts()));
  c.rides++;
  if (pos === 1) c.first++;
  if (pos >= 1 && pos <= 3) c.show++;
}

// 芝ダ障・距離ごとの勝ちタイム(補正値と平均)を出す関数 courseOf(芝ダ, 距離) → { offsets, avg, trends } を作る(距離ごとに1回だけ計算)。
// 総合推奨馬(createFactorContext)と補正タイム順位(horse-best。2026-10-16)で共用。raceTimes: getRaceTimes()
export function makeCourseOf(raceTimes) {
  const timesByCourse = new Map();
  for (const t of raceTimes) {
    const k = `${t.course_type}|${Number(t.distance)}`;
    if (!timesByCourse.has(k)) timesByCourse.set(k, []);
    timesByCourse.get(k).push(t);
  }
  const courseInfo = new Map();
  return (ct, d) => {
    const k = `${ct}|${Number(d)}`;
    let v = courseInfo.get(k);
    if (!v) {
      const trends = buildTrackTrends(timesByCourse.get(k) || [], { courseType: ct, distance: d });
      const ov = trends.overall;
      const avg = ov["良"].n >= TREND_MIN_RACES ? ov["良"].avg : ov.all.n >= TREND_MIN_RACES ? ov.all.avg : null;
      v = { offsets: trackTimeOffsets(trends), avg, trends };
      courseInfo.set(k, v);
    }
    return v;
  };
}

// lineups: getRaceLineups()、raceTimes: getRaceTimes()、aliasMap: 騎手名エイリアス(loadJockeyAliasMap 等)。
// 3つとも同じもの(使い回し中の同じ配列・Map)なら、前回の下ごしらえを使う(CPU時間対策)
// nar(2026-12-28): 地方の重賞の格(_lib/nar-grades.js の narGradesContext・loadNarGrades の戻り値 { rows, levels })| null。
// 地方の重賞のレースはオープン・格の段を一覧と段で当てる(予想人気・仮想着順のクラス)。
// 中央・海外のオープンの中の格の段も、管理画面「重賞の格付け」で直した段に合わせる(2026-12-29。nar.jra・nar.ovs。remapOpenStep)
export function createFactorContext(lineups, raceTimes, aliasMap, nar = null) {
  const hit = contextCache.get(lineups);
  if (hit && hit.raceTimes === raceTimes && hit.aliasMap === aliasMap && hit.nar === nar) return hit.ctx;
  const narStepOf = (race) => narOpenStepOf(race, nar);
  const remapOg = (track, og) => remapOpenStep(track, og, nar);
  // 条件戦の段(2026-12-30。_lib/class-levels.js の対照表)。分からない・重賞は null
  const condLevelOf = (race) => { const k = nar?.cond ? condKeyOf(race) : null; return k ? nar.cond[k] ?? null : null; };
  // 過去の走(flatById の値)の段。必要な走だけ読み取り、覚えておく(全レースで先に読むと CPU時間がかかる)
  const condLevelOfRun = (info) => {
    if (!info || !nar?.cond) return null;
    if (info.lv !== undefined) return info.lv;
    if (info.ng) return (info.lv = null);
    if (JRA_TRACKS.includes(String(info.track || "").trim())) return (info.lv = info.cls && info.cls !== "open" ? nar.cond[`jra:${info.cls}`] ?? null : null);
    return (info.lv = condLevelOf({ track: info.track, course_type: info.course_type, race_name: info.nm, class_flags: info.cf }));
  };
  const jockeyKeyOf = (name) => jockeyAliasKeyOf(applyJockeyAliasMap(aliasMap, name));

  // 2026-10-14 CPU時間対策: lineup を展開せず、集計用キャッシュの平らな配列(flat。LINEUP_STRIDE ずつ)のまま数える。
  // 騎手は範囲ごとの辞書(dict)の番号なので、辞書ごとに騎手キーの配列を1回だけ作る。
  const jockeyKey = new Map(); // 生の騎手名 -> キー
  const keyOf = (name) => {
    if (!name) return "";
    let k = jockeyKey.get(name);
    if (k === undefined) jockeyKey.set(name, (k = jockeyKeyOf(name)));
    return k;
  };
  const dictKeys = new Map(); // dict 配列 -> 騎手キーの配列
  const keysOfDict = (dict) => {
    let a = dictKeys.get(dict);
    if (!a) dictKeys.set(dict, (a = dict.map(keyOf)));
    return a;
  };
  // 週目(2026-10-15): 競馬場ごとの開催日(日の通し番号。昇順)と、各開催日の開幕日。前の開催日から MEETING_GAP_DAYS 未満なら同じ開催
  const daysByTrack = new Map(); // 競馬場 -> { days: [...], starts: [...] }
  {
    const sets = new Map();
    for (const r of lineups) {
      if (!r.track || !r.race_date) continue;
      if (!sets.has(r.track)) sets.set(r.track, new Set());
      sets.get(r.track).add(dayNumOf(r.race_date));
    }
    for (const [t, set] of sets) {
      const days = [...set].filter(Number.isFinite).sort((a, b) => a - b);
      const starts = [];
      days.forEach((d, i) => starts.push(i > 0 && d - days[i - 1] < MEETING_GAP_DAYS ? starts[i - 1] : d));
      daysByTrack.set(t, { days, starts });
    }
  }
  const weekMemo = new Map();
  // 競馬場・日付 → 週の帯(1〜4)。結果の無い今後の日付は、その前の開催日から続いていればその開催の週
  const weekBandOf = (track, iso) => {
    const mk = `${track}|${iso}`;
    let v = weekMemo.get(mk);
    if (v !== undefined) return v;
    const d = dayNumOf(iso);
    const t = daysByTrack.get(track);
    let start = d;
    if (t && Number.isFinite(d)) {
      let lo = 0, hi = t.days.length - 1, j = -1; // 最後の「d 以下」の開催日
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (t.days[mid] <= d) { j = mid; lo = mid + 1; } else hi = mid - 1; }
      if (j >= 0 && (t.days[j] === d || d - t.days[j] < MEETING_GAP_DAYS)) start = t.starts[j];
    }
    v = Number.isFinite(d) ? weekBandFrom(start, d) : 0;
    weekMemo.set(mk, v);
    return v;
  };
  const popRates = buildPopShowRates(lineups);
  // 単勝人気 → 見込む3着内率(人気が無い・騎乗が少ない人気は null)。jra: 中央10場のレースか
  const expectedShowOf = (jra, pop) => (pop > 0 ? popRates[jra ? 1 : 0].get(pop) ?? null : null);
  const fieldSizeByRace = new Map();
  const byTrackCt = new Map(); // "競馬場|芝ダ障" -> [{ race_date, distance, flat, jk, week }]
  const flatById = new Map(); // レースID -> { race_date, flat }(重賞の過去の年の帯の成績用。2026-11-07)
  for (const r of lineups) {
    if (!r.flat) continue;
    fieldSizeByRace.set(Number(r.id), r.size);
    // win・cond(2026-11-07): 勝ちタイム(秒)と馬場。補正タイムの物差し用
    const win = Number(r.win_time) > 0 ? Number(r.win_time) : null;
    // cls(2026-12-07): クラス(raceClassOf。予想人気の昇級・降級の材料。_lib/popularity.js)。og(2026-12-24): オープンの中の格の段(OP 0〜G1 4)
    const ns = nar && r.race_name ? narStepOf(r) : null; // 地方の重賞(2026-12-28)
    flatById.set(Number(r.id), { race_date: String(r.race_date), flat: r.flat, track: r.track, course_type: r.course_type, distance: Number(r.distance), win, cond: r.track_condition, cls: ns != null ? "open" : r.race_class ?? null, fo: r.filly ? 1 : 0, og: ns != null ? ns : remapOg(r.track, r.og ?? null),
      ng: ns != null ? 1 : 0, nm: r.race_name ?? null, cf: r.class_flags ?? null }); // ng: 地方の重賞、nm・cf: 地方のレース名・条件(2026-12-30。条件戦の段)
    const g = `${r.track}|${r.course_type}`;
    if (!byTrackCt.has(g)) byTrackCt.set(g, []);
    byTrackCt.get(g).push({ race_date: String(r.race_date), distance: Number(r.distance), flat: r.flat, jk: keysOfDict(r.dict), week: weekBandOf(r.track, String(r.race_date)), win, cond: r.track_condition, jra: JRA_TRACKS.includes(String(r.track || "").trim()) });
  }
  // 全競馬場の成績(全期間)。同コース・同場に記録が無いときの最後の補いにしか使わないため、初めて必要になったときに
  // 種類ごとに数える(2026-10-14: 4種類まとめて数えると本番の6.3万騎乗で約14ミリ秒かかったため、要る種類だけにした)。
  //   numberAllByCt / sexAllByCt / weightAllByCt: 芝ダ障 -> Map(馬番帯 / 性齢コード / 体重帯 -> counts)、jockeyAll: 騎手キー -> counts
  //   weekAllByCt(2026-10-15): 芝ダ障 -> Map("週の帯|脚質の組" と "a|脚質の組"〈全部の週〉 -> counts)
  const allCounts = {};
  const allOf = (kind) => {
    if (allCounts[kind]) return allCounts[kind];
    const out = new Map();
    const S = LINEUP_STRIDE;
    for (const r of lineups) {
      const flat = r.flat;
      if (!flat) continue;
      if (kind === "jockeyAll") {
        const jk = keysOfDict(r.dict);
        const jra = JRA_TRACKS.includes(String(r.track || "").trim());
        for (let i = 0; i < flat.length; i += S) {
          const ji = flat[i + 1];
          if (ji >= 0 && jk[ji]) addJockeyRide(out, jk[ji], flat[i + 2], expectedShowOf(jra, flat[i + 7]));
        }
        continue;
      }
      let m = out.get(r.course_type);
      if (!m) out.set(r.course_type, (m = new Map()));
      if (kind === "weekAllByCt") {
        const wk = weekBandOf(r.track, String(r.race_date));
        for (let i = 0; i < flat.length; i += S) {
          const sg = flat[i + 5];
          if (!sg) continue;
          addRide(m, `a|${sg}`, flat[i + 2]);
          if (wk) addRide(m, `${wk}|${sg}`, flat[i + 2]);
        }
        continue;
      }
      for (let i = 0; i < flat.length; i += S) {
        const k = kind === "numberAllByCt" ? (flat[i] > 0 ? numberGroupOf(flat[i]) : 0) : kind === "sexAllByCt" ? flat[i + 3] : flat[i + 4];
        if (k) addRide(m, k, flat[i + 2]);
      }
    }
    return (allCounts[kind] = out);
  };

  // 中央騎手・地元騎手(2026-11-03): 騎手キー -> Map(月の通し番号 -> Map(競馬場 -> 騎乗したレース数))と、
  // 競馬場 -> Map(月の通し番号 -> レース数)。地方のレースで初めて要るときに1回だけ数える
  let ridesByMonth = null, racesByMonth = null;
  const homeMemo = new Map();
  // 今回の月の前の JRA_JOCKEY_MONTHS か月の騎乗から { jra(中央10場の騎乗が地方より多い), homes(地元とみなす地方の競馬場の Set) }。
  // 地元 = その競馬場のレースが HOME_MIN_RACES 以上あり、その HOME_MIN_SHARE を超える割合のレースに乗った(複数の競馬場もありうる)
  const jockeyHomeOf = (jk, iso) => {
    const mi = monthIndexOf(iso);
    if (!jk || mi == null) return { jra: false, homes: new Set() };
    const mk = `${jk}|${mi}`;
    let v = homeMemo.get(mk);
    if (v !== undefined) return v;
    if (!ridesByMonth) {
      ridesByMonth = new Map();
      racesByMonth = new Map();
      const S = LINEUP_STRIDE;
      for (const r of lineups) {
        const flat = r.flat, m = monthIndexOf(r.race_date), t = String(r.track || "").trim();
        if (!flat || m == null || !t) continue;
        let rm = racesByMonth.get(t);
        if (!rm) racesByMonth.set(t, (rm = new Map()));
        rm.set(m, (rm.get(m) || 0) + 1);
        const jks = keysOfDict(r.dict);
        const seen = new Set(); // 同じレースの同じ騎手は1回(騎手名の表記ゆれで2頭に出ることがあっても)
        for (let i = 0; i < flat.length; i += S) {
          const k = flat[i + 1] >= 0 ? jks[flat[i + 1]] : "";
          if (!k || seen.has(k)) continue;
          seen.add(k);
          let byM = ridesByMonth.get(k);
          if (!byM) ridesByMonth.set(k, (byM = new Map()));
          let c = byM.get(m);
          if (!c) byM.set(m, (c = new Map()));
          c.set(t, (c.get(t) || 0) + 1);
        }
      }
    }
    const sumMonths = (byM, f) => { if (byM) for (let m = mi - JRA_JOCKEY_MONTHS; m < mi; m++) { const c = byM.get(m); if (c) f(c); } };
    const byTrack = new Map();
    sumMonths(ridesByMonth.get(jk), (c) => { for (const [t, n] of c) byTrack.set(t, (byTrack.get(t) || 0) + n); });
    let jra = 0, local = 0;
    const homes = new Set();
    for (const [t, n] of byTrack) {
      if (JRA_TRACKS.includes(t)) { jra += n; continue; }
      local += n;
      let held = 0;
      sumMonths(racesByMonth.get(t), (c) => { held += c; });
      if (held >= HOME_MIN_RACES && n / held > HOME_MIN_SHARE) homes.add(t);
    }
    v = { jra: jra > local, homes };
    homeMemo.set(mk, v);
    return v;
  };

  // 芝ダ障・距離ごとの勝ちタイム(補正値と平均)
  const courseOf = makeCourseOf(raceTimes);

  const ctx = { fieldSizeByRace, byTrackCt, flatById, allOf, keyOf, courseOf, weekBandOf, jockeyHomeOf, expectedShowOf, narStepOf, remapOg, condLevelOf, condLevelOfRun };
  contextCache.set(lineups, { raceTimes, aliasMap, nar, ctx });
  return ctx;
}

// ---- 1レース分の採点 ----

const fmtSec = (sec) => {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return m ? `${m}:${s.toFixed(1).padStart(4, "0")}` : s.toFixed(1);
};
const pct = (v) => `${(v * 100).toFixed(1)}%`;
const TIER_LABEL = { 1: "", 2: "±200m換算", 3: "距離換算", 4: "芝ダ換算" };
const SCOPE_LABEL = { graded: "同重賞", course: "同コース", track: "同場", all: "全場" };
// 馬番帯・性齢・体重帯の点(2026-11-07 ユーザー要望・仕様確認済み。docs/design/screens.md「帯の要素の点(過去の成績の組の偏差値)」):
// 過去の成績の組(帯)ごとの複勝率で物差し(組どうしの平均・標準偏差。組を同じ重さで)を作り、今回の馬は自分の組の複勝率を
// その物差しで偏差値にした点を受け取る。今回の出走馬の顔ぶれで点は変わらない(組が2つなら 60 / 40)。以前は今回の出走馬の中で
// 偏差値にしており、10頭中1頭だけ違う組の馬は複勝率の差が2ポイントでも80(または20)になった
// (11/7 京王杯2歳S のアテナブレイブ: 東京芝1400 の2歳 牝21.6%・牡19.2% で性齢80。京王杯2歳S だけなら牝13.3%・牡21.3%)。
//   物差しの段: 重賞のレースはその重賞の過去の年(最大10年。opts.gradedPastIds)で、組が2つ以上 GRADED_GROUP_MIN_RIDES 騎乗あれば使う。
//     重賞でない・足りなければ 同コース → 同場 → 全場(組が2つ以上 NUMBER_MIN_RIDES 騎乗ある最初の段)。物差しの組は騎乗が足りる組だけ
//   組の複勝率: 重賞の段では、その重賞の成績に同コース等の複勝率を GRADED_PRIOR_RIDES 騎乗分混ぜる(重賞で走っていない組は同コース等)。
//     それ以外の段では、組ごとに 同コース → 同場 → 全場(騎乗が NUMBER_MIN_RIDES 未満なら次の段。以前と同じ)
//   帯の値が分からない・成績が無い馬はデータ無し(設定の点)
// 試算(mirror。重賞619レース): 性齢の AUC 以前 0.559、今回の方式で重賞を使わない 0.556、重賞を使う(混ぜる5騎乗)0.542(20騎乗 0.550)。
//   重賞以外の600レースは以前とほぼ同じ(0.543 → 0.544)
const GRADED_GROUP_MIN_RIDES = 5;
const GRADED_PRIOR_RIDES = 5;
const BAND_NEUTRAL_SCORE = 50; // 物差しの組の複勝率が全部同じとき

// 走の段(1〜4。対象外は 0)
function tierOf(run, race) {
  if (run.course_type === race.course_type) {
    const diff = Math.abs(Number(run.distance) - Number(race.distance));
    // 2026-10-16: 今回と同じ競馬場の ±200m の走も1段目(同じ距離と同じ扱い。ユーザー要望・仕様確認済み)
    if (diff > 0 && diff <= NEAR_DISTANCE && run.track === race.track) return 1;
    return diff === 0 ? 1 : diff <= NEAR_DISTANCE ? 2 : 3;
  }
  const flat = (ct) => ct === "芝" || ct === "ダート";
  return flat(run.course_type) && flat(race.course_type) ? 4 : 0;
}

// 走のタイムを今回の競馬場・良馬場・芝ダ・距離に換算する
// distanceRatios: 同じ馬の組から出した距離の比(_lib/distance-ratios.js の getDistanceRatios。無ければ null)
// ctx は courseOf だけ使う(補正タイム順位〈horse-best〉は { courseOf: makeCourseOf(raceTimes) } を渡す。2026-10-16 から export)
// 2026-11-04: 換算の組み合わせ(換算元のコース → 今回のコース)ごとの偏りを差し引く(distanceRatios.pairBias。_lib/distance-ratios.js の
// pairBiasOf。同じ馬が両方を走った組から夜間に測る。20組未満の組み合わせ・同じコースは0)。偏りを測るときは pairBias の無い Map を渡す
export function convertTime(ctx, sec, run, race, distanceRatios = null) {
  return convertTimeRaw(ctx, sec, run, race, distanceRatios) - pairBiasOf(distanceRatios, run, race);
}

function convertTimeRaw(ctx, sec, run, race, distanceRatios) {
  const src = ctx.courseOf(run.course_type, run.distance);
  const off = (m, k) => (k != null && m.get(k) != null ? m.get(k) : 0);
  // 同じ競馬場・同じ芝ダで距離だけ違う走(2026-10-16): その競馬場の中の距離の比で換算する(全場の比は競馬場の混ざり方で偏るため)。
  // 比は「同じ馬の組の比(20組以上)」→「勝ちタイムの平均の比と距離の比の平均」。競馬場の補正は要らない(同じ競馬場)。比が出せなければ下の全場の比
  // 2026-10-18(ユーザー確認済み): 同じ馬の組の比が無いときは、その競馬場の勝ちタイムの平均の比だけ(距離の比と平均しない。下の全場も同じ)。
  // 過去1年の中央3,098レースの試算で、補正タイム1位の3着内率が 38.7% → 44.9%(docs/design/screens.md「距離の換算の比の見直し」)
  if (run.track === race.track && run.course_type === race.course_type && Number(run.distance) !== Number(race.distance)) {
    const ratio = pairDistanceRatioOf(distanceRatios, race.track, race.course_type, run.distance, race.distance)
      ?? sameTrackDistanceRatio(src.trends, ctx.courseOf(race.course_type, race.distance).trends, race.track);
    if (ratio) return (sec - (condOffOf(src.offsets, run.track, normalizeTrackConditionText(run.track_condition)) ?? 0)) * ratio;
  }
  // 馬場の補正は走った競馬場ごと(レースが十分あれば)→ 競馬場の差を除いた全場の値(2026-10-16。_lib/track-trends.js の condOffOf)
  let base = sec - off(src.offsets.trackOff, run.track) - (condOffOf(src.offsets, run.track, normalizeTrackConditionText(run.track_condition)) ?? 0);
  const tgt = ctx.courseOf(race.course_type, race.distance);
  if (run.course_type !== race.course_type || Number(run.distance) !== Number(race.distance)) {
    // 全場の勝ちタイムの平均の比(無ければ距離の比)。2026-10-16〜10-18 は距離の比との平均にしていたが、比が小さくなり
    // 短い距離の走の換算が速く・長い距離の走の換算が遅く出すぎた(マイル中心の馬が距離延長で上位に来る)ため戻した(上の注記)
    const timeRatio = src.avg && tgt.avg ? tgt.avg / src.avg : null;
    base *= timeRatio ?? Number(race.distance) / Number(run.distance);
  }
  return base + off(tgt.offsets.trackOff, race.track);
}

// race: { id, race_date, track, course_type, distance }
// runners: [{ key, horse_number, jockey, sex_age, weight_carried }](key は馬の名寄せキー。runsByHorse のキーと同じ。weight_carried は今回の斤量〈2026-10-15〉)
// runsByHorse: Map(key -> [{ race_id, race_date, race_number, status, finish_position, corner_positions, time_text, final_furlong_time,
//   body_weight, track, course_type, distance, track_condition }])(日付はここで「このレースより前」に絞る)
// 戻り値: { pace_type, counts: { nige, senko, unknown, n }, factors: { pace|number|jockey|time: Map(key -> {score, rank, value, missing}) } }
// opts.missingScore: データの無い馬の点(偏差値。設定 getPaceScoreSettings の missing_score。省略時は既定40)
// opts.adjust: 評価点 { first_distance, …, prev_win }(null なら掛けない。過去の採点〈比率の計算の材料〉は掛けずに flags を渡す)
// opts.prevRaceId: 前年の同じ重賞のレースID(重賞でなければ・前年が無ければ null)
// 戻り値の flags: Map(key -> { fd, ft, cj, pb, pw, po, lo, cr, ch })(評価点の印。その要素のデータがある馬だけ 1〈po は ±1〉。runsByHorse の各走に jockey が要る)
// 戻り値の totalAdjust: Map(key -> { value, note })(総合点へ直接足す点。間隔。adjust があるときだけ)
// opts.weightSecPerKg: 斤量1kgあたりの補正の秒数(設定 getPaceScoreSettings の weight_sec_per_kg。省略時は既定0.1)。runsByHorse の各走に weight_carried が要る
// opts.distanceRatios: 同じ馬の組から出した距離の比(2026-10-16。_lib/distance-ratios.js の getDistanceRatios。省略可)
// opts.gradedPastIds: 重賞のレースなら、その重賞の過去の年のレースID(最大10年。2026-11-07。帯の要素の元の成績。そのレースより前の年だけ数える)
// opts.courseHistory: 夜間に数えた展開・同コースの物差し(2026-11-07。_lib/course-history.js の getCourseHistory。無ければ以前の方式)
// opts.transfer(2026-12-30): 前走が中央の馬の加点(_lib/jra-transfer.js の transferOf。地方の級のあるレース等だけ)。戻り値の totalAdjust は
//   { value(軸指数へ足す点), partner_value(相手指数へ足す点), note }、transfers: Map(key -> { prev: 前走の中央の格, axis, partner })
// opts.courseBias(2026-12-25): このレースのコースの傾向(_lib/course-bias.js の courseBiasOf)。当てはまる馬の totalAdjust に足す
export function computeRaceFactors(ctx, race, runners, runsByHorse, { missingScore = DEFAULT_MISSING_SCORE, adjust = null, prevRaceId = null, gradedPastIds = null, weightSecPerKg = DEFAULT_WEIGHT_SEC_PER_KG, distanceRatios = null, courseHistory = null, jockeyMix = DEFAULT_JOCKEY_MIX, courseBias = null, transfer = null } = {}) {
  const date = String(race.race_date);
  const n = runners.length;
  const localRace = isLocalRace(race);

  // 戦績: 脚質・タイム・上がり
  const styles = [];
  const horses = runners.map((h) => {
    const runs = (runsByHorse.get(h.key) || [])
      .filter((x) => String(x.race_date) < date)
      .sort((a, b) => String(b.race_date).localeCompare(String(a.race_date)) || b.race_number - a.race_number);
    const last = runs.find((x) => x.status !== "scratched" && x.status !== "excluded");
    styles.push(last ? runningStyleOf(last.corner_positions, ctx.fieldSizeByRace.get(Number(last.race_id))) : null);
    // 展開の脚質(2026-10-15): 取消・除外・中止を除き、通過順のある一番新しい走の最初のコーナー
    const posRun = runs.find((x) => x.status !== "scratched" && x.status !== "excluded" && x.status !== "stopped" && firstCornerPosition(x.corner_positions));
    const paceStyle = posRun ? runningStyleOf(posRun.corner_positions, ctx.fieldSizeByRace.get(Number(posRun.race_id))) : null;
    // 近走の位置取り(2026-12-22。レースシミュレーションの序盤の隊列): 完走した近走3回の最初の角の位置の平均(0 = 先頭・1 = 最後方)
    const posRuns = runs.filter((x) => x.status === "finished" && firstCornerPosition(x.corner_positions) && ctx.fieldSizeByRace.get(Number(x.race_id)) > 1).slice(0, POS_RATIO_RUNS);
    const posRatio = posRuns.length
      ? posRuns.reduce((a, x) => a + (firstCornerPosition(x.corner_positions) - 1) / (ctx.fieldSizeByRace.get(Number(x.race_id)) - 1), 0) / posRuns.length
      : null;
    // 間隔の評価点(2026-10-15): 前走(中止を含む)の6か月後の同じ日以降
    const layoffFrom = last ? addMonthsIso(last.race_date, LAYOFF_MONTHS) : null;
    const layoff = Boolean(layoffFrom && layoffFrom <= date);
    let time = null, timeTier = 9, timeRun = null, timeKgAdj = 0, timeUsed = 0, timeTotal = 0, timeMix = null, l3 = null, l3Tier = 9;
    const timeCands = []; // 補正タイムの候補の走 { tier, c(換算後), x, kgAdj, date }
    // 前走の馬体重(体重のある一番新しい走)と、同コースの掲示板(5着以内)の数
    const weightRun = runs.find((x) => x.status !== "scratched" && x.status !== "excluded" && Number(x.body_weight) > 0);
    let boardIn = 0, boardOut = 0;
    // 評価点の印(2026-10-14): 同じ芝ダ障・距離 / 同じ競馬場・芝ダ障を完走したか、今回の騎手が乗ったことがあるか
    let ranDistance = false, ranTrack = false, rodeBefore = false, prevPos = null;
    const jkNow = ctx.keyOf(h.jockey);
    // 中央騎手・地元騎手(2026-11-03): 地方のレースで、今回の騎手が中央所属か、今回の競馬場に一番多く乗っているか(直前の12か月の騎乗で判定)。
    // 両方に当たれば中央騎手だけ
    const home = localRace && jkNow ? ctx.jockeyHomeOf(jkNow, date) : null;
    const jraJockey = Boolean(home?.jra);
    const homeJockey = Boolean(home && !home.jra && home.homes.has(String(race.track).trim()));
    for (const x of runs) {
      if (jkNow && x.status !== "scratched" && x.status !== "excluded" && x.jockey && ctx.keyOf(x.jockey) === jkNow) rodeBefore = true;
      if (x.status !== "finished") continue;
      if (prevRaceId && Number(x.race_id) === Number(prevRaceId) && Number(x.finish_position) > 0) prevPos = Number(x.finish_position);
      if (x.course_type === race.course_type) {
        if (Number(x.distance) === Number(race.distance)) ranDistance = true;
        if (x.track === race.track) ranTrack = true;
      }
      if (x.track === race.track && x.course_type === race.course_type && Number(x.distance) === Number(race.distance) && Number(x.finish_position) > 0) {
        if (Number(x.finish_position) <= BOARD_POSITION) boardIn++;
        else boardOut++;
      }
      // 海外の走(2026-12-28。管理画面「海外の成績」)は補正タイム・上がりに使わない(競馬場の基準タイムが無く、コース・計時も違う。ユーザー確認済み)
      const tier = isOverseasTrack(x.track) ? 0 : tierOf(x, race);
      if (!tier) continue;
      const sec = timeTextToSeconds(x.time_text);
      if (sec != null) {
        const kgAdj = weightAdjOf(h.weight_carried, x.weight_carried, weightSecPerKg);
        timeCands.push({ tier, c: convertTime(ctx, sec, x, race, distanceRatios) + kgAdj, x, kgAdj, date: String(x.race_date) });
      }
      const f = Number(x.final_furlong_time);
      if (x.final_furlong_time != null && f > 0 && tier <= l3Tier && (tier < l3Tier || f < l3)) { l3 = f; l3Tier = tier; }
    }
    // 補正タイム(2026-10-16 変更。ユーザー要望・仕様確認済み): 直近1年(TIME_RECENT_MONTHS)の走だけ(1年以内に無ければ古い走も)→
    // 一番近い段の走を全部 → 最速と最遅を1走ずつ除いた平均(2走以下はそのまま平均)。以前は一番近い段の最速の1走だった
    // (1年以上前の流れの速いレースの走が1本あるだけで高い点になった)
    // 2026-10-16(ユーザー要望・仕様確認済み): 今回の競馬場で今回の距離を完走したことがない馬(初コース)は、同じ芝ダの過去5走
    // (期間は問わない)をすべて今回の競馬場・距離に換算し、最速と最遅を除いた平均(PAST_RUNS_FOR_NEW_COURSE)。
    // 同じ芝ダの走が無ければ従来の選び方。timeCands は新しい順(runs の順)
    // 2026-11-02(ユーザー要望・仕様確認済み): 今回のコース(同じ競馬場・芝ダ・距離)を走ったことがある馬は、**そのコースの走だけ**を使う
    // (直近1年にあればその中だけ、無ければ古い走も。新しい走ほど重い平均。最速は除かず、3走以上なら最遅だけ除く)。以前(2026-10-16〜)は
    // 同じ距離のほかの競馬場・同じ競馬場の ±200m の走、2026-10-25〜は同じ芝ダの直近2走も混ぜており、同コースの記録があるのに
    // 別の走が強く効いた(JBCレディスクラシック〈金沢ダ1500〉のスカンジナビア: 同コースの1走より、44日前の高知ダ1400 の換算のほうが重かった)。
    // 補正タイム順位(horse-best)も同じ
    const courseRuns = timeCands.filter((c) => isSameCourse(c.x, race));
    const lastRuns = timeCands.filter((c) => c.x.course_type === race.course_type).slice(0, PAST_RUNS_FOR_NEW_COURSE);
    // "same": 同コースの走だけ(2026-11-02)、"last": 初コースの過去5走、"course": 同じ芝ダの走が無い馬の従来の選び方
    // "mix"(2026-11-08): 同コースの走の平均と、同じ芝ダの過去5走の換算の平均を TIME_SAME_COURSE_WEIGHT : 1 で混ぜる
    const sameW = TIME_SAME_COURSE_WEIGHT;
    const sameSel = courseRuns.length ? pickTimeRuns(courseRuns.map((c) => ({ ...c, tier: 1 })), date, { dropFastest: false }) : null;
    const lastSel = lastRuns.length ? pickTimeRuns(lastRuns.map((c) => ({ ...c, tier: 1 })), date, { recent: false }) : null;
    let timeMode, sel;
    if (sameSel && lastSel && Number.isFinite(sameW)) {
      timeMode = "mix";
      sel = { ...sameSel, time: (sameW * sameSel.time + lastSel.time) / (sameW + 1), kgAdj: 0 };
      timeMix = { same: sameSel, last: lastSel, w: sameW };
    } else if (sameSel) { timeMode = "same"; sel = sameSel; }
    else if (lastSel) { timeMode = "last"; sel = lastSel; }
    else { timeMode = "course"; sel = pickTimeRuns(timeCands, date); }
    if (sel) ({ time, tier: timeTier, run: timeRun, kgAdj: timeKgAdj, used: timeUsed, total: timeTotal } = sel);
    return { key: h.key, h, posRatio, time, timeTier, timeRun, l3, l3Tier, bodyWeight: weightRun ? Number(weightRun.body_weight) : null, boardIn, boardOut, ranDistance, ranTrack, rodeBefore, jraJockey, homeJockey, prevPos, paceStyle, layoff, last, timeKgAdj, timeUsed, timeTotal, timeMode, timeMix };
  });
  let nige = 0, senko = 0, unknown = 0;
  for (const s of styles) {
    if (!s) unknown++;
    else if (s === "逃げ") nige++;
    else if (s === "先行") senko++;
  }
  const paceType = predictPace(styles, n);
  // 斤量の補正(2026-10-18): 内訳に「斤量+0.1」のように出すのはやめた(ユーザー要望)。計算は1走ごとに「換算したタイム+その走の
  // 斤量の補正」を作ってから最速・最遅を除いて平均しており正しいが、表示は使った走の補正の平均だったため「斤量を平均している」ように
  // 見え、どの走で何秒補正したかも分からなかった(例: 秋華賞のラベルセーヌ。55kg の走 0 と 53kg の走 +0.2 の平均で +0.1)。
  // 1走ごとの補正は予想登録画面の「補正タイム順位」の表に出ている
  // 何走の平均か(2026-10-16): 「3走平均〈5走中・最速最遅を除く〉」。1走ならその走の芝ダ・距離
  //   1走だけで距離が違えば、その走の芝ダ・距離と「同場換算」(同じ競馬場の ±200m。2026-10-16)か段の名前
  const usedText = (x) => {
    // 同コースの走と過去5走の換算を混ぜた馬(2026-11-08): 「同コース1走1:54.5と過去5走の換算1:51.5を2:1」
    if (x.timeMode === "mix") {
      const m = x.timeMix;
      return `同コース${m.same.used > 1 ? `${m.same.used}走平均` : "1走"}${fmtSec(m.same.time)}と過去${m.last.total}走の換算${fmtSec(m.last.time)}を${m.w}:1`;
    }
    // 初コースの馬(2026-10-16): 「3走平均〈初コース・過去5走を換算・最速最遅を除く〉」
    if (x.timeMode === "last") {
      return `${x.timeUsed > 1 ? `${x.timeUsed}走平均` : "1走"}〈初コース・過去${x.timeTotal}走を換算${x.timeTotal > x.timeUsed ? "・最速最遅を除く" : ""}〉`;
    }
    // 同コースの走(2026-11-02): 最遅だけ除く。「3走平均〈4走中・最遅を除く〉」
    if (x.timeMode === "same" && x.timeTotal > 1) return `${x.timeUsed}走平均${x.timeTotal > x.timeUsed ? `〈${x.timeTotal}走中・最遅を除く〉` : ""}`;
    if (x.timeTotal > 1) return `${x.timeUsed > 1 ? `${x.timeUsed}走平均` : "中央の1走"}${x.timeTotal > x.timeUsed ? `〈${x.timeTotal}走中・最速最遅を除く〉` : ""}`;
    return Number(x.timeRun.distance) !== Number(race.distance) || x.timeRun.course_type !== race.course_type ? `${x.timeRun.course_type}${x.timeRun.distance}m` : "";
  };
  const tierText = (x) => (x.timeMode === "last" ? "" : TIER_LABEL[x.timeTier] || (x.timeTotal === 1 && Number(x.timeRun.distance) !== Number(race.distance) ? "同場換算" : ""));
  const timeText = (x) => {
    const parts = [usedText(x), tierText(x)].filter(Boolean);
    return `補${fmtSec(x.time)}${parts.length ? `(${parts.join("・")})` : ""}`;
  };
  const l3Text = (x) => `上${x.l3.toFixed(1)}${TIER_LABEL[x.l3Tier] ? "(他距離)" : ""}`;

  // 馬番・騎手: 同コース・同場(芝ダ障が同じ)の成績(このレースより前)
  // 騎手は今回乗る騎手だけ数え、平均用に全騎乗の合計を別に数える(2026-10-14 CPU時間対策。結果は同じ)
  const numCourse = new Map(), numTrack = new Map(), jkCourse = new Map(), jkTrack = new Map();
  const sexCourse = new Map(), sexTrack = new Map(), wtCourse = new Map(), wtTrack = new Map();
  // 週目(2026-10-15): 今回の週の帯と、同じ競馬場・芝ダ障の脚質の組ごとの成績(週の帯ごと〈"帯|組"〉/ 全部の週〈組〉)。
  // 2026-11-07: 物差しを作るため、今回の帯だけでなく全部の帯を数える
  const weekBand = ctx.weekBandOf(race.track, date);
  const weekByBand = new Map(), weekAll = new Map();
  const courseWins = []; // 同コースの過去のレース(勝ちタイムのあるもの。補正タイムの物差し。2026-11-07)
  // 騎手(2026-11-07〜): 物差し(騎乗のある騎手全員の値)を作るため全騎手を数える(以前は今回乗る騎手だけ)
  const S = LINEUP_STRIDE;
  for (const r of ctx.byTrackCt.get(`${race.track}|${race.course_type}`) || []) {
    if (r.race_date >= date) continue;
    const same = r.distance === Number(race.distance);
    if (same && r.win != null) courseWins.push(r);
    const flat = r.flat;
    for (let i = 0; i < flat.length; i += S) {
      const hn = flat[i], ji = flat[i + 1], pos = flat[i + 2], sa = flat[i + 3], wb = flat[i + 4], sg = flat[i + 5];
      if (sg) {
        addRide(weekAll, sg, pos);
        if (r.week) addRide(weekByBand, `${r.week}|${sg}`, pos);
      }
      if (hn > 0) {
        const g = numberGroupOf(hn);
        addRide(numTrack, g, pos);
        if (same) addRide(numCourse, g, pos);
      }
      if (sa) {
        addRide(sexTrack, sa, pos);
        if (same) addRide(sexCourse, sa, pos);
      }
      if (wb) {
        addRide(wtTrack, wb, pos);
        if (same) addRide(wtCourse, wb, pos);
      }
      const jk = ji >= 0 ? r.jk[ji] : "";
      if (jk) {
        const ex = ctx.expectedShowOf(r.jra, flat[i + 7]);
        addJockeyRide(jkTrack, jk, pos, ex);
        if (same) addJockeyRide(jkCourse, jk, pos, ex);
      }
    }
  }
  // 馬番帯・性齢・体重帯(2026-11-07〜 過去の成績の組の偏差値。SCOPE_LABEL の下の注記): 重賞の過去の年 → 同コース → 同場 → 全場
  const gradedNum = new Map(), gradedSex = new Map(), gradedWt = new Map();
  for (const id of gradedPastIds || []) {
    const L = ctx.flatById.get(Number(id));
    if (!L || L.race_date >= date) continue; // そのレースより前の年だけ(過去の年の採点で先の年を見ない)
    const flat = L.flat;
    for (let i = 0; i < flat.length; i += S) {
      const hn = flat[i], pos = flat[i + 2], sa = flat[i + 3], wb = flat[i + 4];
      if (hn > 0) addRide(gradedNum, numberGroupOf(hn), pos);
      if (sa) addRide(gradedSex, sa, pos);
      if (wb) addRide(gradedWt, wb, pos);
    }
  }
  // 組の複勝率(重賞でない段): 同コース → 同場 → 全場(騎乗が NUMBER_MIN_RIDES 未満なら次の段)
  const chainRate = (k, course, track, allKey) => {
    let c = course.get(k), scope = "course";
    if (!c || c.rides < NUMBER_MIN_RIDES) { c = track.get(k); scope = "track"; }
    if (!c || c.rides < NUMBER_MIN_RIDES) { c = (ctx.allOf(allKey).get(race.course_type) || new Map()).get(k); scope = "all"; }
    return c && c.rides ? { show: c.show / c.rides, win: c.first / c.rides, rides: c.rides, scope } : null;
  };
  // 組の複勝率(重賞): その重賞の成績に、同コース等の複勝率を GRADED_PRIOR_RIDES 騎乗分混ぜる(騎乗が少ない組ほど同コース寄り)
  const gradedRate = (k, graded, course, track, allKey) => {
    const g = graded.get(k), base = chainRate(k, course, track, allKey);
    if (!g || !g.rides) return base;
    if (!base) return { show: g.show / g.rides, win: g.first / g.rides, rides: g.rides, scope: "graded" };
    const K = GRADED_PRIOR_RIDES;
    return { show: (g.show + K * base.show) / (g.rides + K), win: (g.first + K * base.win) / (g.rides + K), rides: g.rides, scope: "graded", raw: g.show / g.rides };
  };
  // 物差し: 重賞(組が2つ以上 GRADED_GROUP_MIN_RIDES 騎乗)→ 同コース → 同場 → 全場(組が2つ以上 NUMBER_MIN_RIDES 騎乗)の最初の段の
  // 組の複勝率の平均・標準偏差(組を同じ重さで)。今回の馬の組の複勝率(rateOf)をこの物差しで偏差値にする。どの段も無ければ null
  const bandTable = (graded, course, track, allKey) => {
    const levels = [["graded", () => graded, GRADED_GROUP_MIN_RIDES], ["course", () => course, NUMBER_MIN_RIDES],
      ["track", () => track, NUMBER_MIN_RIDES], ["all", () => ctx.allOf(allKey).get(race.course_type) || new Map(), NUMBER_MIN_RIDES]];
    for (const [scope, get, min] of levels) {
      const keys = [...get().entries()].filter(([, c]) => c.rides >= min).map(([k]) => k);
      if (keys.length < 2) continue;
      const isGraded = scope === "graded";
      const rateOf = (k) => (isGraded ? gradedRate(k, graded, course, track, allKey) : chainRate(k, course, track, allKey));
      const rates = keys.map((k) => rateOf(k).show);
      const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
      const sd = Math.sqrt(rates.reduce((a, v) => a + (v - mean) ** 2, 0) / rates.length);
      return { scope, mean, sd, rateOf };
    }
    return null;
  };
  // 今回の馬の組 → { v(点), direct, show, win, rides, scope }。段が無い・その組の成績が無ければ null(データ無し)
  const bandScore = (table, k) => {
    if (!table) return null;
    const r = table.rateOf(k);
    if (!r) return null;
    return { ...r, v: table.sd > 1e-9 ? 50 + (10 * (r.show - table.mean)) / table.sd : BAND_NEUTRAL_SCORE, direct: true };
  };
  const numTable = bandTable(gradedNum, numCourse, numTrack, "numberAllByCt");
  const sexTable = bandTable(gradedSex, sexCourse, sexTrack, "sexAllByCt");
  const wtTable = bandTable(gradedWt, wtCourse, wtTrack, "weightAllByCt");
  const numberList = [], sexList = [], weightList = [], weekList = [];
  // 週目: 同じ週の帯の複勝率 ÷ 全部の週の複勝率(同場で同じ週の帯の騎乗が NUMBER_MIN_RIDES 未満なら全場)。
  // 2026-11-07〜 点は物差し(その段の全部の「帯×脚質の組」の比のうち騎乗が足りるもの。平均・標準偏差)での偏差値(今回の出走馬の中で偏差値にしない)
  const rateOf = (c) => (c && c.rides ? c.show / c.rides : null);
  const weekLevel = (scope) => {
    if (scope === "track") return { band: (b, sg) => weekByBand.get(`${b}|${sg}`), all: (sg) => weekAll.get(Number(sg)), keys: () => [...weekByBand.keys()] };
    const m = ctx.allOf("weekAllByCt").get(race.course_type) || new Map();
    return { band: (b, sg) => m.get(`${b}|${sg}`), all: (sg) => m.get(`a|${sg}`), keys: () => [...m.keys()].filter((k) => !k.startsWith("a|")) };
  };
  const weekRulers = new Map();
  const weekRulerOf = (scope) => {
    if (weekRulers.has(scope)) return weekRulers.get(scope);
    const L = weekLevel(scope), vals = [];
    for (const k of L.keys()) {
      const [b, sg] = k.split("|");
      const c = L.band(b, sg), ra = rateOf(L.all(sg));
      if (c && c.rides >= NUMBER_MIN_RIDES && ra) vals.push(c.show / c.rides / ra);
    }
    const r = rulerOf(vals);
    weekRulers.set(scope, r);
    return r;
  };
  for (const x of horses) {
    const sg = styleGroupOf(x.paceStyle);
    if (!sg || !weekBand) continue;
    let scope = "track", L = weekLevel("track");
    let same = L.band(weekBand, sg), all = L.all(sg);
    if (!same || same.rides < NUMBER_MIN_RIDES || !rateOf(all) || !weekRulerOf("track")) {
      scope = "all"; L = weekLevel("all");
      same = L.band(weekBand, sg); all = L.all(sg);
    }
    const rs = rateOf(same), ra = rateOf(all);
    if (rs == null || !ra) continue;
    weekList.push({ key: x.key, sg, show: rs, base: ra, ratio: rs / ra, rides: same.rides, scope, v: scoreOn(weekRulerOf(scope), rs / ra), direct: true });
  }
  for (const h of runners) {
    const hn = Number(h.horse_number);
    if (!(hn > 0)) continue;
    const g = numberGroupOf(hn);
    const r = bandScore(numTable, g);
    if (r) numberList.push({ key: h.key, ...r, group: g });
  }
  for (const h of runners) {
    const sa = sexAgeCodeOf(h.sex_age);
    if (!sa) continue;
    const r = bandScore(sexTable, sa);
    if (r) sexList.push({ key: h.key, ...r, sa });
  }
  for (const x of horses) {
    const wb = weightBandOf(x.bodyWeight);
    if (!wb) continue;
    const r = bandScore(wtTable, wb);
    if (r) weightList.push({ key: x.key, ...r, wb, kg: x.bodyWeight });
  }
  // 騎手(2026-11-20〜 ユーザー要望・仕様確認済み): 人気から見込む3着内率との差。人気のある騎乗ごとに「3着内なら1・着外0」から
  // その人気の見込み(中央・地方 × 人気の全レースの3着内率)を引いて足し、「人気のある騎乗 + JOCKEY_PRIOR_RIDES」で割る(騎乗が少ないほど0〈見込みどおり〉に寄せる)。
  // 以前(2026-11-07〜11-19)は複勝率を段の平均へ寄せた値だったため、人気馬に多く乗る騎手が高く出た(大井の矢野騎手が偏差値約80+加点で90)。
  // 点は物差し(その段で NUMBER_MIN_RIDES 騎乗〈人気のある騎乗〉以上の騎手全員の値。平均・標準偏差)での偏差値。人気のある騎乗の無い段は使わない
  const jkMapOf = (scope) => (scope === "course" ? jkCourse : scope === "track" ? jkTrack : ctx.allOf("jockeyAll"));
  const residualOf = (c) => ((c.ps || 0) - (c.ex || 0)) / ((c.pr || 0) + JOCKEY_PRIOR_RIDES);
  const jkRulers = new Map();
  const jkRulerOf = (scope) => {
    if (jkRulers.has(scope)) return jkRulers.get(scope);
    const vals = [];
    for (const c of jkMapOf(scope).values()) if ((c.pr || 0) >= NUMBER_MIN_RIDES) vals.push(residualOf(c));
    const r = rulerOf(vals);
    jkRulers.set(scope, r);
    return r;
  };
  // 格(2026-12-05): 人気のある騎乗の3着内率を、騎乗が少ないほどその段の平均に寄せた値(JOCKEY_PRIOR_RIDES 騎乗分の平均を足して割る)。
  // 物差しは腕と同じく、その段で NUMBER_MIN_RIDES 騎乗以上の騎手全員の値
  const jkClassRulers = new Map();
  const jkClassRulerOf = (scope) => {
    if (jkClassRulers.has(scope)) return jkClassRulers.get(scope);
    let pr = 0, ps = 0;
    for (const c of jkMapOf(scope).values()) { pr += c.pr || 0; ps += c.ps || 0; }
    const avg = pr ? ps / pr : 0;
    const classOf = (c) => ((c.ps || 0) + JOCKEY_PRIOR_RIDES * avg) / ((c.pr || 0) + JOCKEY_PRIOR_RIDES);
    const vals = [];
    for (const c of jkMapOf(scope).values()) if ((c.pr || 0) >= NUMBER_MIN_RIDES) vals.push(classOf(c));
    const r = { classOf, ruler: rulerOf(vals) };
    jkClassRulers.set(scope, r);
    return r;
  };
  const mix = normalizeJockeyMix(jockeyMix);
  const jockeyList = [];
  for (const h of runners) {
    const jk = ctx.keyOf(h.jockey);
    if (!jk) continue;
    let c = null, scope = null;
    for (const s of ["course", "track", "all"]) {
      const x = jkMapOf(s).get(jk);
      if (x && x.pr && jkRulerOf(s)) { c = x; scope = s; break; }
    }
    if (!c) continue;
    const res = residualOf(c);
    const skill = scoreOn(jkRulerOf(scope), res);
    const cr = jkClassRulerOf(scope);
    const klass = cr.ruler ? scoreOn(cr.ruler, cr.classOf(c)) : skill;
    // parts: 格・腕の偏差値(比率の計算〈pace-search.js〉が a を選ぶため、採点の材料に両方を渡す)
    jockeyList.push({ key: h.key, rides: c.pr, scope, rawShow: (c.ps || 0) / c.pr, expShow: c.ex / c.pr, res, parts: [klass, skill], v: mix * klass + (1 - mix) * skill, direct: true });
  }
  // 騎手: 点(v)の高い順。同じ点は同じ順位
  const jockeyRank = (list) => {
    const sorted = [...list].sort((a, b) => b.v - a.v || b.rides - a.rides);
    let rank = 0;
    return sorted.map((x, i) => {
      if (i === 0 || x.v !== sorted[i - 1].v) rank = i + 1;
      return { ...x, rank };
    });
  };

  // 帯の要素(2026-11-07): 点(v)の高い順。同じ点は同じ順位。内訳は複勝率・単勝率・騎乗数・段(騎乗不足の組は「騎乗不足のため50」)
  const bandRank = (list) => {
    const sorted = [...list].sort((a, b) => b.v - a.v || b.rides - a.rides);
    let rank = 0;
    return sorted.map((x, i) => {
      if (i === 0 || x.v !== sorted[i - 1].v) rank = i + 1;
      return { ...x, rank };
    });
  };
  // 重賞の段は、混ぜる前の重賞の複勝率も出す(「同重賞 15騎乗 複13.3%→15.4%」)
  const bandText = (x) => (x.scope === "graded" && x.raw != null
    ? `複${pct(x.raw)}→${pct(x.show)}(${x.rides}騎乗・${SCOPE_LABEL[x.scope]}。同コースを混ぜた値)`
    : `複${pct(x.show)} 単${pct(x.win)}(${x.rides}騎乗・${SCOPE_LABEL[x.scope]})`);

  // 補正タイムの物差し(2026-11-07 ユーザー要望・仕様確認済み): 過去の勝ちタイムから馬場の補正を引いた値(補正タイムと同じ「良」の基準)の
  // 平均・標準偏差。重賞はその重賞の過去の年(同じコースで行われた年。TIME_RULER_MIN_GRADED 年以上)→ 同コース(TIME_RULER_MIN_RACES 以上)。
  // どちらも足りなければ今回の出走馬の中の偏差値(以前と同じ)。勝ちタイム並みの補正タイムなら50、物差しの1標準偏差だけ速ければ60
  const condOffNow = (cond) => condOffOf(ctx.courseOf(race.course_type, race.distance).offsets, race.track, normalizeTrackConditionText(cond)) ?? 0;
  const stdWin = (r) => r.win - condOffNow(r.cond);
  const gradedWins = [];
  for (const id of gradedPastIds || []) {
    const L = ctx.flatById.get(Number(id));
    if (L && L.race_date < date && L.win != null && L.track === race.track && L.course_type === race.course_type && L.distance === Number(race.distance)) gradedWins.push(L);
  }
  const timeRuler = gradedWins.length >= TIME_RULER_MIN_GRADED ? { scope: "graded", ...rulerOf(gradedWins.map((r) => -stdWin(r))) }
    : courseWins.length >= TIME_RULER_MIN_RACES ? { scope: "course", ...rulerOf(courseWins.map((r) => -stdWin(r))) } : null;
  const timeRulerText = timeRuler ? `・物差し${SCOPE_LABEL[timeRuler.scope]}${timeRuler.n}レースの勝ち${fmtSec(-timeRuler.mean)}` : "";

  // 並び(rank は表示用)と偏差値の元の値 v(大きいほど良い。2026-10-14〜)
  const withTime = horses.filter((x) => x.time != null);
  const withL3 = horses.filter((x) => x.l3 != null);
  let paceRanked;
  // ハイ・スロー: 有利な脚質の組が必ず上、組の中は速い順(2026-10-15。paceFavoredRank)
  const styleText = (x) => x.paceStyle || "脚質不明";
  // 展開の内訳は短く(2026-10-16 ユーザー要望): 脚質・補正タイム(スローは上がり)だけ。何走の平均か・換算の種類などの説明は
  // 「補正タイム」要素の内訳(timeText)にだけ出す(斤量は 2026-10-18 に表示をやめた。timeText の注記参照)
  const shortTime = (x) => `補${fmtSec(x.time)}`;
  const shortL3 = (x) => `上${x.l3.toFixed(1)}`;
  // 第2段(2026-11-07 ユーザー要望・仕様確認済み): 夜間に数えた物差し(opts.courseHistory。_lib/course-history.js)があれば、
  // 展開・同コースも過去の結果の物差しで出す。無ければ以前の方式(今回の出走馬の中の偏差値)
  const ch = courseHistory;
  const chCourse = ch?.courses.get(`${race.track}|${race.course_type}|${Number(race.distance)}`) || null;
  const chTrack = ch?.tracks.get(`${race.track}|${race.course_type}`) || null;
  const chAll = ch?.all.get(race.course_type) || null;
  // 時計の点(展開の半分): ハイ=補正タイム(補正タイムの要素と同じ物差し)、スロー=上がり3F(同コースの勝ち馬の上がり。10レース未満なら
  // 今回の出走馬の中の偏差値)、ミドル=両方の平均
  const devMap = (list, valueOf) => {
    const d = deviations(list.map(valueOf));
    return new Map(list.map((x, i) => [x.key, d[i]]));
  };
  const timeDev = timeRuler ? null : devMap(withTime, (x) => -x.time);
  const timeScoreOf = (x) => (x.time == null ? null : timeRuler ? scoreOn(timeRuler, -x.time) : timeDev.get(x.key));
  const l3Ruler = chCourse?.l3 && chCourse.l3.n >= TIME_RULER_MIN_RACES ? { mean: -chCourse.l3.mean, sd: chCourse.l3.sd } : null;
  const l3Dev = l3Ruler ? null : devMap(withL3, (x) => -x.l3);
  const l3ScoreOf = (x) => (x.l3 == null ? null : l3Ruler ? scoreOn(l3Ruler, -x.l3) : l3Dev.get(x.key));
  // 脚質の点(展開の半分): その段の「予想ペース|予想の脚質の組」の複勝率 ÷ 全部のペースの同じ組の複勝率。物差しはその段の全部の組の比
  // (20騎乗以上)。段は 同コース → 同場 → 全場(今回の組が20騎乗以上ある最初の段)。脚質が分からない・成績が無ければ50
  const paceLevels = [["course", chCourse], ["track", chTrack], ["all", chAll]].filter(([, v]) => v?.p?.size);
  const paceRulers = new Map();
  const paceRulerOf = (scope, m) => {
    if (paceRulers.has(scope)) return paceRulers.get(scope);
    const vals = [];
    for (const [k, c] of m) {
      if (k.startsWith("a|") || c.rides < NUMBER_MIN_RIDES) continue;
      const a = m.get(`a|${k.split("|")[1]}`);
      if (a?.rides && a.show) vals.push(c.show / c.rides / (a.show / a.rides));
    }
    const r = rulerOf(vals);
    paceRulers.set(scope, r);
    return r;
  };
  const styleScoreOf = (x) => {
    const sg = styleGroupOf(x.paceStyle);
    if (!sg) return { score: 50, text: "脚質不明(50)" };
    for (const [scope, lv] of paceLevels) {
      const c = lv.p.get(`${paceType}|${sg}`), a = lv.p.get(`a|${sg}`);
      const ruler = paceRulerOf(scope, lv.p);
      if (!c || c.rides < NUMBER_MIN_RIDES || !a?.show || !ruler) continue;
      const ratio = c.show / c.rides / (a.show / a.rides);
      return { score: scoreOn(ruler, ratio), text: `${PACE_LABEL[paceType]}の${STYLE_GROUP_LABELS[sg]} 複${pct(c.show / c.rides)}(全ペース${pct(a.show / a.rides)}・${c.rides}騎乗・${SCOPE_LABEL[scope]})` };
    }
    return { score: 50, text: "成績不足(50)" };
  };
  // 同コースの点(第2段): 過去にそのコースを走った馬を「その時点までの合計」の組(未出走・−2以下〜+3以上)に分けた複勝率で物差しを作る
  // (同コース → 全場の同じ芝ダ障。組が2つ以上20騎乗ある段)。今回の馬は自分の組の複勝率(同コースで20騎乗未満なら全場)。物差しが無ければ以前の方式
  const sumLevels = [["course", chCourse?.s], ["all", chAll?.s]].filter(([, m]) => m?.size);
  const sumRulers = new Map();
  const sumRulerOf = (scope, m) => {
    if (!sumRulers.has(scope)) sumRulers.set(scope, rulerOf([...m.values()].filter((c) => c.rides >= NUMBER_MIN_RIDES).map((c) => c.show / c.rides)));
    return sumRulers.get(scope);
  };
  const sumMemo = new Map();
  const courseSumScoreOf = (x) => {
    if (sumMemo.has(x.key)) return sumMemo.get(x.key);
    let out = { v: x.boardIn - x.boardOut };
    if (ch) {
      const g = courseSumGroupOf(Boolean(x.boardIn || x.boardOut), x.boardIn - x.boardOut);
      for (const [scope, m] of sumLevels) {
        const c = m.get(g), ruler = sumRulerOf(scope, m);
        if (!c || c.rides < NUMBER_MIN_RIDES || !ruler) continue;
        out = { v: scoreOn(ruler, c.show / c.rides), direct: true, note: `・この組の複${pct(c.show / c.rides)}(${c.rides}騎乗・${SCOPE_LABEL[scope]})` };
        break;
      }
      if (!out.direct) out = { v: 50, direct: true, note: "・成績不足(50)" };
    }
    sumMemo.set(x.key, out);
    return out;
  };
  if (ch) {
    const cand = paceType === "high" ? withTime : paceType === "slow" ? withL3 : horses.filter((x) => x.time != null && x.l3 != null);
    paceRanked = rankBy(cand.map((x) => {
      const t = paceType === "high" ? timeScoreOf(x) : paceType === "slow" ? l3ScoreOf(x) : (timeScoreOf(x) + l3ScoreOf(x)) / 2;
      const st = styleScoreOf(x);
      const clock = paceType === "high" ? shortTime(x) : paceType === "slow" ? shortL3(x) : `${shortTime(x)} ${shortL3(x)}`;
      return { ...x, v: (st.score + t) / 2, direct: true, value: `${styleText(x)} ${clock}・${st.text}` };
    }), (x) => -x.v);
  } else if (paceType === "high") {
    paceRanked = paceFavoredRank(withTime.map((x) => ({ ...x, t: x.time, fav: isFavoredStyle("high", x.paceStyle) })))
      .map((x) => ({ ...x, value: `${styleText(x)} ${shortTime(x)}` }));
  } else if (paceType === "slow") {
    paceRanked = paceFavoredRank(withL3.map((x) => ({ ...x, t: x.l3, fav: isFavoredStyle("slow", x.paceStyle) })))
      .map((x) => ({ ...x, value: `${styleText(x)} ${shortL3(x)}` }));
  } else {
    // ミドル: 補正タイムと上がり3Fそれぞれの偏差値の平均(両方ある馬)
    const both = horses.filter((x) => x.time != null && x.l3 != null);
    const dt = deviations(both.map((x) => -x.time)), dl = deviations(both.map((x) => -x.l3));
    paceRanked = rankBy(both.map((x, i) => ({ ...x, v: (dt[i] + dl[i]) / 2, direct: true })), (x) => -x.v)
      .map((x) => ({ ...x, value: `${shortTime(x)} ${shortL3(x)}` }));
  }
  const ranked = {
    pace: paceRanked,
    time: rankBy(withTime, (x) => x.time).map((x) => (timeRuler
      ? { ...x, v: scoreOn(timeRuler, -x.time), direct: true, value: `${timeText(x)}${timeRulerText}` }
      : { ...x, v: -x.time, value: timeText(x) })),
    number: bandRank(numberList).map((x) => ({ ...x, value: `${numberGroupLabel(x.group)} ${bandText(x)}` })),
    // 内訳(2026-11-20〜): 実際の複勝率・人気から見込む複勝率(差はポイント)
    // 2026-12-05〜 格・腕の偏差値と混ぜる割合も出す
    jockey: jockeyRank(jockeyList).map((x) => {
      const d = (x.rawShow - x.expShow) * 100;
      return { ...x, value: `格${Math.round(x.parts[0])}・腕${Math.round(x.parts[1])}(格${Math.round(mix * 100)}%) 複${pct(x.rawShow)}・期待${pct(x.expShow)}(${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)})(${x.rides}騎乗・${SCOPE_LABEL[x.scope]})` };
    }),
    sexage: bandRank(sexList).map((x) => ({ ...x, value: `${sexAgeLabelOf(x.sa)} ${bandText(x)}` })),
    week: rankBy(weekList, (x) => -x.v).map((x) => ({
      ...x,
      value: `${WEEK_BAND_LABELS[weekBand]} ${STYLE_GROUP_LABELS[x.sg]} 複${pct(x.show)}(全週${pct(x.base)}・${x.rides}騎乗・${SCOPE_LABEL[x.scope]})`,
    })),
    weight: bandRank(weightList).map((x) => ({ ...x, value: `前走${x.kg}kg(${WEIGHT_BAND_LABELS[x.wb]}) ${bandText(x)}` })),
    // 同コース: 全頭を並べる(走っていない馬は0)。多い順
    course: rankBy(horses.map((x) => ({ ...x, sum: x.boardIn - x.boardOut })), (x) => -x.sum).map((x) => ({
      ...x,
      ...courseSumScoreOf(x),
      value: `${x.boardIn || x.boardOut ? `同コース 5着以内${x.boardIn}回・6着以下${x.boardOut}回(${x.sum > 0 ? "+" : ""}${x.sum})` : "同コース未出走(0)"}${courseSumScoreOf(x).note || ""}`,
    })),
  };
  const factors = {};
  for (const f of FACTOR_KEYS) {
    const list = ranked[f];
    // direct: 値がすでに偏差値(ミドルの展開)
    const dev = list.length && list[0].direct ? list.map((x) => x.v) : deviations(list.map((x) => x.v));
    const map = new Map();
    // parts(2026-12-05。騎手だけ): 格・腕の偏差値。比率の計算の材料(_lib/pace-score.js の backtestChunk)で使う
    list.forEach((x, i) => map.set(x.key, { score: dev[i], rank: x.rank, value: x.value, missing: false, ...(x.parts ? { parts: x.parts } : {}) }));
    for (const h of runners) if (!map.has(h.key)) map.set(h.key, { score: missingScore, rank: null, value: null, missing: true });
    factors[f] = map;
  }
  // 評価点の印(データのある要素だけ)
  const flags = new Map();
  for (const x of horses) {
    const timeOk = !factors.time.get(x.key)?.missing, jkOk = !factors.jockey.get(x.key)?.missing;
    flags.set(x.key, {
      fd: timeOk && !x.ranDistance ? 1 : 0, ft: timeOk && !x.ranTrack ? 1 : 0, cj: jkOk && x.rodeBefore ? 1 : 0, cr: jkOk && x.jraJockey ? 1 : 0, ch: jkOk && x.homeJockey ? 1 : 0,
      pw: x.prevPos === 1 ? 1 : 0, pb: x.prevPos >= 2 && x.prevPos <= BOARD_POSITION ? 1 : 0,
      lo: x.layoff ? 1 : 0,
    });
  }
  const ADJUSTED = ["pace", "time", "jockey", "course"];
  if (adjust) {
    for (const x of horses) {
      const one = applyAdjust(Object.fromEntries(ADJUSTED.map((f) => [f, factors[f].get(x.key)])), flags.get(x.key), adjust);
      for (const f of ADJUSTED) factors[f].set(x.key, one[f]);
    }
    // 評価点を足した後の点の順に順位を付け直す(画面の推奨馬の「騎手」等の一覧は順位で並べるため)。同じ点は同じ順位
    for (const f of ADJUSTED) {
      const sorted = [...factors[f].values()].filter((v) => !v.missing).sort((a, b) => b.score - a.score);
      sorted.forEach((v, i) => { v.rank = i > 0 && v.score === sorted[i - 1].score ? sorted[i - 1].rank : i + 1; });
    }
  }
  // 総合点から直接足し引きする評価点(間隔。2026-10-15)。adjust が無ければ空。
  // 2026-12-25〜 コースの傾向(脚質・馬番。_lib/course-bias.js)の点も足す(予想登録画面の「その日の傾向で調整」と同じ形をコースごとに自動で)
  const totalAdjust = new Map();
  const transfers = new Map();
  if (transfer) {
    for (const x of horses) {
      const t = x.last ? transferPointsOf(transfer, x.last, ctx.flatById.get(Number(x.last.race_id))) : null;
      if (t) transfers.set(x.key, t);
    }
  }
  if (adjust || courseBias || transfers.size) {
    for (const x of horses) {
      const a = adjust ? totalAdjustOf(flags.get(x.key), adjust) : { value: 0, note: "" };
      const t = transfers.get(x.key);
      const b = courseBiasBonusOf(courseBias, x.paceStyle, x.h?.horse_number);
      totalAdjust.set(x.key, { value: a.value + b.value + (t?.axis || 0), partner_value: a.value + b.value + (t?.partner || 0), note: [a.note, b.note, t?.note].filter(Boolean).join("・") });
    }
  }
  // 脚質(前走の位置取り。2026-12-07。予想登録画面の「その日の傾向で調整」が逃げ・先行/差し・追込に加点する)
  const styleByKey = new Map(horses.map((x) => [x.key, x.paceStyle || null]));
  const posRatioByKey = new Map(horses.map((x) => [x.key, x.posRatio]));
  return { pace_type: paceType, counts: { nige, senko, unknown, n }, factors, flags, totalAdjust, transfers, styles: styleByKey, posRatios: posRatioByKey };
}
