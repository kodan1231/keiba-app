// 海外の成績(2026-12-28 ユーザー要望・仕様確認済み。docs/design/overseas-runs.md)。
// 管理者が馬ごとに海外の1走を手で入れる。入れた走は、海外のレース(races。競馬場名に括弧・頭数 field_size)と
// その馬の結果の行(race_results)になり、国内のレースと同じく総合推奨馬・予想人気・仮想着順・馬柱の材料になる
// (補正タイムだけは使わない。public/race-class.js の isOverseasTrack)。
// 同じ日・同じ競馬場・同じレース名なら、ほかの馬と同じレースにまとめる。
import { horseAliasKeyOf, loadHorseAliasMap, applyHorseAliasMap } from "./horse-alias.js";
import { raceBaseNameOf } from "./race-classification.js";
import { parseJsonSafe, runBatchInChunks } from "./http.js";
import { readSetting, writeSetting } from "./app-settings.js";
import { isOverseasTrack } from "../../../public/race-class.js";

// 格 → races.class_flags に入れる文字(public/race-class.js の jraClassInfo・_lib/race-classification.js の raceClassOf が読める語)
// "G1+" = 国内の G1 より上(2026-12-28 ユーザー要望。予想人気・仮想着順の格の段で国内の G1 の2段上。public/race-class.js)
export const OVERSEAS_GRADES = { "G1+": "G1 国内G1より上", G1: "G1", G2: "G2", G3: "G3", L: "リステッド", OP: "オープン" };
export const OVERSEAS_TRACK_SUGGESTIONS = [
  "メイダン（UAE）", "キングアブドゥルアジーズ（サウジアラビア）", "シャティン（香港）", "パリロンシャン（フランス）", "シャンティイ（フランス）",
  "ドーヴィル（フランス）", "アスコット（イギリス）", "エプソム（イギリス）", "ニューマーケット（イギリス）", "グッドウッド（イギリス）",
  "ヨーク（イギリス）", "レパーズタウン（アイルランド）", "カラ（アイルランド）", "サンタアニタパーク（アメリカ）", "デルマー（アメリカ）",
  "チャーチルダウンズ（アメリカ）", "キーンランド（アメリカ）", "ベルモントパーク（アメリカ）", "サラトガ（アメリカ）", "フレミントン（オーストラリア）",
  "ランドウィック（オーストラリア）", "コーフィールド（オーストラリア）", "ムーニーバレー（オーストラリア）", "メトロポリタン（バーレーン）",
];
const TRACK_CONDITIONS = ["良", "稍重", "重", "不良"];

const text = (v, max = 60) => {
  const s = String(v ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
const intIn = (v, lo, hi) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : undefined;
};
const numIn = (v, lo, hi) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 10) / 10 : undefined;
};

// 競馬場名をそろえる: 前後の空白を除き、半角の括弧を全角に(既存の「パリロンシャン（フランス）」と同じ書き方)
export function normalizeOverseasTrack(v) {
  const s = String(v ?? "").normalize("NFKC").replace(/\s+/g, "").replace(/\(/g, "（").replace(/\)/g, "）");
  return s || null;
}
// レース名の突き合わせ用(NFKC・空白除去)
const raceNameKeyOf = (v) => String(v ?? "").normalize("NFKC").replace(/\s+/g, "");

