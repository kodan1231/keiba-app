// レース一覧用の軽いキャッシュ(races_index_cache。2026-10-07追加)。
// races の「一覧に要る列」だけを持つ(出走馬 entries・着順 finish_order・払戻 payouts の中身は持たず、
// 「結果確定済みか」「払戻レートがあるか」「出走頭数」「馬番未確定の馬がいるか」の印だけを持つ)。
// 仕様・経緯は docs/design/data-model.md「レース一覧用の軽いキャッシュ」。
//
// 背景: races_cache(races の全カラム。2026-10-07時点で約10MB)を丸ごと解析する処理が、
// Cloudflare Workers のCPU時間上限を超えるようになった(exceededResources)。さらに予想登録画面・
// レース管理画面は全レース・全出走馬を丸ごと画面に送っており、利用者の通信量も大きかった。
// 一覧に要る列だけのこのキャッシュに切り替え、出走馬等はレース1件ぶんだけ GET /api/races/:id で取る。
//
// 保存形式(2026-10-08〜。1行= races.id の範囲1つ分。_lib/range-chunk-cache.js):
//   {"v":2,"r":[[id, race_date, track, race_number, race_name, race_base_name, course_type, distance,
//     class_flags, weight_type, weather, track_condition, post_time,
//     has_finish_order(0/1), has_payout_rates(0/1。2 = レースの取りやめ〈payouts.race_cancelled。2026-10-23〉), entry_count, has_unconfirmed_numbers(0/1)], ...]}
//   (2 は取りやめのレースの行を作り直したときだけ入る。それまでの行は取りやめのレースが無いので形の版〈v〉は上げない)
//   2026-12-19〜 v3: 行の末尾(RACE_INDEX_FIELDS の後ろ。RACE_INDEX_TOP3 番目)に着順の上位3頭の馬番の配列(着順が無ければ null)を足した。
//   購入一覧(GET /api/tickets の全件)が races を JOIN せずにこのキャッシュから着順・払戻の印を付けるため。
//   画面へ返す GET /api/races?index=1 では外す(RACE_INDEX_FIELDS の列だけ)。版を上げた後の全件の作り直しは約2万行
//   (本番で200レース分が201行。この形の json_each は読み取り行数にほとんど数えられない)
// 作り直しは DB から必要な列だけを読み、印は SQL(json_each 等)で計算する(大きなJSONを解析しない)。
// 保存の失敗は握りつぶす(best-effort)。無効化は DB トリガー(@STEP: range_chunk_caches。変わったレースの範囲の行だけ消す)。
// 2026-10-08: 以前は1行に詰められるだけ詰め、レースを1件変えると丸ごと作り直していた(1回約5.8万行の読み取り。
// json_each で展開した要素も読み取り行数に数えられる)。変わった範囲だけ作り直すようにした。

import { loadRangeChunks, rangeCondition, rangeIndexOf, patchRowsById, chunksSignature } from "./range-chunk-cache.js";

// 画面・APIに返すときの列名(保存形式の並びと同じ)
export const RACE_INDEX_FIELDS = [
  "id", "race_date", "track", "race_number", "race_name", "race_base_name", "course_type", "distance",
  "class_flags", "weight_type", "weather", "track_condition", "post_time",
  "has_finish_order", "has_payout_rates", "entry_count", "has_unconfirmed_numbers",
];
// 行の末尾の、画面へは返さない列(2026-12-19): 着順の上位3頭の馬番の配列か null
export const RACE_INDEX_TOP3 = RACE_INDEX_FIELDS.length;
const RACE_INDEX_VERSION = 3;

// キャッシュを読み、保存形式の配列(行の配列)を返す。並びは 開催日の新しい順→競馬場→R(以前の作り直しの SQL と同じ)。
// 戻り値の配列と行は使い回すので書き換えないこと(2026-11-18〜。絞り込みは filter 等で新しい配列を作る)
export async function getRaceIndexRows(db) {
  return (await getRaceIndexSnapshot(db)).rows;
}

