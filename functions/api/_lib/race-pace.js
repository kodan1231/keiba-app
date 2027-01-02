// 終わったレースのペース(ハイ・ミドル・スロー)の目安(2027-01-02 ユーザー要望。docs/design/data-search.md「実際のペース」)。
// ラップは持っていないので、全馬のタイムと上がり3Fから「先頭が残り600mを通過したタイム」(タイム − 上がり3F の最小)を出し、
// 勝ちタイムに占める割合を、同じコース(競馬場・芝ダ障・距離)の直近2年のレースと比べる。
//   速いほうの3分の1 = ハイ、遅いほうの3分の1 = スロー、間 = ミドル
// 出さない(null): 2000m より長い(緩みが見えない・比べるレースが少ない)、芝・ダート以外、海外、比べるレースが30未満、値の無いレース。
// レース前の予想ペース(race-factors.js の predictPace)とは別物。
// 境目は夜間の計算(scripts/pace-nightly.mjs の 2a)が POST /api/cron/race-pace で app_settings の1行に保存する
// (コースの数で大きさが決まり、結果が増えても育たない)
import { readSetting, saveComputedSetting } from "./app-settings.js";
import { timeTextToSeconds } from "./graded-race-search.js";
import { isOverseasTrack } from "../../../public/race-class.js";
import { memoized } from "./memo-cache.js";

export const RACE_PACE_KEY = "race_pace";
export const PACE_MAX_DISTANCE = 2000;
export const PACE_MIN_RACES = 30;
const WINDOW_YEARS = 2;

// ペースを出す対象のコースのキー。対象外は null
export function paceCourseKey(race) {
  const d = Number(race?.distance);
  if (!race?.track || isOverseasTrack(race.track) || !["芝", "ダート"].includes(race.course_type)) return null;
  if (!(d > 600) || d > PACE_MAX_DISTANCE) return null;
  return `${race.track}|${race.course_type}|${d}`;
}

// 先頭の前半(残り600mまで)のタイム ÷ 勝ちタイム。小さいほど前半が速い。出せなければ null
// rows: 1レースの結果 [{ status, finish_position, time_text, final_furlong_time }]
export function frontRatioOf(rows) {
  let front = Infinity, win = null;
  for (const x of rows || []) {
    if (x.status !== "finished") continue;
    const sec = timeTextToSeconds(x.time_text);
    if (sec == null) continue;
    if (Number(x.finish_position) === 1 && win == null) win = sec;
    const last = Number(x.final_furlong_time);
    if (last >= 25 && last < 60 && sec > last) front = Math.min(front, sec - last);
  }
  return win && Number.isFinite(front) ? front / win : null;
}

// 夜間: results(race_results の全行)・races(Map<race_id, race>)→ { v: 1, courses: { キー: [ハイの境目, スローの境目, レース数] } }
export function computeRacePace(results, races) {
  let latest = "";
  for (const r of races.values()) if (String(r.race_date) > latest && r.finish_order) latest = String(r.race_date);
  const from = latest ? `${Number(latest.slice(0, 4)) - WINDOW_YEARS}${latest.slice(4)}` : "";
  const byRace = new Map();
  for (const x of results) {
    const r = races.get(x.race_id);
    if (!r || String(r.race_date) < from || !paceCourseKey(r)) continue;
    if (!byRace.has(x.race_id)) byRace.set(x.race_id, []);
    byRace.get(x.race_id).push(x);
  }
  const ratios = new Map();
  for (const [id, rows] of byRace) {
    const ratio = frontRatioOf(rows);
    if (ratio == null) continue;
    const k = paceCourseKey(races.get(id));
    if (!ratios.has(k)) ratios.set(k, []);
    ratios.get(k).push(ratio);
  }
  const courses = {};
  const round = (v) => Math.round(v * 1e6) / 1e6;
  for (const [k, list] of ratios) {
    if (list.length < PACE_MIN_RACES) continue;
    list.sort((a, b) => a - b);
    courses[k] = [round(list[Math.floor(list.length / 3)]), round(list[Math.floor((list.length * 2) / 3)]), list.length];
  }
  return { v: 1, courses };
}

// 1レースのペース "ハイ" | "ミドル" | "スロー" | null
export function racePaceOf(table, race, rows) {
  const k = paceCourseKey(race);
  const edge = k ? table?.courses?.[k] : null;
  const ratio = edge ? frontRatioOf(rows) : null;
  if (ratio == null) return null;
  if (ratio < edge[0]) return "ハイ";
  return ratio >= edge[1] ? "スロー" : "ミドル";
}

export const saveRacePace = (db, { marker = null, pace }) => saveComputedSetting(db, RACE_PACE_KEY, { marker, ...pace });

// 主キーで1行。10分使い回し。まだ計算していなければ null(画面は「-」)
export const loadRacePace = (db) => memoized(RACE_PACE_KEY, () => readSetting(db, RACE_PACE_KEY), 10 * 60 * 1000);
