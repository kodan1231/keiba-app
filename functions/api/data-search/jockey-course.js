import {
  jsonError,
  parsePositiveIntId,
  parseJsonSafe,
  getRaceLineups,
  loadJockeyAliasMapCached,
  applyJockeyAliasMap,
  jockeyAliasKeyOf,
  jockeyDisplayName,
  emptyRideCounts,
  addRide,
  finalizeRideCounts,
  popRatesOf,
  expectedRatesOf,
} from "../_shared.js";

// 予想登録画面「展開・時計」タブの「騎手の同コース成績」(2026-10-12追加)。
// GET /api/data-search/jockey-course?race_id=N
// そのレースに騎乗する各騎手の、同じ競馬場・芝ダ障・距離での成績(このレースより前の取り込み済み全期間)。
// 仕様は docs/design/screens.md「予想登録画面」の「展開・時計」。
// /api/data-search/ の下に置き、使用量が多い日の自動一時停止(service-guard の data_search)の対象にする。
//
// D1の読み取り: races を主キーで1行(出走馬・コース)+ 集計用の小さいキャッシュ race_lineup_cache
// (範囲〈200レース〉ごとの行。全部で約20行)+ 騎手名エイリアス(2分使い回し)。races / race_results は
// 全件SELECTしない。数え方は騎手検索タブ(forEachJockeyRide)と同じ: 出走した馬だけ・1〜3着以外は着外。
// 騎手名はエイリアスを通して名寄せする(見習い記号は jockeyAliasKeyOf で除く)。
//
// レスポンス: { condition: { track, course_type, distance } | null,
//   jockeys: [{ horse_number, waku_number, horse_name, jockey, stats: { rides, first, second, third, other,
//              winRate, quinellaRate, showRate, popRides, expWinRate, expShowRate, winDiff, showDiff } | null }] }(出走馬の並び。騎手が空欄の馬は stats: null) }
//   expWinRate・expShowRate: 人気から見込む単勝率・複勝率、winDiff・showDiff: 実際との差(人気の分かる騎乗 popRides だけで出す。2026-12-18。_lib/jockey-stats.js)
// (2026-10-12 に足した horse_numbers〈馬番別成績〉は、有利な馬番を race-factors で出すようになり使われなくなったため
//  2026-10-14 に外した)

export async function onRequestGet(context) {
  const { env, request } = context;
  const db = env.DB;
  const url = new URL(request.url);
  const { id: raceId, error } = parsePositiveIntId(url.searchParams.get("race_id"), "race_id");
  if (error) return error;

  const target = await db
    .prepare("SELECT id, race_date, track, course_type, distance, entries FROM races WHERE id = ?")
    .bind(raceId)
    .first();
  if (!target) return jsonError("レースが見つかりません", 404);

  const entries = (parseJsonSafe(target.entries, []) || []).filter((e) => e && e.horse_name && !e.scratched); // 出走取消(2026-10-15)は外す
  if (!target.track || !target.course_type || !target.distance) {
    return Response.json({ condition: null, jockeys: [] });
  }
  const condition = { track: target.track, course_type: target.course_type, distance: Number(target.distance) };

  const aliasMap = await loadJockeyAliasMapCached(db);
  const keyOf = (name) => jockeyAliasKeyOf(applyJockeyAliasMap(aliasMap, name));
  const counts = new Map(); // 騎手キー -> 集計
  for (const e of entries) {
    const k = e.jockey ? keyOf(e.jockey) : "";
    if (k && !counts.has(k)) counts.set(k, emptyRideCounts());
  }

  if (entries.length) {
    const lineups = await getRaceLineups(db);
    const keyCache = new Map(); // 生の騎手名 -> キー(同じ名前の変換は1回だけ)
    const rates = popRatesOf(lineups); // 人気から見込む率(2026-12-18。騎手検索タブと同じ)
    for (const r of lineups) {
      // .lineup は読んだときに展開されるので、コースで絞ってから読む(2026-10-14 CPU時間対策)
      if (
        r.track !== condition.track ||
        r.course_type !== condition.course_type ||
        Number(r.distance) !== condition.distance ||
        Number(r.id) === raceId ||
        !(String(r.race_date) < String(target.race_date)) ||
        !r.lineup
      ) continue;
      for (const [, jockey, pos, , , , , pop] of r.lineup) {
        if (!jockey) continue;
        let k = keyCache.get(jockey);
        if (k === undefined) {
          k = keyOf(jockey);
          keyCache.set(jockey, k);
        }
        const c = k && counts.get(k);
        if (c) addRide(c, pos, expectedRatesOf(rates, r.track, pop));
      }
    }
  }

  const jockeys = entries.map((e) => {
    const k = e.jockey ? keyOf(e.jockey) : "";
    return {
      horse_number: e.horse_number ?? null,
      waku_number: e.waku_number ?? null,
      horse_name: e.horse_name,
      jockey: e.jockey ? jockeyDisplayName(applyJockeyAliasMap(aliasMap, e.jockey)) : null,
      stats: k ? finalizeRideCounts(counts.get(k)) : null,
    };
  });
  return Response.json({ condition, jockeys });
}
