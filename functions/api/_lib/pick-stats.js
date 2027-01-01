// データ検索画面「推奨馬比較」タブ(2026-11-10 追加。ユーザー要望)。仕様は docs/design/data-search.md「推奨馬比較タブ」。
// 結果のあるレースの推奨馬の印(◎〇▲☆)ごとに、単勝・複勝の的中と払戻を「年×競馬場×芝ダ×印の出どころ」で数える。
// 印の出どころ(ユーザー確認済み):
//   r = 記録した印: 結果を登録する直前に、race_signals の印を表 race_pick_records へ写したもの(トリガー。ユーザーが購入時に参考にした印)
//   c = 今の印: 記録の無いレース(この仕組みの前のレース・誰も開かなかったレース)を、そのレースより前のデータだけ・今の比率で採点し直したもの
//       (予想登録画面の総合推奨馬と同じ計算。_lib/pace-score.js の pickRecommended)
// 夜間の計算(scripts/pace-nightly.mjs の 2a)が、すでに読んでいる結果の表(約19.5万行)と races(約1.5万行)をメモリに持ったまま数え、
// POST /api/cron/pick-stats で app_settings の1行(key = pick_stats)に保存する。画面(GET /api/data-search/pick-stats)はその1行を読むだけ。
// 1行の大きさ: 組(今は約190。記録が増えると最大その2倍)× 21個の数。今は約15KB で、1年で数KB増えるだけ(D1 の1行の上限 200万バイトに届かない)。
import { parseJsonSafe } from "./http.js";
import { readSetting, saveComputedSetting } from "./app-settings.js";
import { computeRaceFactors, FACTOR_KEYS, GLOBAL_ADJUST_KEYS, isLocalRace } from "./race-factors.js";
import { confidenceTotals } from "./race-confidence.js";
import { indexedHorse, pickRecommended } from "./pace-score.js";
import { pickRoles, ROLE_MARKS, ROLE_RECORD_TAG } from "../../../public/recommend-marks.js";
import { gradedRaceOf } from "./race-classification.js";
import { horseAliasKeyOf } from "./horse-alias.js";
import { popularityHistoryOf, popularityInputOf, popularityPedigreeOf, predictPopularity, predictFinish } from "./popularity.js";

export const PICK_STATS_KEY = "pick_stats";
// 3(2026-12-22): 推奨馬の選び方を ◎総合・〇爆走・△安定・★展開 に変えたので数え直す
// 4(2026-12-31): 印を4つの役割(◎単勝・〇相手・▲展開・☆穴馬。public/recommend-marks.js の pickRoles)に変えた。役割の前の記録は使わず、今の役割で選び直して数える
export const PICK_STATS_VERSION = 4;
export const PICK_STATS_COURSE_TYPES = ["芝", "ダート"]; // 障害は数えない
export const PICK_STATS_SOURCES = ["r", "c"]; // 記録した印・今の印
export const PICK_MIN_RUNNERS = 5; // 馬券購入画面の目印(SIGNAL_MIN_RUNNERS)と同じ。これ未満のレースは数えない
// 1組の数の並び: [レース数, 印ごとに(買えた数, 単勝的中, 複勝的中, 単勝払戻, 複勝払戻)]
export const PICK_CELL_LEN = 1 + ROLE_MARKS.length * 5;

// 印の組み合わせ(2026-12-01。ユーザー要望・仕様確認済み): ◎から〇▲☆へ流す4券種。1点100円。
//   馬連・ワイド ◎-〇▲☆(3点)、3連複 ◎軸1頭ながし 相手〇▲☆(3点)、3連単 ◎軸1頭マルチ 相手〇▲☆(18点)。
//   印が欠ける(4頭未満・相手が取消/除外)ときは残りで組める分だけ。◎が出走しなければ数えない。
// 保存は cells とは別の combo_cells(同じ「年|競馬場|芝ダ|r or c」のキー)。cells の形(v 2)は変えない
// 1組の数の並び: 券種ごとに(買ったレース数, 点数, 的中レース数, 払戻〈100円あたりの合計〉)
export const PICK_COMBO_BETS = ["umaren", "wide", "sanrenpuku", "sanrentan"];
export const PICK_COMBO_CELL_LEN = PICK_COMBO_BETS.length * 4;
const ORDERED_COMBO_BETS = new Set(["sanrentan"]);

