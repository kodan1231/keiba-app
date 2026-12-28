import { parseJsonSafe } from "../../_lib/http.js";
import {
  parsePositiveIntId,
  jsonError,
  horseAliasKeyOf,
  loadHorseAliasMapCached,
  applyHorseAliasMap,
  buildHorseSearchKeys,
  memoizedKeyed,
  textFingerprint,
  loadGradedRaceMapCached,
  gradedRaceOf,
} from "../../_shared.js";
import { JRA_TRACKS } from "../../../../public/race-class.js";

// 予想登録画面(prediction.js)で、出走各馬の「過去成績(出走履歴)」を表示するための取得API。
// race_results(JRAレース結果PDF取込済みの馬単位の確定結果)を馬名で横断検索し、
// 今開いているレース自身を除く過去出走分を新しい順に最大5走まで返す。
//
// race_results / races はどちらも全ユーザー共有データのため、ログインしていれば
// 誰でも閲覧できる(races 本体・GET /api/races/:id/results と同じ扱い。requireAdmin しない)。
//
// 馬名の突き合わせ・read側の設計(2026-09-11。D1の日次行読み取り上限超過障害への対応):
//   以前は race_results を「今のレース以外」全件取得し、行ごとに horseAliasKeyOf で
//   正規化してメモリ突き合わせしていた(SQLiteはNFKCができないため)。これは race_results
//   が育つほど毎回ほぼ全件スキャンになり、GET1回あたり数十万行の読み取りに達して
//   D1無料枠の日次上限(500万行)超過の主因になった。
//   そこで race_results.horse_key(= horseAliasKeyOf(horse_name)。書き込み時に計算して
//   保存する列。docs/design/horse-aliases.md 参照)にインデックスを張り、出走各馬の
//   キーだけを WHERE horse_key IN (...) で直接引くようにした。
//   検索キーは「entry の正規化キー」に加えて「horse_aliases 側でそのentryの正しい馬名を
//   指しているエイリアスキー(逆引き)」も含める。これにより、race_results 側がまだ
//   旧表記のまま(horse_key が旧表記のキー)でも一致する(既存データの一括補正前でも動く)。
//   バインド数は「出走馬(最大18頭程度)× (1 + その馬のエイリアス数)」で自然に
//   100バインド上限内に収まる(CLAUDE.md の不変条件参照)。
//   馬ごとに最大5走までは ROW_NUMBER() OVER (PARTITION BY horse_key ...) でSQL側に
//   絞らせる(欠番なく直近5走)。field_size(出走頭数)・勝ち馬名は行ごとの相関サブクエリをやめ、
//   対象レース(最大でも出走馬数×5走ぶん)だけの1本の問い合わせにまとめた。
//
// レスポンスのキーはクライアント(prediction.js の normalizeHorseName=空白を半角1つに畳む)
// が引ける形にする。

const normalizeName = (v) => String(v ?? "").replace(/[　\s]+/g, " ").trim();
const MAX_PAST_RACES_PER_HORSE = 5;

// D1の「1クエリ100バインドパラメータ」上限に備えたチャンク分割(CLAUDE.md参照)。
// 本APIでは実質発生しない規模だが、field_size集計用のrace_id集合(出走馬数×5走)は
// 理論上90に達し得るため、念のためチャンク化しておく。
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// 馬柱表示の「勝ち馬/2着馬名(着差)」。netkeiba の馬柱と同じく、自分が1着なら2着馬名と
// その着差、それ以外は勝ち馬名と自分の着差を返す。
function rivalOf(row, top) {
  if (!top) return null;
  if (row.finish_position === 1) {
    return top.second ? { horse_name: top.second.horse_name, margin: top.second.margin } : null;
  }
  return top.first && top.first.horse_name !== row.horse_name
    ? { horse_name: top.first.horse_name, margin: row.margin || null }
    : null;
}

