import { parseJsonSafe } from "../../_lib/http.js";
import {
  parsePositiveIntId,
  jsonError,
  loadHorseAliasMapCached,
  buildHorseSearchKeys,
  timeTextToSeconds,
  loadJockeyAliasMapCached,
  applyJockeyAliasMap,
  jockeyDisplayName,
  getRaceTimes,
  buildTrackTrends,
  trackTimeOffsets,
  correctRunTime,
  normalizeTrackConditionText,
  applyHorseAliasMap,
  horseAliasKeyOf,
  getPaceScoreSettings,
  weightAdjOf,
  pickTimeRuns,
  getDistanceRatios,
  convertTime,
  makeCourseOf,
  addMonthsIso,
  TIME_RECENT_MONTHS,
  PAST_RUNS_FOR_NEW_COURSE,
  TIME_SAME_COURSE_WEIGHT,
  memoizedKeyed,
  textFingerprint,
} from "../../_shared.js";
import { isOverseasTrack } from "../../../../public/race-class.js";

// 予想登録画面の馬柱表示(近5走)で、馬名と前走の間に出す「同条件の持ちタイム・上がり」の取得API
// (2026-10-03追加)。GET /api/races/:id/horse-best
//
// 同条件 = 今回のレースと同じ芝/ダート/障害(course_type)・同じ距離。これを
//   all   … 競馬場は問わない(データ検索「重賞検索」タブの「持ちタイム(同距離)」と同じ定義)
//   track … さらに今回と同じ競馬場(重賞検索タブの「持ちタイム(同コース)」と同じ定義)
// の2通りで集計して返す(2026-10-03。当初は all のみだったが、同場と全場を並べて見たいとの要望で追加)。
//   - 対象は今回のレースの開催日より前の、status='finished' の走のみ(取消・除外・中止は除く)
//   - 持ちタイム = time_text を秒に換算して最速の走。上がり = final_furlong_time が最速の走
//   - 直近5走に限らず全過去走が対象(そのため horse-history とは別のAPIにした)
//
// 読み取りは race_results.horse_key のインデックスで出走各馬の行だけを引く(horse-history と
// 同じ設計。races/race_results を全件スキャンしない)。バインド数は
// 「出走馬(最大18頭程度)× (1 + その馬のエイリアス数)」+ 3 で、horse-history と同じく
// 100バインド上限内に収まる(CLAUDE.md の不変条件参照)。
// races / race_results は全ユーザー共有データのため requireAdmin しない。
//
// レスポンス:
//   { condition: { track, course_type, distance } | null,
//     pedigree: { <正規化馬名>: { sire, dam } }(horses に保存済みの馬のみ。2026-10-03追加),
//     horses: { <正規化馬名>: { all:   { time: {...} | null, last3f: {...} | null },
//                               track: { time: {...} | null, last3f: {...} | null } } } }
//   time / last3f は { time_text, seconds | last3f, race_date, track, race_name,
//   track_condition, finish_position }。time には、その走の上がり3F run_last3f・斤量 weight_carried・騎手 jockey(無ければ null)も付く。
//   corrected(2026-10-12追加): 全場・同距離の走のうち、今回の競馬場・良馬場に換算したタイムが最速の走。time と同じ項目に
//   corrected_seconds(換算後)・adj(足した補正値)・partial(補正値が出せず一部0で計算した)を足したもの。無ければ null。キーは prediction.js の normalizeHorseName と同じ形。

const normalizeName = (v) => String(v ?? "").replace(/[　\s]+/g, " ").trim();

export async function onRequestGet(context) {
  const { env, params } = context;
  const { id: raceId, error } = parsePositiveIntId(params.id);
  if (error) return error;

  const race = await env.DB.prepare(
    "SELECT entries, track, course_type, distance, race_date FROM races WHERE id = ?"
  ).bind(raceId).first();
  if (!race) return jsonError("レースが見つかりません", 404);

  // 同じ実行環境で60秒、同じレース・同じ出走馬表の結果を使い回す(2026-10-16。D1 の負荷軽減。週末は同じレースを何人も開く)。
  // 出走馬表・コースが変われば名前が変わる。他のレースの結果・馬柱(父母)の取り込みは最大60秒遅れて反映される
  const memoName = `horse_best:${raceId}:${race.race_date}|${race.track}|${race.course_type}|${race.distance}:${textFingerprint(race.entries)}`;
  return Response.json(await memoizedKeyed(memoName, () => buildBest(env, race), 60 * 1000));
}