// 印ごとの馬番 [◎, 〇, ▲, ☆](出走しなかった・印が無いものは null)→ 券種ごとの買い目 { umaren: [[a,b], ...], ... }
export function pickComboTickets(numbers) {
  const [axis, ...rest] = numbers || [];
  const out = Object.fromEntries(PICK_COMBO_BETS.map((b) => [b, []]));
  if (axis == null) return out;
  const partners = rest.filter((n) => n != null && n !== axis);
  for (const p of partners) {
    out.umaren.push([axis, p]);
    out.wide.push([axis, p]);
  }
  for (let i = 0; i < partners.length; i++) {
    for (let j = i + 1; j < partners.length; j++) {
      const [p, q] = [partners[i], partners[j]];
      out.sanrenpuku.push([axis, p, q]);
      out.sanrentan.push([axis, p, q], [axis, q, p], [p, axis, q], [q, axis, p], [p, q, axis], [q, p, axis]);
    }
  }
  return out;
}

// 払戻の組(馬連・ワイド・3連複は並びを問わない)→ 100円あたりの払戻
function comboRateMap(pay, bet) {
  const map = new Map();
  for (const p of pay?.[bet] || []) {
    const c = (p?.combo || []).map(Number);
    const key = ORDERED_COMBO_BETS.has(bet) ? c.join("-") : c.slice().sort((a, b) => a - b).join("-");
    map.set(key, (map.get(key) || 0) + (Number(p.rate) || 0));
  }
  return map;
}

// 1レース分を combo_cells の1組へ足す
export function addComboCell(cell, pay, numbers) {
  const tickets = pickComboTickets(numbers);
  PICK_COMBO_BETS.forEach((bet, i) => {
    const list = tickets[bet];
    if (!list.length || !pay?.[bet]?.length) return; // 組めない・その券種の払戻が無い(発売なし等)
    const rates = comboRateMap(pay, bet);
    let ret = 0;
    for (const c of list) {
      const key = ORDERED_COMBO_BETS.has(bet) ? c.join("-") : c.slice().sort((a, b) => a - b).join("-");
      ret += rates.get(key) || 0;
    }
    const o = i * 4;
    cell[o]++;
    cell[o + 1] += list.length;
    if (ret > 0) cell[o + 2]++;
    cell[o + 3] += ret;
  });
}

// 1レースの払戻(races.payouts の JSON)から、その馬番の単勝・複勝の払戻(100円あたり。無ければ0)
function rateOf(pay, type, horseNumber) {
  let sum = 0;
  for (const p of pay?.[type] || []) {
    const c = p?.combo || [];
    if (c.length === 1 && Number(c[0]) === Number(horseNumber)) sum += Number(p.rate) || 0;
  }
  return sum;
}

// 記録した印(race_pick_records.marks の JSON [[印, 馬番|null, 馬名], ...])を、このレースの出走馬(完走・中止)に当てる。
// 馬番が無ければ馬名で探す。出走しなかった馬(取消・除外。馬券なら返還)の印は null(その印はこのレースで数えない)
function recordedPicks(marksJson, runners) {
  let arr;
  try { arr = JSON.parse(marksJson); } catch { return null; }
  // 2026-12-31 より前の記録(役割の前の4つの評価)は意味が違うので使わない(今の役割で選び直す)
  if (!Array.isArray(arr) || !arr.some((x) => Array.isArray(x) && x[0] === ROLE_RECORD_TAG)) return null;
  const byNumber = new Map(runners.map((h) => [Number(h.horse_number), h]));
  const byName = new Map(runners.map((h) => [horseAliasKeyOf(h.horse_name || ""), h]));
  return ROLE_MARKS.map((mark) => {
    const m = arr.find((x) => Array.isArray(x) && x[0] === mark);
    if (!m) return null;
    const h = (m[1] != null ? byNumber.get(Number(m[1])) : null) || (m[2] ? byName.get(horseAliasKeyOf(m[2])) : null);
    // 馬番で当たっても馬名が違えば(馬番の付け直し等)馬名を優先する
    if (h && m[2] && horseAliasKeyOf(h.horse_name || "") !== horseAliasKeyOf(m[2])) return byName.get(horseAliasKeyOf(m[2]))?.horse_number ?? null;
    return h ? h.horse_number : null;
  });
}