// { rows, sig }。sig は中身の署名(同じ実行環境で、中身が前回と同じなら同じ値。_lib/range-chunk-cache.js の chunksSignature)。
// 2026-11-18: 並べ替え(約1.5万行)を中身が変わらない間は使い回す。GET /api/races?index=1 は sig で応答の本文・ETag も使い回す
let lastSnapshot = null;
export async function getRaceIndexSnapshot(db) {
  const chunks = await loadRangeChunks(db, "races_index_cache", buildRaceIndexChunks, { patch: patchRowsById, version: RACE_INDEX_VERSION }); // 変わったレースだけ差し替える(2026-10-16)
  const sig = chunksSignature(chunks);
  if (lastSnapshot && lastSnapshot.sig === sig) return lastSnapshot;
  const rows = [];
  for (const c of chunks) for (const r of c.r || []) rows.push(r);
  // [1]=race_date, [2]=track, [3]=race_number。SQLite の並び(文字コード順)と同じになるよう < で比べる
  rows.sort((a, b) =>
    a[1] === b[1] ? (a[2] === b[2] ? (a[3] ?? 0) - (b[3] ?? 0) : String(a[2] ?? "") < String(b[2] ?? "") ? -1 : 1)
      : String(a[1] ?? "") < String(b[1] ?? "") ? 1 : -1);
  lastSnapshot = { rows, sig };
  return lastSnapshot;
}

// 行(配列)をオブジェクトへ。サーバー内で使う側(購入履歴のコース付与・重賞検索等)向け。
export function raceIndexRowToObject(row) {
  const o = {};
  RACE_INDEX_FIELDS.forEach((f, i) => { o[f] = row[i]; });
  return o;
}

export async function getRaceIndex(db) {
  return (await getRaceIndexRows(db)).map(raceIndexRowToObject);
}

// SQL の json_array の文字列から、上位3頭の馬番(1以上の数)の配列。無ければ null
function top3Of(text) {
  if (!text) return null;
  try {
    const a = JSON.parse(text).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    return a.length ? a : null;
  } catch { return null; }
}

// 指定した範囲(null は全件)のレースを読み、範囲ごとの payload({ r: [行, ...] })にする。
async function buildRaceIndexChunks(db, indices) {
  const cond = rangeCondition("id", indices);
  const { results } = await db.prepare(
    `SELECT id, race_date, track, race_number, race_name, race_base_name, course_type, distance,
            class_flags, weight_type, weather, track_condition, post_time,
            CASE WHEN finish_order IS NOT NULL AND finish_order <> '' AND finish_order <> 'null' THEN 1 ELSE 0 END AS has_finish_order,
            CASE WHEN json_valid(payouts) AND json_extract(payouts, '$.race_cancelled') = 1 THEN 2
                 WHEN json_valid(payouts) AND EXISTS (
                   SELECT 1 FROM json_each(payouts)
                    WHERE key <> 'refunds' AND type = 'array' AND json_array_length(value) > 0)
                 THEN 1 ELSE 0 END AS has_payout_rates,
            CASE WHEN json_valid(entries) THEN json_array_length(entries) ELSE 0 END AS entry_count,
            CASE WHEN json_valid(entries) AND EXISTS (
                   SELECT 1 FROM json_each(entries)
                    WHERE json_extract(value, '$.horse_number') IS NULL)
                 THEN 1 ELSE 0 END AS has_unconfirmed_numbers,
            CASE WHEN json_valid(finish_order) AND json_type(finish_order) = 'array'
                 THEN json_array(json_extract(finish_order, '$[0]'), json_extract(finish_order, '$[1]'), json_extract(finish_order, '$[2]'))
                 END AS top3
       FROM races${cond ? ` WHERE ${cond.sql}` : ""}`
  ).bind(...(cond ? cond.binds : [])).all();
  const out = new Map();
  for (const r of results || []) {
    const i = rangeIndexOf(r.id);
    if (!out.has(i)) out.set(i, { r: [] });
    const row = RACE_INDEX_FIELDS.map((f) => (r[f] === undefined ? null : r[f]));
    row.push(top3Of(r.top3));
    out.get(i).r.push(row);
  }
  return out;
}