async function buildBest(env, race) {
  const entries = parseJsonSafe(race.entries, []);

  const aliasMap = await loadHorseAliasMapCached(env.DB);
  const { canonByKey, searchKeyToKey } = buildHorseSearchKeys(aliasMap, entries.map((e) => e?.horse_name));
  const keyMap = new Map([...canonByKey].map(([k, canon]) => [k, normalizeName(canon)]));
  if (!keyMap.size) return ({ condition: null, horses: {}, pedigree: {} });

  // 父・母(馬柱の馬の列に出す。2026-10-03追加)。horses(馬情報マスタ)に保存済みの分だけを返し、
  // netkeiba への取得はしない(未登録は画面側で「不明」)。horses.horse_key は正しい馬名の
  // horseAliasKeyOf で、canonByKey のキーと同じ。キー数は出走頭数。重賞の特別登録を手で入れると上限が無い(2026-10-15)ため90件ずつ。
  const pedigree = {};
  const masterKeys = [...canonByKey.keys()];
  const masterRows = [];
  for (let i = 0; i < masterKeys.length; i += 90) {
    const keys = masterKeys.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT horse_key, sire, dam FROM horses WHERE horse_key IN (${keys.map(() => "?").join(",")})`
    ).bind(...keys).all();
    masterRows.push(...(results || []));
  }
  for (const r of masterRows) {
    const name = keyMap.get(r.horse_key);
    if (name) pedigree[name] = { sire: r.sire || null, dam: r.dam || null };
  }

  // 今回のコース種別・距離が未登録なら「同条件」を決められないため持ちタイムは空で返す。
  if (!race.course_type || !race.distance || !race.race_date) {
    return ({ condition: null, horses: {}, pedigree });
  }
  const condition = { track: race.track || null, course_type: race.course_type, distance: race.distance };

  const searchKeys = [...searchKeyToKey.keys()];
  // 出走馬の馬名+逆引きエイリアス。特別登録では頭数に上限が無いため90件ずつ(+2)
  // 2026-10-16: 同じ芝ダの走をすべて読む(以前は同じ距離だけ → 同じ距離+同じ競馬場の ±200m)。初コースの馬は過去5走を換算して使うため。
  // 読む行は変わらない(horse_key のインデックスで出走馬の走を引いてから、レースの列で絞る)。並びは JS で付ける
  // (ORDER BY を付けると別のインデックスが選ばれて絞り込みが効かなくなることがあるため。CLAUDE.md「D1の問い合わせ」)
  const results = [];
  const d = Number(race.distance);
  for (let i = 0; i < searchKeys.length; i += 90) {
    const keysChunk = searchKeys.slice(i, i + 90);
    const placeholders = keysChunk.map(() => "?").join(",");
    const { results: chunkRows } = await env.DB.prepare(
      `SELECT rr.horse_key, rr.time_text, rr.final_furlong_time, rr.finish_position, rr.weight_carried, rr.jockey,
              r.race_date, r.race_number, r.track, r.race_name, r.track_condition, r.distance
         FROM race_results rr
         JOIN races r ON r.id = rr.race_id
        WHERE rr.horse_key IN (${placeholders})
          AND rr.status = 'finished'
          AND r.course_type = ?
          AND r.race_date < ?`
    ).bind(...keysChunk, race.course_type, race.race_date).all();
    results.push(...(chunkRows || []));
  }

  // 騎手名は表示用なのでエイリアスを2分使い回す版で正しい表記へ寄せる(_lib/memo-cache.js)。
  const jockeyAliasMap = await loadJockeyAliasMapCached(env.DB);

  // 補正タイム(2026-10-12追加。docs/design/data-search.md「競馬場傾向タブ」): 全場・同距離の各走を、
  // 競馬場・馬場の補正値で「今回の競馬場・良馬場」のタイムに換算し、換算後が最速の走を corrected に入れる。
  // 補正値は勝ちタイムの小さいキャッシュ(race_time_cache。約20行。同じ実行環境で60秒使い回す)から全クラスの勝ちタイムで出す。
  // 2026-10-13: 当初は集計用の小さいキャッシュ race_lineup_cache を読んでいたが、読み込みのCPU時間が約9ミリ秒と
  // 無料枠の上限(10ミリ秒)に近かったため、必要な列だけの別キャッシュにした。
  const [raceTimes, distanceRatios] = await Promise.all([getRaceTimes(env.DB), getDistanceRatios(env.DB)]);
  const targetTrends = buildTrackTrends(raceTimes, { courseType: race.course_type, distance: race.distance });
  const offsets = trackTimeOffsets(targetTrends);
  // 距離が違う走の換算(2026-10-16): 総合推奨馬と同じ convertTime に、芝ダ・距離ごとの補正値を作る courseOf だけを渡す
  const timeCtx = { courseOf: makeCourseOf(raceTimes) };
  // 斤量の補正(2026-10-15。_lib/race-factors.js の weightAdjOf): (今回の斤量 − その走の斤量)× 1kgあたりの秒数(設定。既定0.1)。
  // 今回の斤量は出走馬表の weight_carried。どちらかが無ければ補正しない
  const { weight_sec_per_kg: secPerKg } = await getPaceScoreSettings(env.DB);
  const todayKgByName = new Map();
  for (const e of entries) {
    const n = e?.horse_name ? keyMap.get(horseAliasKeyOf(applyHorseAliasMap(aliasMap, e.horse_name))) : null;
    if (n && e.weight_carried != null) todayKgByName.set(n, e.weight_carried);
  }

  // そのタイムを出した走の情報。run_last3f・weight_carried・jockey は2026-10-12追加(展開・時計タブの表で表示)
  const timeInfo = (row, sec, base) => {
    const runL3 = Number(row.final_furlong_time);
    const w = Number(row.weight_carried);
    return {
      time_text: row.time_text, seconds: sec, run_last3f: row.final_furlong_time != null && runL3 > 0 ? runL3 : null,
      weight_carried: row.weight_carried != null && w > 0 ? w : null,
      jockey: row.jockey ? jockeyDisplayName(applyJockeyAliasMap(jockeyAliasMap, row.jockey)) : null,
      ...base,
    };
  };

  // 1つの走を集計枠(all / track)へ反映する。最速タイム・最速上がりはそれぞれ別の走でもよい。
  const consider = (slot, row, base) => {
    const sec = timeTextToSeconds(row.time_text);
    if (sec != null && (!slot.time || sec < slot.time.seconds)) {
      slot.time = timeInfo(row, sec, base);
    }
    const l3 = Number(row.final_furlong_time);
    if (row.final_furlong_time != null && Number.isFinite(l3) && l3 > 0 && (!slot.last3f || l3 < slot.last3f.last3f)) {
      slot.last3f = { last3f: l3, ...base };
    }
  };

  const horses = {};
  const candsByName = new Map(); // 馬名 -> 補正タイムの候補の走
  for (const row of results || []) {
    const entryKey = searchKeyToKey.get(row.horse_key);
    const name = entryKey && keyMap.get(entryKey);
    if (!name) continue;
    if (!horses[name]) {
      horses[name] = { all: { time: null, last3f: null }, track: { time: null, last3f: null }, corrected: null };
    }
    const base = {
      race_date: row.race_date,
      track: row.track || null,
      race_name: row.race_name || null,
      track_condition: row.track_condition || null,
      finish_position: row.finish_position ?? null,
    };
    const runDist = Number(row.distance);
    const sameDistance = runDist === d;
    // 持ちタイム(馬柱の列)は同じ距離の走だけ(2026-10-16 に同じ競馬場の ±200m の走も読むようにしたため)
    if (sameDistance) {
      consider(horses[name].all, row, base);
      if (race.track && row.track === race.track) consider(horses[name].track, row, base);
    }

    const sec = timeTextToSeconds(row.time_text);
    // 海外の走(2026-12-28)は補正タイム順位に使わない(総合推奨馬の補正タイムと同じ。docs/design/overseas-runs.md)
    if (sec != null && race.track && !isOverseasTrack(row.track)) {
      const cond = normalizeTrackConditionText(row.track_condition);
      const sameTrack = row.track === race.track;
      let c;
      if (sameDistance) {
        c = correctRunTime(sec, { runTrack: row.track, runCondition: cond, targetTrack: race.track }, offsets);
      } else {
        // 距離が違う走: 総合推奨馬と同じ換算(_lib/race-factors.js の convertTime。同じ競馬場なら同じ馬の組の比
        // → その競馬場の勝ちタイムの平均の比〈2026-10-18 から距離の比と平均しない〉、ほかの競馬場は競馬場・馬場の補正と全場の勝ちタイムの比)
        const seconds = Math.round(convertTime(timeCtx, sec, { track: row.track, course_type: race.course_type, distance: runDist, track_condition: row.track_condition }, race, distanceRatios) * 100) / 100;
        c = { seconds, adj: Math.round((seconds - sec) * 100) / 100, partial: false };
      }
      const kgAdj = weightAdjOf(todayKgByName.get(name), row.weight_carried, secPerKg);
      const corrected = Math.round((c.seconds + kgAdj) * 100) / 100;
      // 候補として持っておき、最後に選ぶ(下の pickTimeRuns)。
      //   sameCourse: 今回のコースの走(経験のある馬はこれだけを使う。2026-11-02)。それ以外は初コースの馬の過去5走だけで使う
      //   run_distance: 距離を換算した走ならその距離、run_track_converted: ほかの競馬場の別の距離を換算した走(画面の表示用)
      (candsByName.get(name) || candsByName.set(name, []).get(name)).push({
        tier: 1, c: corrected, date: String(row.race_date), num: Number(row.race_number) || 0, kgAdj,
        sameCourse: sameTrack && sameDistance,
        info: { ...timeInfo(row, sec, base), corrected_seconds: corrected, adj: c.adj, partial: c.partial, kg_adj: kgAdj, today_weight: todayKgByName.get(name) ?? null,
          run_distance: sameDistance ? null : runDist },
      });
    }
  }
  // 補正タイム(_lib/race-factors.js の pickTimeRuns。総合推奨馬と同じ選び方):
  //   今回の競馬場で今回の距離を走ったことがある馬 → 直近1年のそのコースの走(無ければ全期間)の
  //     最遅だけを除いた平均(2026-11-02。最速は除かない。以前は同じ距離〈全場〉+同じ競馬場の ±200m+直近2走の最速と最遅を除いた平均)
  //   ない馬(初コース) → 同じ芝ダの過去5走(期間は問わない)をすべて換算し、最速と最遅を除いた平均(2026-10-16 ユーザー要望)
  // corrected_seconds は平均、そのほかの項目(元のタイム・競馬場・馬場・補正・斤量・その走)は使った中の最速の走。
  // runs_used: 平均に使った走数、runs_total: 対象の走数、recent_only: 直近1年だけで出したか、mode: "course" | "last"(初コース)
  for (const [name, cands] of candsByName) {
    // 2026-11-02: 今回のコースを走ったことがある馬は、そのコースの走だけ(_lib/race-factors.js の computeRaceFactors と同じ)。
    // 以前は同じ距離(全場)・同じ競馬場の ±200m・直近2走(2026-10-25〜)も混ぜていた
    const courseRuns = cands.filter((r) => r.sameCourse);
    const ranCourse = courseRuns.length > 0;
    const newestFirst = [...cands].sort((a, b) => b.date.localeCompare(a.date) || b.num - a.num);
    // 2026-11-08: 同コースの走がある馬は、同コースの平均と過去5走の換算の平均を TIME_SAME_COURSE_WEIGHT : 1 で混ぜる(mode "mix")
    const lastPool = newestFirst.slice(0, PAST_RUNS_FOR_NEW_COURSE);
    const sel = ranCourse ? pickTimeRuns(courseRuns, race.race_date, { dropFastest: false }) : pickTimeRuns(lastPool, race.race_date, { recent: false });
    if (!sel) continue;
    const lastSel = ranCourse && Number.isFinite(TIME_SAME_COURSE_WEIGHT) ? pickTimeRuns(lastPool, race.race_date, { recent: false }) : null;
    const time = lastSel ? (TIME_SAME_COURSE_WEIGHT * sel.time + lastSel.time) / (TIME_SAME_COURSE_WEIGHT + 1) : sel.time;
    const fastest = sel.runs[0].info;
    const from = addMonthsIso(race.race_date, -TIME_RECENT_MONTHS);
    horses[name].corrected = {
      ...fastest,
      corrected_seconds: Math.round(time * 100) / 100,
      fastest_seconds: fastest.corrected_seconds,
      runs_used: sel.used, runs_total: sel.total,
      recent_only: ranCourse && courseRuns.some((r) => r.date >= from),
      mode: lastSel ? "mix" : ranCourse ? "course" : "last",
      ...(lastSel ? { course_seconds: Math.round(sel.time * 100) / 100, last_seconds: Math.round(lastSel.time * 100) / 100, last_used: lastSel.used, last_total: lastSel.total, same_weight: TIME_SAME_COURSE_WEIGHT } : {}),
    };
  }

  return ({ condition, horses, pedigree });
}