export async function onRequestGet(context) {
  const { env, params } = context;
  const { id: raceId, error } = parsePositiveIntId(params.id);
  if (error) return error;

  const race = await env.DB.prepare("SELECT entries, race_date, track FROM races WHERE id = ?").bind(raceId).first();
  if (!race) return jsonError("レースが見つかりません", 404);

  // ?debug=1(切り分け用)は race_results の全件を数え、馬ごとに部分一致で全件を探す(1回で数十万〜百万行超の読み取り)ため、
  // 管理者だけに限る(2026-10-16。以前はログインしていれば誰でも呼べた)
  const url = new URL(context.request.url);
  const debug = url.searchParams.get("debug") === "1" && context.data?.isAdmin === true;
  // ?track=1(2026-12-12 ユーザー要望。予想登録画面「出走馬」の「同競馬場」タブ): このレースと同じ競馬場の走だけで、新しい順に最大5走。
  //   読む行は通常(直近5走)と同じ(出走馬の horse_key の全過去走を読み ROW_NUMBER で絞る。競馬場は JOIN した races の行で判定)。
  //   タブを開いたときだけ1回呼ぶ。応答の形は通常と同じ
  const sameTrack = url.searchParams.get("track") === "1" ? String(race.track || "").trim() || null : null;
  // ?wet=1(2026-12-24 ユーザー要望。「出走馬」の「道悪」タブ): 良以外(稍重・重・不良。馬場の無い走は除く)の走だけで、新しい順に最大5走と、
  //   良以外の全部の走の芝・ダート・障害ごとの着別度数。読む行は通常と同じ(全過去走を読み ROW_NUMBER で絞るのは同じで、5走に絞る前の行で数える)。
  //   タブを開いたときだけ1回呼ぶ。応答は { history: 通常と同じ形, wet_summary: { 馬名: { 芝: [1着,2着,3着,4着以下], … } } }
  if (url.searchParams.get("wet") === "1") {
    const body = await memoizedKeyed(`horse_history_wet:${raceId}:${race.race_date || ""}:${textFingerprint(race.entries)}`, async () => {
      const r = await buildHistory(env, raceId, race, null, true);
      return { history: r.out, wet_summary: r.wetSummary };
    }, 60 * 1000);
    return Response.json(body);
  }
  if (sameTrack) {
    const body = await memoizedKeyed(`horse_history_track:${raceId}:${race.race_date || ""}:${sameTrack}:${textFingerprint(race.entries)}`, async () => (await buildHistory(env, raceId, race, sameTrack)).out, 60 * 1000);
    return Response.json(body);
  }
  if (!debug) {
    // 同じ実行環境で60秒、同じレース・同じ出走馬表の結果を使い回す(2026-10-16。D1 の負荷軽減。週末は同じレースを何人も開く)。
    // 出走馬表が変われば名前が変わる。他のレースの結果の取り込みは最大60秒遅れて反映される
    const body = await memoizedKeyed(`horse_history:${raceId}:${race.race_date || ""}:${textFingerprint(race.entries)}`, async () => (await buildHistory(env, raceId, race)).out, 60 * 1000);
    return Response.json(body);
  }
  const { entries, keyMap, searchKeys, aliasMap, rows } = await buildHistory(env, raceId, race);

  // ?debug=1: 過去成績が空になる原因の切り分け用。
  {
    const totalRR = await env.DB.prepare("SELECT COUNT(*) AS n FROM race_results").first();
    // 出走各馬の先頭3文字で race_results.horse_name を部分一致検索し、実際の馬名・
    // 出走レース・突き合わせ成否を返す(表記ゆれ or 未取込 の切り分け)。
    const likeSamples = {};
    for (const [key, displayName] of keyMap) {
      const head = displayName.replace(/[　\s]+/g, "").slice(0, 3);
      if (!head) continue;
      const { results: hits } = await env.DB.prepare(
        `SELECT rr.horse_name, rr.race_id, r.race_date, r.track, r.race_number
           FROM race_results rr LEFT JOIN races r ON r.id = rr.race_id
          WHERE rr.horse_name LIKE ? LIMIT 5`
      ).bind(`%${head}%`).all();
      likeSamples[displayName] = (hits || []).map((h) => ({
        name: h.horse_name,
        matchesKey: horseAliasKeyOf(applyHorseAliasMap(aliasMap, h.horse_name)) === key,
        race: `${h.race_date || "?"} ${h.track || "?"}${h.race_number || "?"}R (race_id ${h.race_id})`,
      }));
    }
    return Response.json({
      _debug: {
        raceId,
        entryHorseNames: entries.map((e) => e?.horse_name ?? null),
        matchKeys: [...keyMap.entries()].map(([k, v]) => ({ key: k, display: v })),
        searchKeys,
        aliasCount: aliasMap.size,
        raceResultsTotalRows: totalRR?.n ?? 0,
        rankedRowsFetched: rows.length,
        looseLikeSamplesByHead3: likeSamples,
      },
    });
  }
}