// 入力を確かめてそろえる。→ { value } | { error }
export function normalizeOverseasRun(d) {
  const horse_name = text(d?.horse_name, 40);
  if (!horse_name) return { error: "馬名を入れてください" };
  const race_date = String(d?.race_date ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(race_date) || Number.isNaN(Date.parse(`${race_date}T00:00:00Z`))) return { error: "日付が正しくありません(YYYY-MM-DD)" };
  const track = normalizeOverseasTrack(d?.track);
  if (!track || !isOverseasTrack(track)) return { error: "競馬場は「メイダン（UAE）」のように国を括弧で付けてください(括弧の無い名前は国内として扱われます)" };
  const race_name = text(d?.race_name, 60);
  if (!race_name) return { error: "レース名を入れてください" };
  const grade = String(d?.grade ?? "").trim();
  if (!OVERSEAS_GRADES[grade]) return { error: "格は G1+・G1・G2・G3・L・OP から選んでください" };
  const course_type = d?.course_type === "芝" || d?.course_type === "ダート" ? d.course_type : null;
  if (!course_type) return { error: "芝・ダートを選んでください" };
  const distance = intIn(d?.distance, 800, 5000);
  if (!distance) return { error: "距離が正しくありません(800〜5000m)" };
  const field_size = intIn(d?.field_size, 1, 40);
  if (!field_size) return { error: "頭数が正しくありません(1〜40)" };
  const finish_position = intIn(d?.finish_position, 1, field_size);
  if (!finish_position) return { error: `着順が正しくありません(1〜${field_size})` };
  const opt = {
    track_condition: d?.track_condition ? (TRACK_CONDITIONS.includes(d.track_condition) ? d.track_condition : undefined) : null,
    win_popularity: intIn(d?.win_popularity, 1, field_size),
    horse_number: intIn(d?.horse_number, 1, 40),
    weight_carried: numIn(d?.weight_carried, 40, 75),
    final_furlong_time: numIn(d?.final_furlong_time, 20, 60),
  };
  for (const [k, v] of Object.entries(opt)) if (v === undefined) return { error: `${{ track_condition: "馬場", win_popularity: "人気", horse_number: "馬番", weight_carried: "斤量", final_furlong_time: "上り3F" }[k]}が正しくありません` };
  const time_text = text(d?.time_text, 10);
  if (time_text && !/^(\d+:)?\d{1,2}\.\d$/.test(time_text)) return { error: "タイムは 2:23.0 のように入れてください" };
  // 勝ちタイム(2026-12-28。任意。レースの1行に持つ。勝ち馬が外国の馬でも、予想人気の材料の時計差が出せる)
  const win_time_text = text(d?.win_time_text, 10);
  if (win_time_text && !/^(\d+:)?\d{1,2}\.\d$/.test(win_time_text)) return { error: "勝ちタイムは 2:23.0 のように入れてください" };
  const corner_positions = text(d?.corner_positions, 20);
  if (corner_positions && !/^\d{1,2}(-\d{1,2}){0,3}$/.test(corner_positions)) return { error: "通過順は 3-3-2-1 のように入れてください" };
  return {
    value: {
      horse_name, race_date, track, race_name, grade, course_type, distance, field_size, finish_position, ...opt,
      jockey: text(d?.jockey, 30), sex_age: text(d?.sex_age, 6), time_text, margin: text(d?.margin, 12), corner_positions, win_time_text,
    },
  };
}

// ---- 海外の重賞の一覧(2026-12-29 ユーザー要望・仕様確認済み「海外の重賞の一覧を作る」。管理画面「重賞管理」タブの「海外」) ----
// app_settings の1行 OVS_GRADED_KEY = { rows: [{ track, name, grade, from, to }] }。中央・地方と同じく、競馬場(空欄ならどこでも)・レース名(含む)・
// 何年から・何年まで で当てる。1走を入れるとき一覧に当たれば一覧の格を使い、一覧を保存したら入れ済みの海外のレースの格も一覧に合わせて直す。
export const OVS_GRADED_KEY = "overseas_graded_races";
const OVS_MAX_ROWS = 500;
const ovsNameKeyOf = (s) => String(s ?? "").normalize("NFKC").replace(/\s/g, "").replace(/^第\d+回/, "").replace(/競走$/, "");