// races: Map(id -> { id, race_date, race_number, track, course_type, distance, track_condition, race_name, class_flags, payouts })
// results: race_results の行(horse_key, horse_name, race_id, status, finish_position, time_text, corner_positions, final_furlong_time,
//   horse_number, jockey, sex_age, weight_carried, body_weight, win_popularity〈2026-12-07〜。予想人気の式の材料。無くても動く〉)
// records: Map(race_id -> marks の JSON)(race_pick_records)
// ctx: createFactorContext の戻り値、weightsOf: loadPaceWeightsResolver の戻り値、gradedPastOf: gradedPastResolver の戻り値
// 戻り値: { v, races, recorded, pending, confidence_rows, popularity_rows }。finishPickStats が
//   { cells: { "年|競馬場|芝ダ|r or c": [PICK_CELL_LEN 個の数] }, combo_cells: { 同じキー: [PICK_COMBO_CELL_LEN 個の数] } } にする
//   (finishPickStats の onRace〈省略可。手元の確かめ用〉: (race, src, 印ごとの馬番) を数えたレースごとに呼ぶ)
// horseInfo(2026-12-07。省略可): Map(horse_key -> { sire, trainer })(馬情報 horses。予想人気の式の調教師・父)
// transferFor(2026-12-30): (race) → 前走中央の加点(_lib/jra-transfer.js の transferOf)。onScored: 採点した全レースで呼ぶ
// courseBiasFor(2026-12-25): (race) → そのレースのコースの傾向(_lib/course-bias.js の courseBiasOf)。予想登録画面と同じく totalAdjust に足す
export function computePickStats({ races, results, records = new Map(), horseInfo = null, ctx, scoreSettings, distanceRatios = null, courseHistory = null, weightsOf, gradedMap, gradedPastOf, onProgress = null, courseBiasFor = null, transferFor = null, onScored = null }) {
  // 各馬の全戦績(採点の材料。採点はそのレースより前の走だけを使う)と、レースごとの出走馬
  const runsByHorse = new Map();
  const runnersByRace = new Map();
  for (const x of results) {
    const r = races.get(x.race_id);
    if (!r || !x.horse_key) continue;
    if (!runsByHorse.has(x.horse_key)) runsByHorse.set(x.horse_key, []);
    runsByHorse.get(x.horse_key).push({
      horse_key: x.horse_key, race_id: x.race_id, status: x.status, finish_position: x.finish_position, corner_positions: x.corner_positions,
      time_text: x.time_text, final_furlong_time: x.final_furlong_time, body_weight: x.body_weight, jockey: x.jockey, weight_carried: x.weight_carried,
      win_popularity: x.win_popularity ?? null,
      rating: x.rating ?? null, // Rt(2026-12-24。重賞の予想人気の補正。夜間の計算が中央の重賞の分だけ足す)
      race_date: r.race_date, race_number: r.race_number, track: r.track, course_type: r.course_type, distance: r.distance, track_condition: r.track_condition,
      win_time_text: r.win_time_text ?? null, // 海外のレースの勝ちタイム(2026-12-28。夜間の計算が海外のレースの分だけ足す)
    });
    // 出走馬: 完走・中止(取消・除外は除く。_lib/pace-score.js の scoreRaces と同じ)
    if (x.status !== "finished" && x.status !== "stopped") continue;
    if (!runnersByRace.has(x.race_id)) runnersByRace.set(x.race_id, []);
    runnersByRace.get(x.race_id).push(x);
  }

  // 今の印(採点し直し)。点数を出せなければ null
  const currentPicks = (race, runnersAll) => {
    const graded = gradedRaceOf(gradedMap, race);
    const weights = weightsOf(graded ? graded.id : 0, race);
    const past = graded ? gradedPastOf(graded.id, race) : null;
    // 予想登録画面(_lib/race-signals.js の computeRaceFactorsBody)と同じ比率・評価点・前年の同レース
    const adjust = { ...scoreSettings.adjust, ...(weights.adjust || {}) };
    for (const k of GLOBAL_ADJUST_KEYS) adjust[k] = scoreSettings.adjust[k];
    const runners = runnersAll.map((h) => ({ key: h.horse_key, horse_number: h.horse_number, jockey: h.jockey || null, sex_age: h.sex_age || null, weight_carried: h.weight_carried ?? null }));
    const rf = computeRaceFactors(ctx, race, runners, runsByHorse, {
      missingScore: scoreSettings.missing_score, adjust, prevRaceId: past?.prevId ?? null, gradedPastIds: past?.pastIds || null,
      weightSecPerKg: scoreSettings.weight_sec_per_kg, distanceRatios, courseHistory, jockeyMix: weights.jockey_mix,
      courseBias: courseBiasFor ? courseBiasFor(race) : null,
      transfer: transferFor ? transferFor(race) : null,
    });
    if (!rf.pace_type) return null;
    const pick = (d) => d.paces?.[rf.pace_type] || d;
    const wa = pick(weights), wp = pick(weights.partner || weights);
    const horses = runners.map((h) => {
      const factors = Object.fromEntries(FACTOR_KEYS.map((f) => [f, rf.factors[f].get(h.key)]));
      return { horse_number: h.horse_number, ...indexedHorse(factors, rf.totalAdjust.get(h.key), wa, wp) };
    });
    // 前走中央の加点の自動算出の材料(2026-12-30。_lib/jra-transfer.js): 加点を抜いた指数と、前走の中央の格
    if (onScored) onScored(race, runners.map((h, i) => {
      const b = rf.transfers?.get(h.key);
      return { ax: horses[i].axis - (b?.axis || 0), pa: horses[i].partner - (b?.partner || 0), prev: b?.prev || null, fin: Number(runnersAll[i].finish_position) || 0 };
    }));
    const picked = pickRecommended(horses);
    // 予想人気・仮想着順の式の材料(2026-12-07。_lib/popularity.js)。式を作るのは全頭の実際の人気があるレースだけ、役割を選ぶの(finishPickStats)は全レース
    const inputs = runners.map((h, i) => popularityInputOf(Object.fromEntries(FACTOR_KEYS.map((f) => [f, rf.factors[f].get(h.key)])), horses[i].axis, horses[i].partner,
      popularityHistoryOf(runsByHorse.get(h.key), race, h.jockey, ctx), popularityPedigreeOf(horseInfo?.get(h.key))));
    let popularity = null;
    if (runnersAll.every((h) => Number(h.win_popularity) > 0)) {
      popularity = runners.map((h, i) => ({
        input: inputs[i],
        pop: Number(runnersAll[i].win_popularity),
        fin: Number(runnersAll[i].finish_position) || 0,
        // 予想人気の検証用(2026-12-07): 馬番・馬名・確定単勝オッズ(netkeiba の取り込みだけ。無ければ null)
        hn: runnersAll[i].horse_number, name: runnersAll[i].horse_name || "", odds: Number(runnersAll[i].win_odds) > 0 ? Number(runnersAll[i].win_odds) : null,
      }));
    }
    // totals(2026-12-01): 自信度の式の材料(合計の1〜3位。_lib/race-confidence.js)
    // pickIdx(2026-12-22): 印の付いた馬の出走馬の並びでの位置。過去のレースの目印「硬」「荒」をまとめて書くとき(夜間の計算)に仮想着順と比べる
    return { inputs, numbers: horses.map((h) => h.horse_number), hon: picked.length ? horses.indexOf(picked[0].x) : -1, totals: confidenceTotals(horses), popularity, pickIdx: picked.map((p) => horses.indexOf(p.x)).filter((i) => i >= 0) };
  };
  // 自信度の式を作る材料(2026-12-01): 今の印で採点した全レース(記録した印のレースも、今の採点で数える。目印は今の採点で付けるため)
  const confidenceRows = [];
  // 予想人気の式を作る材料(2026-12-07): 全頭の人気があり今の採点ができた全レース(_lib/popularity.js の buildPopularityModel へ)
  const popularityRows = [];

  const pending = []; // 数えるレース(役割は式ができてから finishPickStats で選ぶ)
  let seen = 0;
  for (const race of races.values()) {
    seen++;
    if (onProgress && seen % 2000 === 0) onProgress(seen, pending.length);
    const ct = String(race.course_type || "").trim();
    const track = String(race.track || "").trim();
    if (!PICK_STATS_COURSE_TYPES.includes(ct) || !track || !(Number(race.distance) > 0) || !race.race_date) continue;
    const pay = parseJsonSafe(race.payouts, null);
    if (!pay?.tan?.length || !pay?.fuku?.length) continue;
    const runnersAll = (runnersByRace.get(race.id) || []).filter((h) => h.horse_number != null);
    if (runnersAll.length < PICK_MIN_RUNNERS) continue;

    const rec = records.get(race.id);
    const recPicks = rec ? recordedPicks(rec, runnersAll) : null;
    const src = recPicks ? "r" : "c";
    const cur = currentPicks(race, runnersAll);
    if (cur?.totals && cur.numbers[cur.hon] != null) {
      const [t1, t2, t3] = cur.totals;
      confidenceRows.push({
        id: Number(race.id), date: String(race.race_date), t1, t2, t3, field: runnersAll.length, local: isLocalRace(race), turf: ct === "芝",
        fuku: rateOf(pay, "fuku", cur.numbers[cur.hon]) > 0 ? 1 : 0,
      });
    }
    if (cur?.popularity) {
      const winner = cur.popularity.findIndex((h) => h.fin === 1);
      popularityRows.push({ id: Number(race.id), date: String(race.race_date), track: String(race.track || "").trim(), no: race.race_number, race_name: race.race_name || "", local: isLocalRace(race), n: runnersAll.length, tan: winner >= 0 ? rateOf(pay, "tan", runnersAll[winner].horse_number) : 0, horses: cur.popularity, pick_idx: cur.pickIdx });
    }
    if (!recPicks && !cur) continue;
    pending.push({ race, src, rec: recPicks, cur: recPicks ? null : { inputs: cur.inputs, numbers: cur.numbers, hon: cur.hon } });
  }
  // confidence_rows・popularity_rows・pending は保存しない(夜間の計算が buildRaceConfidence・buildPopularityModel・finishPickStats に渡す)
  return { v: PICK_STATS_VERSION, races: pending.length, recorded: pending.filter((p) => p.rec).length, pending, confidence_rows: confidenceRows, popularity_rows: popularityRows };
}

