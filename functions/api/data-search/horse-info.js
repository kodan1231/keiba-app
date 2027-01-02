import {
  requireAdmin,
  readJsonBody,
  jsonError,
  horseAliasKeyOf,
  loadHorseAliasMap,
  applyHorseAliasMap,
  getHorseMasterRow,
  saveManualHorseInfo,
} from "../_shared.js";
import { runningStyleOf } from "../_lib/graded-race-search.js";
import { loadRacePace, racePaceOf } from "../_lib/race-pace.js";

// データ検索画面「馬情報検索」タブの詳細API。
//   GET  ?name=<馬名>  … 過去全出走履歴(race_results)+ 馬情報マスタ(horses。登録済みの分だけ)を返す。
//                        全ユーザー共有データの閲覧のため requireAdmin しない。
//   PUT  { name, ...editable fields } … 管理者専用。手動編集(data_source='manual')。
// 2026-10-08: netkeiba への自動取得(無ければ取得して保存)と、管理者の「netkeibaから再取得」(action: "refetch")を廃止した。
// 血統等は馬柱(5走)の取り込みで登録する(_lib/horse-master.js 冒頭の注記)。
//
// 馬名の突き合わせ・read側の設計は GET /api/races/:id/horse-history と同じ考え方
// (horse_key + horse_aliasesの逆引きキー集合をIN句で直接引く。対象は1頭ぶんの
// エイリアス数〈現実的には数件〉なので100バインド上限に抵触しない)。
// 詳細は docs/design/data-search.md「馬情報検索タブ」参照。

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function toMasterJson(row) {
  if (!row) return null;
  return {
    sire: row.sire || null,
    dam: row.dam || null,
    damSire: row.dam_sire || null,
    trainer: row.trainer || null,
    owner: row.owner || null,
    breeder: row.breeder || null,
    dataSource: row.data_source || null,
    fetchedAt: row.fetched_at || null,
    updatedAt: row.updated_at || null,
  };
}