// 一覧の検証。→ { rows } | { error }
export function normalizeOverseasGradeRows(input) {
  if (!Array.isArray(input)) return { error: "一覧の形が不正です" };
  if (input.length > OVS_MAX_ROWS) return { error: `一覧は${OVS_MAX_ROWS}件までです` };
  const rows = [];
  const seen = new Set();
  for (const [i, r] of input.entries()) {
    const name = text(r?.name, 60);
    const track = r?.track ? normalizeOverseasTrack(r.track) : "";
    const grade = String(r?.grade ?? "").trim();
    const yr = (v) => (v === "" || v == null ? null : Number(v));
    const from = yr(r?.from);
    const to = yr(r?.to);
    if (!name) return { error: `${i + 1}行目: レース名を60文字以内で入れてください` };
    if (track && (!isOverseasTrack(track) || track.length > 40)) return { error: `${i + 1}行目: 競馬場は「メイダン（UAE）」のように国を括弧で付けてください` };
    if (!OVERSEAS_GRADES[grade]) return { error: `${i + 1}行目: 格を選んでください` };
    for (const y of [from, to]) if (y != null && !(Number.isInteger(y) && y >= 1990 && y <= 2100)) return { error: `${i + 1}行目: 年は1990〜2100の数で入れてください` };
    if (from != null && to != null && from > to) return { error: `${i + 1}行目: 「何年から」が「何年まで」より後です` };
    const k = `${track}|${ovsNameKeyOf(name)}|${from}|${to}`;
    if (seen.has(k)) return { error: `${i + 1}行目: 同じ行が2つあります(${name})` };
    seen.add(k);
    rows.push({ track, name, grade, from, to });
  }
  return { rows };
}

// レース(race_date・track・race_name)→ 一覧の格(当たらなければ null)
export function overseasListGradeOf(race, rows) {
  const nk = ovsNameKeyOf(race?.race_name);
  if (!nk) return null;
  const year = Number(String(race.race_date || "").slice(0, 4));
  const track = normalizeOverseasTrack(race.track);
  for (const r of rows || []) {
    if (r.track && r.track !== track) continue;
    if (r.from != null && year < r.from) continue;
    if (r.to != null && year > r.to) continue;
    if (nk.includes(ovsNameKeyOf(r.name))) return r.grade;
  }
  return null;
}

export async function loadOverseasGradeRows(db) {
  const saved = await readSetting(db, OVS_GRADED_KEY).catch(() => null);
  return Array.isArray(saved?.rows) ? saved.rows : [];
}

// 入れ済みの海外のレース(部分インデックス idx_races_overseas。年に数十件)と、その一覧の格
const OVS_RACE_SQL = "SELECT id, race_date, track, race_name, class_flags FROM races WHERE field_size IS NOT NULL ORDER BY race_date DESC, id DESC";
export const overseasGradeOfFlags = (flags) => Object.entries(OVERSEAS_GRADES).find(([, f]) => f === flags)?.[0] || null;
export async function listOverseasRaces(db, rows) {
  const { results } = await db.prepare(OVS_RACE_SQL).all();
  return (results || []).map((r) => ({ id: Number(r.id), race_date: r.race_date, track: r.track, race_name: r.race_name, grade: overseasGradeOfFlags(r.class_flags), list_grade: overseasListGradeOf(r, rows) }));
}

// 一覧を保存し、入れ済みの海外のレースの格を一覧に合わせて直す(一覧に当たらないレースはそのまま)。→ { rows, updated }
// D1: 海外のレース(数十件)を読み、格の変わるレースだけ races の class_flags を書く(管理者の操作のときだけ)
export async function saveOverseasGradeRows(db, rows) {
  await writeSetting(db, OVS_GRADED_KEY, { rows });
  const races = await listOverseasRaces(db, rows);
  const stmts = races.filter((r) => r.list_grade && r.list_grade !== r.grade)
    .map((r) => db.prepare("UPDATE races SET class_flags = ? WHERE id = ?").bind(OVERSEAS_GRADES[r.list_grade], r.id));
  if (stmts.length) await runBatchInChunks(db, stmts);
  return { rows, updated: stmts.length };
}

