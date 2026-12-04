import { readJsonBody, parsePositiveIntId, jsonError } from "../_shared.js";
import { keyRaceTypeOf } from "../_lib/key-race.js";

const ALLOWED_MARKS = new Set(["◎", "○", "▲", "△", "☆", "✓", "消"]); // ✓ は 2026-12-04 追加(public/prediction.js の MARKS と揃える)

function normalizeMarks(marks) {
  if (!Array.isArray(marks)) return null;
  // 1頭につき予想印は1つまで。同一馬番が複数回渡された場合は、配列内で最後に
  // 指定されたものを採用する(フロント側はドロップダウンで1頭1印になるよう作られているが、
  // APIとしても2重に保証しておく)。
  const byHorse = new Map();

  for (const item of marks) {
    const horseNumber = Number(item?.horse_number);
    const mark = String(item?.mark || "");

    if (!Number.isInteger(horseNumber) || horseNumber < 1) {
      return null;
    }
    if (!ALLOWED_MARKS.has(mark)) {
      return null;
    }
    byHorse.set(horseNumber, mark);
  }

  return Array.from(byHorse, ([horse_number, mark]) => ({ horse_number, mark }));
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const userId = context.data.userId;
  const url = new URL(request.url);

  // race_id を指定しないリクエストは、馬券購入画面のレース一覧(buy.js)が
  // 「勝負レースにしているか」をまとめて判定するための一覧取得モード
  // (horse-notes.js の race_id 省略時と同じ考え方)。
  // 2026-12-05〜 種類(★・堅・荒・見)も返す: key_races { レースID: 種類 }。is_key_race は 0 なし・1以上が勝負レース(_lib/key-race.js)。
  // 読み取りは自分の勝負レースの行だけ(部分インデックス idx_prediction_notes_user_key_any。@STEP: key_race_types)
  if (!url.searchParams.has("race_id")) {
    const { results } = await env.DB.prepare(
      "SELECT race_id, is_key_race FROM prediction_notes WHERE user_id = ? AND is_key_race > 0"
    ).bind(userId).all();
    const rows = results || [];
    return Response.json({
      race_ids: rows.map((r) => r.race_id),
      key_races: Object.fromEntries(rows.map((r) => [r.race_id, keyRaceTypeOf(r.is_key_race)])),
    });
  }

  const { id: raceId, error } = parsePositiveIntId(url.searchParams.get("race_id"), "race_id");
  if (error) return error;

  const race = await env.DB.prepare(
    "SELECT id, entries FROM races WHERE id = ?"
  ).bind(raceId).first();

  if (!race) {
    return jsonError("レースが見つかりません", 404);
  }

  const [note, marksResult] = await Promise.all([
    env.DB.prepare(
      "SELECT memo, is_key_race, created_at, updated_at FROM prediction_notes WHERE race_id = ? AND user_id = ?"
    ).bind(raceId, userId).first(),
    env.DB.prepare(
      "SELECT horse_number, mark, created_at, updated_at FROM prediction_marks WHERE race_id = ? AND user_id = ? ORDER BY horse_number"
    ).bind(raceId, userId).all(),
  ]);

  return Response.json({
    race_id: raceId,
    memo: note?.memo || "",
    is_key_race: Boolean(note?.is_key_race),
    key_race: keyRaceTypeOf(note?.is_key_race), // 2026-12-05〜 "" | "★" | "堅" | "荒" | "見"
    marks: marksResult.results || [],
    updated_at: note?.updated_at || null,
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const userId = context.data.userId;

  const { data, error } = await readJsonBody(request);
  if (error) return error;

  const marks = normalizeMarks(data?.marks);
  const memo = typeof data?.memo === "string" ? data.memo.trim() : "";

  const { id: raceId, error: raceIdError } = parsePositiveIntId(data?.race_id, "race_id");
  if (raceIdError) return raceIdError;
  if (!marks) {
    return jsonError("予想印の形式が不正です");
  }
  if (memo.length > 5000) {
    return jsonError("予想メモは5000文字以内で入力してください");
  }

  const race = await env.DB.prepare(
    "SELECT id, entries FROM races WHERE id = ?"
  ).bind(raceId).first();

  if (!race) {
    return jsonError("レースが見つかりません", 404);
  }

  let entries;
  try {
    entries = JSON.parse(race.entries || "[]");
  } catch {
    return jsonError("レースの出走馬データが不正です", 500);
  }

  const validHorseNumbers = new Set(
    entries
      .map((entry) => Number(entry?.horse_number))
      .filter((n) => Number.isInteger(n) && n > 0)
  );

  if (marks.some((item) => !validHorseNumbers.has(item.horse_number))) {
    return jsonError("登録されていない馬番に予想印が付いています");
  }

  const now = new Date().toISOString();

  // 変わった馬の印だけ書く(2026-10-16。D1 の書き込み軽減)。以前は保存のたびにそのレースの印を全部消して全部入れ直しており、
  // 印6つのレースで1クリック約40行(表+インデックス)を書いていた。今の印と予想メモの行を主キー・一意制約で読み(印は最大で頭数分)、
  // 消す・変える・足すの差分だけを書く。予想メモの行も、無いときとメモが変わったときだけ書く
  const [existingNote, existingMarksRes] = await Promise.all([
    env.DB.prepare("SELECT memo FROM prediction_notes WHERE race_id = ? AND user_id = ?").bind(raceId, userId).first(),
    env.DB.prepare("SELECT horse_number, mark FROM prediction_marks WHERE race_id = ? AND user_id = ?").bind(raceId, userId).all(),
  ]);
  const existingMarks = new Map((existingMarksRes.results || []).map((r) => [Number(r.horse_number), r.mark]));
  const nextMarks = new Map(marks.map((m) => [m.horse_number, m.mark]));

  const statements = [];
  if (!existingNote || (existingNote.memo || "") !== memo) {
    statements.push(env.DB.prepare(
      `INSERT INTO prediction_notes (race_id, user_id, memo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(race_id, user_id) DO UPDATE SET memo = excluded.memo, updated_at = excluded.updated_at`
    ).bind(raceId, userId, memo || null, now, now));
  }
  for (const [horseNumber] of existingMarks) {
    if (!nextMarks.has(horseNumber)) {
      statements.push(env.DB.prepare("DELETE FROM prediction_marks WHERE race_id = ? AND user_id = ? AND horse_number = ?").bind(raceId, userId, horseNumber));
    }
  }
  for (const [horseNumber, mark] of nextMarks) {
    const old = existingMarks.get(horseNumber);
    if (old === mark) continue;
    statements.push(env.DB.prepare(
      `INSERT INTO prediction_marks (race_id, user_id, horse_number, mark, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(race_id, horse_number, user_id) DO UPDATE SET mark = excluded.mark, updated_at = excluded.updated_at`
    ).bind(raceId, userId, horseNumber, mark, now, now));
  }

  try {
    if (statements.length) await env.DB.batch(statements);
  } catch (e) {
    console.error("prediction save error", e);
    return jsonError("予想の保存に失敗しました", 500);
  }

  return Response.json({
    ok: true,
    race_id: raceId,
    marks,
    memo,
    updated_at: now,
  });
}