async function resolveSearchKeys(db, name) {
  const aliasMap = await loadHorseAliasMap(db);
  const canonicalName = applyHorseAliasMap(aliasMap, name);
  const primaryKey = horseAliasKeyOf(canonicalName);
  if (!primaryKey) return null;
  const searchKeys = new Set([primaryKey]);
  for (const [aliasKey, canon] of aliasMap) {
    if (canon === canonicalName) searchKeys.add(aliasKey);
  }
  return { canonicalName, searchKeys: [...searchKeys] };
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const db = env.DB;
  const url = new URL(request.url);
  const name = (url.searchParams.get("name") || "").trim();
  if (!name) return jsonError("馬名を指定してください", 400);

  const resolved = await resolveSearchKeys(db, name);
  if (!resolved) return jsonError("馬名が不正です", 400);
  const { canonicalName, searchKeys } = resolved;

  const placeholders = searchKeys.map(() => "?").join(",");
  const { results: rows } = await db
    .prepare(
      `SELECT rr.horse_number, rr.status, rr.finish_position, rr.win_popularity, rr.jockey,
              rr.weight_carried, rr.body_weight, rr.body_weight_change, rr.time_text, rr.margin,
              rr.final_furlong_time, rr.corner_positions, rr.sex_age, rr.race_id,
              r.race_date, r.track, r.race_number, r.race_name, r.course_type, r.distance, r.track_condition,
              r.field_size AS race_field_size
         FROM race_results rr
         JOIN races r ON r.id = rr.race_id
        WHERE rr.horse_key IN (${placeholders})
        ORDER BY r.race_date DESC, r.race_number DESC`
    )
    .bind(...searchKeys)
    .all();

  const history = rows || [];

  // 対象レース(この馬の出走回数ぶん。現実的には数十件程度)の全頭の行をまとめて読み、出走頭数と
  // 実際のペースの目安(2027-01-02。_lib/race-pace.js)を出す。以前は頭数を COUNT(*) で数えており、読む行数は同じ。
  // IN句は90件ずつ分割する(1頭の出走回数は構造的に数百に達しうるため)。
  const raceIds = [...new Set(history.map((r) => r.race_id))];
  const ranByRaceId = new Map();
  for (const idsChunk of chunk(raceIds, 90)) {
    if (!idsChunk.length) continue;
    const ph = idsChunk.map(() => "?").join(",");
    const { results } = await db
      .prepare(
        `SELECT race_id, status, finish_position, time_text, final_furlong_time FROM race_results
          WHERE race_id IN (${ph}) AND status IN ('finished','stopped')`
      )
      .bind(...idsChunk)
      .all();
    for (const r of results || []) {
      if (!ranByRaceId.has(r.race_id)) ranByRaceId.set(r.race_id, []);
      ranByRaceId.get(r.race_id).push(r);
    }
  }
  const racePace = await loadRacePace(db).catch(() => null); // 読めなくても履歴は出す(ペースは「-」)
  // 海外の成績は本人の1行しか無いので、手で入れた頭数(races.field_size)を使う
  const fieldSizeOfRow = (r) => Math.max(ranByRaceId.get(r.race_id)?.length || 0, Number(r.race_field_size) || 0) || null;

  // 直近出走時点の性齢を「現在の性別・馬齢」として表示する(去勢等で性別が変わりうる
  // ため、常に最新のレースを正とする。docs/design/data-search.md参照)。
  let sex = null;
  let age = null;
  const latest = history[0];
  if (latest?.sex_age) {
    const m = String(latest.sex_age).match(/^(牡|牝|せん|セ|騸)(\d+)$/);
    if (m) {
      sex = m[1];
      age = Number(m[2]);
    }
  }

  const master = await getHorseMasterRow(db, horseAliasKeyOf(canonicalName));

  return Response.json({
    name: canonicalName,
    sex,
    age,
    ageAsOfRaceDate: latest?.race_date ?? null,
    master: toMasterJson(master),
    history: history.map((r) => ({
      race_date: r.race_date,
      track: r.track,
      race_number: r.race_number,
      race_name: r.race_name || null,
      course_type: r.course_type || null,
      distance: r.distance ?? null,
      track_condition: r.track_condition || null,
      status: r.status || "finished",
      finish_position: r.finish_position ?? null,
      field_size: fieldSizeOfRow(r),
      jockey: r.jockey || null,
      weight_carried: r.weight_carried ?? null,
      body_weight: r.body_weight ?? null,
      body_weight_change: r.body_weight_change || null,
      time_text: r.time_text || null,
      margin: r.margin || null,
      corner_positions: r.corner_positions || null,
      running_style: runningStyleOf(r.corner_positions, fieldSizeOfRow(r)), // 脚質(重賞検索・予想登録画面と同じ判定)
      race_pace: racePaceOf(racePace, r, ranByRaceId.get(r.race_id)), // 実際のペースの目安(ハイ・ミドル・スロー)。出せなければ null
      final_furlong_time: r.final_furlong_time ?? null,
      win_popularity: r.win_popularity ?? null,
    })),
  });
}

const EDITABLE_FIELDS = ["sire", "dam", "dam_sire", "trainer", "owner", "breeder"];

export async function onRequestPut(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;

  const { request, env } = context;
  const { data: body, error } = await readJsonBody(request);
  if (error) return error;

  const name = String(body?.name || "").trim();
  if (!name) return jsonError("馬名を指定してください", 400);

  if (body.action === "refetch") {
    return jsonError("netkeibaからの再取得は廃止しました。馬柱(5走)の取り込みで登録してください", 410);
  }

  const fields = {};
  for (const key of EDITABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      const v = body[key];
      fields[key] = v === "" || v === null || v === undefined ? null : String(v).trim();
    }
  }
  const row = await saveManualHorseInfo(env.DB, name, fields);
  return Response.json({ ok: true, master: toMasterJson(row) });
}