// 1走を書く(新しく・直す)。resultId があればその結果の行を直す(海外のレースの行だけ)。
// D1: その日・その競馬場のレース(日付のインデックス。数件)と、そのレースの結果の行(数頭)を読み、races 1行・race_results 1行を書く
export async function saveOverseasRun(db, input, { resultId = null } = {}) {
  const { value: v, error } = normalizeOverseasRun(input);
  if (error) return { error };
  // 海外の重賞の一覧に当たれば一覧の格を使う(2026-12-29)
  const listGrade = overseasListGradeOf(v, await loadOverseasGradeRows(db));
  if (listGrade) v.grade = listGrade;
  const aliasMap = await loadHorseAliasMap(db);
  const horseName = applyHorseAliasMap(aliasMap, v.horse_name) || v.horse_name;
  const horseKey = horseAliasKeyOf(horseName);

  // 直すとき: 元の行(海外のレースのものだけ)
  let old = null;
  if (resultId) {
    old = await db.prepare("SELECT rr.id, rr.race_id, r.track FROM race_results rr JOIN races r ON r.id = rr.race_id WHERE rr.id = ?").bind(Number(resultId)).first();
    if (!old || !isOverseasTrack(old.track)) return { error: "直す海外の成績が見つかりません", status: 404 };
  }

  // 同じ日・同じ競馬場・同じレース名のレース(無ければ作る。レース番号はその日・その競馬場の次の番号)
  const { results: sameDay } = await db.prepare("SELECT id, race_number, race_name, entries FROM races WHERE race_date = ? AND track = ?").bind(v.race_date, v.track).all();
  let race = (sameDay || []).find((r) => raceNameKeyOf(r.race_name) === raceNameKeyOf(v.race_name)) || null;
  const flags = OVERSEAS_GRADES[v.grade];
  let raceId;
  if (race) {
    raceId = Number(race.id);
    await db.prepare(
      "UPDATE races SET course_type = ?, distance = ?, class_flags = ?, track_condition = COALESCE(?, track_condition), field_size = ?, win_time_text = COALESCE(?, win_time_text) WHERE id = ?"
    ).bind(v.course_type, v.distance, flags, v.track_condition, v.field_size, v.win_time_text, raceId).run();
  } else {
    const nextNo = Math.max(0, ...(sameDay || []).map((r) => Number(r.race_number) || 0)) + 1;
    const row = await db.prepare(
      `INSERT INTO races (race_date, track, race_number, race_name, race_base_name, course_type, distance, class_flags, track_condition, entries, field_size, win_time_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?) RETURNING id`
    ).bind(v.race_date, v.track, nextNo, v.race_name, raceBaseNameOf(v.race_name), v.course_type, v.distance, flags, v.track_condition, v.field_size, v.win_time_text).first();
    raceId = Number(row.id);
    race = { id: raceId, entries: "[]" };
  }

  // 結果の行: 直すときは元の行、それ以外はそのレースの同じ馬の行(あれば直す)
  const { results: rrRows } = await db.prepare("SELECT id, horse_key, horse_number FROM race_results WHERE race_id = ?").bind(raceId).all();
  const sameHorse = (rrRows || []).find((r) => r.horse_key === horseKey);
  if (sameHorse && (!old || Number(sameHorse.id) !== Number(old.id))) {
    if (old) return { error: "このレースには同じ馬の成績がすでにあります" };
  }
  if (v.horse_number && (rrRows || []).some((r) => Number(r.horse_number) === v.horse_number && r.horse_key !== horseKey)) return { error: `このレースの馬番 ${v.horse_number} はほかの馬で使われています` };
  const cols = {
    horse_number: v.horse_number, horse_name: horseName, horse_key: horseKey, sex_age: v.sex_age, weight_carried: v.weight_carried, jockey: v.jockey,
    status: "finished", finish_position: v.finish_position, time_text: v.time_text, margin: v.margin, corner_positions: v.corner_positions,
    final_furlong_time: v.final_furlong_time, win_popularity: v.win_popularity,
  };
  const names = Object.keys(cols);
  const targetId = old ? Number(old.id) : sameHorse ? Number(sameHorse.id) : null;
  if (targetId) {
    await db.prepare(`UPDATE race_results SET race_id = ?, ${names.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`)
      .bind(raceId, ...names.map((k) => cols[k]), targetId).run();
  } else {
    await db.prepare(`INSERT INTO race_results (race_id, ${names.join(", ")}) VALUES (?, ${names.map(() => "?").join(", ")})`).bind(raceId, ...names.map((k) => cols[k])).run();
  }
  // 出走馬表(races.entries)にも馬を載せる(馬柱・レース管理画面で見えるように。同じ馬は差し替え)
  const entries = parseJsonSafe(race.entries, []);
  const list = (Array.isArray(entries) ? entries : []).filter((e) => horseAliasKeyOf(e?.horse_name) !== horseKey);
  list.push({ horse_number: v.horse_number, waku_number: null, horse_name: horseName, jockey: v.jockey, sex_age: v.sex_age, weight_carried: v.weight_carried });
  await db.prepare("UPDATE races SET entries = ? WHERE id = ?").bind(JSON.stringify(list), raceId).run();
  // 別のレースへ移したとき(日付・競馬場・レース名を直したとき): 元のレースを片付ける
  if (old && Number(old.race_id) !== raceId) await cleanupOverseasRace(db, Number(old.race_id), horseKey);
  return { ok: true, race_id: raceId, grade: v.grade, list_grade: Boolean(listGrade) };
}