// 出走各馬の直近5走を引いて、画面に返す形(out)にする。?debug=1 の切り分け用に途中の値も返す
// sameTrack: 競馬場名(?track=1 のとき)。指定するとその競馬場の走だけで直近5走
// wet: true(?wet=1 のとき)なら良以外の馬場の走だけで直近5走、wetSummary に良以外の着別度数
async function buildHistory(env, raceId, race, sameTrack = null, wet = false) {
  const entries = parseJsonSafe(race.entries, []);

  const aliasMap = await loadHorseAliasMapCached(env.DB);

  // 突き合わせキー(正規化) -> レスポンスのキー(= クライアント突き合わせ用の正規化名)、
  // race_results.horse_key が取り得る値 -> その馬のkeyMapキー(検索キー集合)。
  // 逆引きエイリアスキーを含めた組み立ては _lib/horse-alias.js の buildHorseSearchKeys
  // (2026-10-02に切り出し。重賞検索タブと共用)。
  const { canonByKey, searchKeyToKey: searchKeyToEntryKey } = buildHorseSearchKeys(
    aliasMap,
    entries.map((e) => e?.horse_name)
  );
  const keyMap = new Map([...canonByKey].map(([k, canon]) => [k, normalizeName(canon)]));
  if (!keyMap.size) return { out: {}, wetSummary: {}, entries, keyMap, searchKeys: [], aliasMap, rows: [] };

  const searchKeys = [...searchKeyToEntryKey.keys()];
  // 出走各馬について、直近5走(欠番なく)だけをSQL側で確定する。
  // IN句のキー数は出走馬の馬名+逆引きエイリアス。重賞の特別登録を手で入れると頭数に上限が無い(2026-10-15)ため、
  // 90件ずつ(+レースID 1)に分ける。直近5走は馬ごと(PARTITION BY horse_key)なので分けても結果は同じ
  const rankedRows = [];
  // 2026-11-13: そのレースの開催日より前の走だけ(過去のレースを開いたとき、そのレース時点の過去5走を出す。
  // 以前は今日までの最新5走で、後のレースが並んでいた)。同じ日に2走はしないので「日付が前」で足りる。
  // 持ちタイム(horse-best.js)・総合推奨馬はもともと開催日より前だけ。開催日の無いレースは今までどおり全部から
  const beforeDate = race.race_date || null;
  for (const keysChunk of chunk(searchKeys, 90)) {
    if (!keysChunk.length) continue;
    const placeholders = keysChunk.map(() => "?").join(",");
    const { results: chunkRows } = await env.DB.prepare(
      `WITH ranked AS (
         SELECT rr.horse_key, rr.horse_name, rr.status, rr.finish_position, rr.win_popularity,
                rr.jockey, rr.weight_carried, rr.body_weight, rr.body_weight_change,
                rr.time_text, rr.margin, rr.final_furlong_time, rr.corner_positions, rr.sex_age, rr.race_id,
                rr.horse_number, rr.rating,
                r.race_date, r.track, r.race_number, r.race_name, r.course_type, r.distance,
                r.track_condition, r.weather, r.class_flags, r.field_size AS race_field_size,
                ROW_NUMBER() OVER (
                  PARTITION BY rr.horse_key
                  ORDER BY r.race_date DESC, r.race_number DESC
                ) AS rn
           FROM race_results rr
           JOIN races r ON r.id = rr.race_id
          WHERE rr.horse_key IN (${placeholders})
            AND rr.race_id <> ?${beforeDate ? "\n            AND r.race_date < ?" : ""}${sameTrack ? "\n            AND r.track = ?" : ""}${wet ? "\n            AND r.track_condition IS NOT NULL AND r.track_condition NOT IN ('', '良')" : ""}
       )
       SELECT * FROM ranked${wet ? "" : ` WHERE rn <= ${MAX_PAST_RACES_PER_HORSE}`}
       ORDER BY horse_key, race_date DESC, race_number DESC`
    ).bind(...keysChunk, raceId, ...(beforeDate ? [beforeDate] : []), ...(sameTrack ? [sameTrack] : [])).all();
    rankedRows.push(...(chunkRows || []));
  }

  // 道悪(wet)は5走に絞る前の全部の行で着別度数を数えてから、5走に絞る(数える行は増えない。読む行は通常と同じ)
  const wetSummary = {};
  if (wet) {
    for (const row of rankedRows) {
      const entryKey = searchKeyToEntryKey.get(row.horse_key);
      const displayKey = entryKey && keyMap.get(entryKey);
      if (!displayKey || (row.status !== "finished" && row.status !== "stopped")) continue; // 取消・除外は数えない。中止は4着以下
      const ct = String(row.course_type || "");
      const surface = ct.includes("障") ? "障害" : ct.includes("ダ") ? "ダート" : "芝";
      const s = (wetSummary[displayKey] ||= {});
      const c = (s[surface] ||= [0, 0, 0, 0]);
      const pos = row.status === "finished" ? Number(row.finish_position) : 0;
      c[pos >= 1 && pos <= 3 ? pos - 1 : 3] += 1;
    }
  }
  const rows = wet ? rankedRows.filter((r) => r.rn <= MAX_PAST_RACES_PER_HORSE) : rankedRows;

  // field_size(出走頭数)と、勝ち馬・2着馬(馬柱表示の「勝ち馬/2着馬名」用)を、
  // 対象レースぶんだけ一括で引く。race_id の数は「出走馬数 × 5走」(18頭なら最大90。特別登録ではそれ以上)で、
  // 下の90件チャンクで分ける(CLAUDE.md「IN句のバインド数」)。
  // 2026-10-03: 以前は COUNT(*) ... GROUP BY race_id で頭数だけを数えていたが、馬柱表示の
  // 追加で勝ち馬名も要るため、同じ行(対象レースの race_results 全頭)を読んでメモリで
  // 数える形に変えた。読む行は COUNT のときと同じ(race_id インデックスで該当レースの全頭)。
  const raceIdsNeeded = [...new Set(rows.map((r) => r.race_id))];
  const fieldSizeByRaceId = new Map();
  const topByRaceId = new Map(); // race_id -> { first: {horse_name, margin}, second: {...} }
  for (const idsChunk of chunk(raceIdsNeeded, 90)) {
    if (!idsChunk.length) continue;
    const ph = idsChunk.map(() => "?").join(",");
    const { results } = await env.DB.prepare(
      `SELECT race_id, status, finish_position, horse_name, margin
         FROM race_results
        WHERE race_id IN (${ph})`
    ).bind(...idsChunk).all();
    for (const r of results || []) {
      if (r.status === "finished" || r.status === "stopped") {
        fieldSizeByRaceId.set(r.race_id, (fieldSizeByRaceId.get(r.race_id) || 0) + 1);
      }
      if (r.finish_position === 1 || r.finish_position === 2) {
        if (!topByRaceId.has(r.race_id)) topByRaceId.set(r.race_id, {});
        const t = topByRaceId.get(r.race_id);
        const slot = r.finish_position === 1 ? "first" : "second";
        // 同着で複数いる場合は先に見つかった1頭を使う。
        if (!t[slot]) t[slot] = { horse_name: r.horse_name || null, margin: r.margin || null };
      }
    }
  }

  // 2026-12-17: 中央の走は重賞一覧と突き合わせ、当たれば格(G1〜G3・J・G)を graded で返す(public/race-class.js が使う)。
  // 2026-12-15 より前の取り込みは条件の文字に G の語が無く、ジャパンカップ等が「OP」と出ていたため。
  // 重賞一覧は使い回しの写し(1〜2行。2分)を読むだけで、行ごとの問い合わせはしない
  let gradedMap = null;
  try { gradedMap = await loadGradedRaceMapCached(env.DB); } catch { gradedMap = null; }
  const gradedOfRow = (row) => {
    if (!gradedMap || !JRA_TRACKS.includes(String(row.track || "").trim())) return null;
    const g = gradedRaceOf(gradedMap, row);
    return g ? { grade: g.grade, is_jump: !!g.is_jump } : null;
  };

  const out = {};
  for (const row of rows) {
    const entryKey = searchKeyToEntryKey.get(row.horse_key);
    const displayKey = entryKey && keyMap.get(entryKey);
    if (!displayKey) continue;
    if (!out[displayKey]) out[displayKey] = [];
    out[displayKey].push({
      race_date: row.race_date,
      track: row.track,
      race_number: row.race_number,
      race_name: row.race_name || null,
      class_flags: row.class_flags || null, // レースの格の表示・昇級/降級(2026-12-15。public/race-class.js。読む行は同じ)
      graded: gradedOfRow(row), // 重賞一覧で当たった格 { grade, is_jump } | null(2026-12-17)
      course_type: row.course_type || null,
      distance: row.distance ?? null,
      status: row.status || "finished",
      finish_position: row.finish_position ?? null,
      // 海外のレース(2026-12-28)は日本の馬の結果しか無いので、管理画面「海外の成績」で入れた頭数(races.field_size)を使う
      field_size: Number(row.race_field_size) > 0 ? Number(row.race_field_size) : fieldSizeByRaceId.get(row.race_id) ?? null,
      win_popularity: row.win_popularity ?? null,
      jockey: row.jockey || null,
      weight_carried: row.weight_carried ?? null,
      body_weight: row.body_weight ?? null,
      body_weight_change: row.body_weight_change || null,
      time_text: row.time_text || null,
      margin: row.margin || null,
      final_furlong_time: row.final_furlong_time ?? null,
      // 個別コーナー通過順位(生テキスト。例 "3-3-2-1")。2026-10-03追加。
      corner_positions: row.corner_positions || null,
      // 以下は馬柱表示(近5走)用に2026-10-03追加。
      horse_number: row.horse_number ?? null,
      // レーティング(Rt。2026-12-12。JRA公式PC版の結果の一部のレースだけ。実績タブの「Rt順」)
      rating: row.rating ?? null,
      track_condition: row.track_condition || null,
      weather: row.weather || null,
      // 相手馬: 自分が1着なら2着馬(着差は2着馬側の着差)、それ以外は勝ち馬(着差は自分の着差)。
      // 勝ち馬・2着馬が取れない(race_results が不完全な)レースは null。
      rival: rivalOf(row, topByRaceId.get(row.race_id)),
    });
  }

  return { out, wetSummary, entries, keyMap, searchKeys, aliasMap, rows };
}