// 式の材料(popularityInputOf の並び)から画面の印 ◎〇▲☆ の位置を出す。夜間のおすすめの買い目の表(scripts/pace-nightly.mjs)と共用(2027-01-01 切り出し)
export function rolesOfInputs(hon, inputs, numbers, pop, fin) {
  return pickRoles(hon, inputs.map((x, i) => ({ horse_number: numbers[i], pace: x.f[PACE_AT], rank: fin?.[i]?.rank, pop: pop?.[i]?.rank, odds: pop?.[i]?.odds })));
}

// 役割ごとの的中と払戻を数える(2026-12-31)。役割には予想人気・仮想着順が要るので、同じ回の式(model。popularity_model と同じ形)ができてから呼ぶ。
// stats: computePickStats の戻り値 → 保存する形 { v, races, recorded, cells, combo_cells }。model が無ければ◎だけ数える
export function finishPickStats(stats, model, { onRace = null } = {}) {
  const cells = {}, comboCells = {};
  for (const { race, src, rec, cur } of stats.pending) {
    const pay = parseJsonSafe(race.payouts, null);
    let numbers = rec;
    if (!numbers) {
      const pop = model ? predictPopularity(model, cur.inputs, { local: isLocalRace(race) }) : null;
      const fin = model ? predictFinish(model, cur.inputs, race)?.horses : null;
      const roles = rolesOfInputs(cur.hon, cur.inputs, cur.numbers, pop, fin);
      numbers = roles.map((i) => (i == null ? null : cur.numbers[i]));
    }
    if (onRace) onRace(race, src, numbers);
    const key = `${String(race.race_date).slice(0, 4)}|${String(race.track).trim()}|${String(race.course_type).trim()}|${src}`;
    const cell = cells[key] || (cells[key] = new Array(PICK_CELL_LEN).fill(0));
    cell[0]++;
    numbers.forEach((num, i) => {
      if (num == null) return; // 該当なし・出走しなかった(返還)
      const tan = rateOf(pay, "tan", num);
      const fuku = rateOf(pay, "fuku", num);
      const o = 1 + i * 5;
      cell[o]++;
      if (tan > 0) cell[o + 1]++;
      if (fuku > 0) cell[o + 2]++;
      cell[o + 3] += tan;
      cell[o + 4] += fuku;
    });
    addComboCell(comboCells[key] || (comboCells[key] = new Array(PICK_COMBO_CELL_LEN).fill(0)), pay, numbers);
  }
  return { v: stats.v, races: stats.races, recorded: stats.recorded, cells, combo_cells: comboCells };
}
const PACE_AT = FACTOR_KEYS.indexOf("pace"); // popularityInputOf の f の並び

// 保存(POST /api/cron/pick-stats から)。app_settings の1行
export async function savePickStats(db, { marker = null, stats }) {
  return saveComputedSetting(db, PICK_STATS_KEY, { marker, ...stats });
}

// 読み取り(主キーで1行)。無ければ null
export async function loadPickStats(db) {
  return readSetting(db, PICK_STATS_KEY);
}

// 記録した印を全部読む(夜間の 2a で1晩1回。race_pick_records は1日に結果を取り込むレースの数〈約100〜200行〉ずつ増える。
// 1年で約5万行)。表がまだ無ければ(マイグレーション前)空。戻り値: Map(race_id -> marks の JSON)
export async function loadPickRecords(db) {
  const out = new Map();
  try {
    for (let last = 0; ;) {
      const { results } = await db.prepare("SELECT race_id, marks FROM race_pick_records WHERE race_id > ? ORDER BY race_id LIMIT 5000").bind(last).all();
      for (const r of results || []) out.set(Number(r.race_id), r.marks);
      if (!results || results.length < 5000) return out;
      last = results[results.length - 1].race_id;
    }
  } catch (e) {
    if (/no such table/i.test(String(e?.message || e))) return out;
    throw e;
  }
}