// 1走を消す(海外のレースの結果の行だけ)。そのレースに結果が残らず購入も無ければ、レースの行も消す
export async function deleteOverseasRun(db, resultId) {
  const row = await db.prepare("SELECT rr.id, rr.race_id, rr.horse_key, r.track FROM race_results rr JOIN races r ON r.id = rr.race_id WHERE rr.id = ?").bind(Number(resultId)).first();
  if (!row || !isOverseasTrack(row.track)) return { error: "消す海外の成績が見つかりません", status: 404 };
  await db.prepare("DELETE FROM race_results WHERE id = ?").bind(Number(row.id)).run();
  await cleanupOverseasRace(db, Number(row.race_id), row.horse_key);
  return { ok: true };
}

// 馬が抜けたレースの出走馬表から馬を除き、結果が残らず購入も無ければレースを消す(海外のレースだけ)
async function cleanupOverseasRace(db, raceId, horseKey) {
  const race = await db.prepare("SELECT id, track, entries FROM races WHERE id = ?").bind(raceId).first();
  if (!race || !isOverseasTrack(race.track)) return;
  const entries = parseJsonSafe(race.entries, []);
  const list = (Array.isArray(entries) ? entries : []).filter((e) => horseAliasKeyOf(e?.horse_name) !== horseKey);
  const [rr, tk] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM race_results WHERE race_id = ?").bind(raceId).first(),
    db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE race_id = ?").bind(raceId).first(),
  ]);
  if (!Number(rr?.n) && !Number(tk?.n) && !list.length) {
    await db.prepare("DELETE FROM races WHERE id = ?").bind(raceId).run();
    return;
  }
  await db.prepare("UPDATE races SET entries = ? WHERE id = ?").bind(JSON.stringify(list), raceId).run();
}

// 一覧: 入れた海外の成績の全部(新しい順)。horse を渡すとその馬だけ。
// D1: 海外のレース(部分インデックス idx_races_overseas。年に数十件)と、その結果の行(レースごとに数頭)だけを読む
export async function listOverseasRuns(db, { horse = null } = {}) {
  const { results } = await db.prepare(
    `SELECT rr.id, rr.race_id, rr.horse_name, rr.horse_key, rr.horse_number, rr.finish_position, rr.win_popularity, rr.jockey, rr.weight_carried,
            rr.time_text, rr.margin, rr.final_furlong_time, rr.corner_positions, rr.sex_age,
            r.race_date, r.track, r.race_name, r.course_type, r.distance, r.class_flags, r.track_condition, r.field_size, r.win_time_text
       FROM races r JOIN race_results rr ON rr.race_id = r.id
      WHERE r.field_size IS NOT NULL
      ORDER BY r.race_date DESC, r.id DESC, rr.finish_position`
  ).all();
  const key = horse ? horseAliasKeyOf(horse) : null;
  return (results || [])
    .filter((r) => !key || r.horse_key === key)
    .map((r) => ({ ...r, grade: overseasGradeOfFlags(r.class_flags) }));
}
