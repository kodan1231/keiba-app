// コースの傾向(2026-12-25 ユーザー要望・仕様確認済み。docs/design/screens.md「コースの傾向」)。
// 予想登録画面の「その日の傾向で調整」と同じ形(脚質 前〈逃げ・先行〉/後ろ〈差し・追込〉+強さ、有利な馬番の範囲+強さ)を
// コース(競馬場|芝ダ障|距離)ごとに持ち、総合推奨馬の軸指数・相手指数へ自動で足す(_lib/race-factors.js の totalAdjust。間隔の評価点と同じ所)。
//   自動: 夜間の計算(scripts/pace-nightly.mjs の 2a)が直近 BIAS_DAYS 日の結果から数え、app_settings の1行(course_bias)に保存する。
//   手動: 管理画面「競馬場」タブでコースごとに上書きする(app_settings の別の1行 course_bias_manual。夜間の計算は書き換えない)。
// 数え方: 各馬の「前走の脚質」(最初のコーナーのある一番新しい走。採点の paceStyle と同じ)と馬番の帯(3頭ずつ)ごとに、
//   騎乗・3着内・期待の3着内(1頭あたり min(3, 頭数) ÷ 頭数。外枠ほど多頭数のレースにしかいない偏りを除く)を数え、
//   同じ芝ダ障の全競馬場の同じ組の「3着内 ÷ 期待」で割って、そのコースだけの偏りにする。
//   脚質: 前の偏り − 後ろの偏り(STYLE_STEP ごとに強さ1。前後どちらも STYLE_MIN_RIDES 騎乗以上・差の z が STYLE_Z_MIN 以上)。
//   馬番: 続いた帯の範囲のうち、偏りの z(超過 ÷ √期待)が一番大きい範囲(NUM_Z_MIN 以上・NUM_MIN_RIDES 騎乗以上)。強さは超過の割合 NUM_STEP ごとに1。
//   コースで足りなければ同じ競馬場×芝ダ障の値(src: "track")。強さは 1〜BIAS_MAX(0 は無し)。
import { readSetting, saveComputedSetting } from "./app-settings.js";
import { runningStyleOf, firstCornerPosition } from "./graded-race-search.js";
// 脚質の組(1 = 逃げ・先行、2 = 差し・追込。race-lineup-cache.js の styleGroupOf と同じ。race-factors.js から読むので輪にならないよう自前で持つ)
const styleGroupOf = (s) => (s === "逃げ" || s === "先行" ? 1 : s === "差し" || s === "追込" ? 2 : 0);
import { memoized } from "./memo-cache.js";

export const COURSE_BIAS_KEY = "course_bias";
export const COURSE_BIAS_MANUAL_KEY = "course_bias_manual";
export const COURSE_BIAS_VERSION = 1;
export const BIAS_DAYS = 730;
export const BIAS_MAX = 5;
export const STYLE_STEP = 0.1;
export const STYLE_MIN_RIDES = 150;
export const STYLE_Z_MIN = 2; // 前後の差が偶然でない確かさ(差 ÷ 標準誤差)
export const NUM_STEP = 0.08;
export const NUM_Z_MIN = 2.5;
export const NUM_MIN_RIDES = 120;
export const NUM_GROUP_SIZE = 3;
const NUM_GROUPS = 6; // 1〜18番

const cell = () => [0, 0, 0]; // [騎乗, 3着内, 期待の3着内]
const addCell = (c, top3, exp) => { c[0]++; if (top3) c[1]++; c[2] += exp; };
const r3 = (x) => Math.round(x * 1000) / 1000;

// results: [{ horse_key, race_id, status, finish_position, corner_positions, horse_number }]、
// races: Map<race_id, { race_date, race_number, track, course_type, distance }>、to: 数える最後の日(YYYY-MM-DD。省略は今日〈日本時間〉)
// → { v, from, to, courses: { "競馬場|芝ダ障|距離": 傾向 }, tracks: { "競馬場|芝ダ障": 傾向 } }
//   傾向: { style: { dir: "front"|"back", lv, diff } | null, num: { from, to, lv, ratio, z } | null, src: { style, num }("course"|"track"|null),
//          stats: { rides, F: [騎乗, 3着内, 期待], B, g: [[帯, 騎乗, 3着内, 期待], …] } }
export function computeCourseBias(results, races, { to = null, days = BIAS_DAYS } = {}) {
  const today = to || new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
  const byRace = new Map();
  for (const x of results) {
    if (!x.horse_key || x.status === "scratched" || x.status === "excluded") continue;
    const r = races.get(x.race_id);
    if (!r || !r.track || !r.course_type || !(Number(r.distance) > 0) || String(r.race_date) > today) continue;
    if (!byRace.has(x.race_id)) byRace.set(x.race_id, []);
    byRace.get(x.race_id).push(x);
  }
  const order = [...byRace.keys()].sort((a, b) => {
    const ra = races.get(a), rb = races.get(b);
    return String(ra.race_date).localeCompare(String(rb.race_date)) || (Number(ra.race_number) || 0) - (Number(rb.race_number) || 0) || a - b;
  });
  const posStyle = new Map(); // 馬 → 最初のコーナーのある一番新しい走の脚質
  const acc = new Map(); // キー → { F, B, g: [6], rides }
  const accOf = (k) => {
    let a = acc.get(k);
    if (!a) acc.set(k, (a = { F: cell(), B: cell(), g: Array.from({ length: NUM_GROUPS }, cell), rides: 0 }));
    return a;
  };
  for (const id of order) {
    const r = races.get(id);
    const rows = byRace.get(id);
    const n = rows.length;
    if (String(r.race_date) >= from && n >= 5) {
      const exp = Math.min(3, n) / n;
      const keys = [`${r.track}|${r.course_type}|${Number(r.distance)}`, `${r.track}|${r.course_type}`, `*|${r.course_type}`];
      for (const x of rows) {
        const top3 = x.status === "finished" && Number(x.finish_position) >= 1 && Number(x.finish_position) <= 3;
        const sg = styleGroupOf(posStyle.get(x.horse_key) ?? null);
        const hn = Number(x.horse_number);
        const g = hn >= 1 ? Math.min(NUM_GROUPS, Math.ceil(hn / NUM_GROUP_SIZE)) : 0;
        for (const k of keys) {
          const a = accOf(k);
          a.rides++;
          if (sg === 1) addCell(a.F, top3, exp);
          else if (sg === 2) addCell(a.B, top3, exp);
          if (g) addCell(a.g[g - 1], top3, exp);
        }
      }
    }
    for (const x of rows) {
      if (x.status !== "stopped" && firstCornerPosition(x.corner_positions)) posStyle.set(x.horse_key, runningStyleOf(x.corner_positions, n));
    }
  }
  const ratio = (c) => (c[2] > 0 ? c[1] / c[2] : null);
  const styleOf = (a, base) => {
    if (!a || !base || a.F[0] < STYLE_MIN_RIDES || a.B[0] < STYLE_MIN_RIDES) return null;
    const bf = ratio(base.F), bb = ratio(base.B), f = ratio(a.F), b = ratio(a.B);
    if (!bf || !bb || f == null || b == null) return null;
    const diff = f / bf - b / bb;
    // 標準誤差(3着内の数をポアソンとみなす): √(f/期待F)/bf と √(b/期待B)/bb を合わせる
    const se = Math.sqrt(f / a.F[2] / (bf * bf) + b / a.B[2] / (bb * bb));
    const z = se > 0 ? Math.abs(diff) / se : 0;
    if (z < STYLE_Z_MIN) return null;
    const lv = Math.min(BIAS_MAX, Math.round(Math.abs(diff) / STYLE_STEP));
    return lv > 0 ? { dir: diff > 0 ? "front" : "back", lv, diff: r3(diff), z: Math.round(z * 10) / 10 } : null;
  };
  const numOf = (a, base) => {
    if (!a || !base) return null;
    const adj = a.g.map((c, i) => { const br = ratio(base.g[i]); return br ? c[2] * br : 0; }); // 全競馬場の帯の成績で直した期待
    const present = a.g.map((c, i) => (c[0] > 0 && adj[i] > 0 ? i : -1)).filter((i) => i >= 0);
    if (present.length < 2) return null;
    let best = null;
    for (let i = present[0]; i <= present[present.length - 1]; i++) {
      for (let j = i; j <= present[present.length - 1]; j++) {
        if (i === present[0] && j === present[present.length - 1]) continue; // 全部の帯は範囲にしない
        let rides = 0, top3 = 0, e = 0;
        for (let k = i; k <= j; k++) { rides += a.g[k][0]; top3 += a.g[k][1]; e += adj[k]; }
        if (rides < NUM_MIN_RIDES || e <= 0) continue;
        const z = (top3 - e) / Math.sqrt(e);
        if (!best || z > best.z) best = { i, j, z, ratio: top3 / e - 1 };
      }
    }
    if (!best || best.z < NUM_Z_MIN || best.ratio <= 0) return null;
    const lv = Math.min(BIAS_MAX, Math.round(best.ratio / NUM_STEP));
    return lv > 0 ? { from: best.i * NUM_GROUP_SIZE + 1, to: (best.j + 1) * NUM_GROUP_SIZE, lv, ratio: r3(best.ratio), z: Math.round(best.z * 10) / 10 } : null;
  };
  const statsOf = (a) => ({ rides: a.rides, F: a.F.map(r3), B: a.B.map(r3), g: a.g.map((c, i) => [i + 1, ...c.map(r3)]).filter((x) => x[1] > 0) });
  const tracks = {};
  const courses = {};
  for (const [k, a] of acc) {
    const parts = k.split("|");
    if (parts[0] === "*") continue;
    const base = acc.get(`*|${parts[1]}`);
    if (parts.length === 2) {
      const style = styleOf(a, base), num = numOf(a, base);
      tracks[k] = { style, num, src: { style: style ? "track" : null, num: num ? "track" : null }, stats: statsOf(a) };
    }
  }
  for (const [k, a] of acc) {
    const parts = k.split("|");
    if (parts.length !== 3 || parts[0] === "*") continue;
    const base = acc.get(`*|${parts[1]}`);
    const t = tracks[`${parts[0]}|${parts[1]}`];
    // コースで判断できない(騎乗が足りない)ときだけ競馬場×芝ダ障の値。判断できて偏りが無ければ無し
    const enoughStyle = a.F[0] >= STYLE_MIN_RIDES && a.B[0] >= STYLE_MIN_RIDES;
    const enoughNum = a.rides >= NUM_MIN_RIDES * 2;
    const style = enoughStyle ? styleOf(a, base) : t?.style || null;
    const num = enoughNum ? numOf(a, base) : t?.num || null;
    courses[k] = {
      style, num,
      src: { style: style ? (enoughStyle ? "course" : "track") : null, num: num ? (enoughNum ? "course" : "track") : null },
      stats: statsOf(a),
    };
  }
  return { v: COURSE_BIAS_VERSION, from, to: today, courses, tracks };
}

// 手動の上書き(管理画面)。{ "競馬場|芝ダ障|距離": { style: { dir, lv } | null | undefined, num: { from, to, lv } | null | undefined } }
//   undefined(項目が無い)= 自動のまま、null = 無しにする、値 = その値
export function normalizeManualEntry(m) {
  const out = {};
  if (m && Object.prototype.hasOwnProperty.call(m, "style")) {
    const s = m.style;
    out.style = s && (s.dir === "front" || s.dir === "back") && Number(s.lv) >= 1 ? { dir: s.dir, lv: Math.min(BIAS_MAX, Math.round(Number(s.lv))) } : null;
  }
  if (m && Object.prototype.hasOwnProperty.call(m, "num")) {
    const x = m.num;
    const a = Math.round(Number(x?.from)), b = Math.round(Number(x?.to));
    out.num = x && a >= 1 && b >= a && b <= 18 && Number(x.lv) >= 1 ? { from: a, to: b, lv: Math.min(BIAS_MAX, Math.round(Number(x.lv))) } : null;
  }
  return out;
}

// あるコースで実際に使う傾向(手動があれば手動、無ければ自動)。auto: computeCourseBias の戻り値、manual: 手動の表 → { style, num, manual: { style, num } } | null
export function courseBiasOf(auto, manual, race) {
  if (!race?.track || !race?.course_type || !(Number(race.distance) > 0)) return null;
  const k = `${String(race.track).trim()}|${race.course_type}|${Number(race.distance)}`;
  const a = auto?.courses?.[k] || null;
  const m = manual?.[k] || {};
  const hasS = Object.prototype.hasOwnProperty.call(m, "style"), hasN = Object.prototype.hasOwnProperty.call(m, "num");
  const style = hasS ? m.style : a?.style || null;
  const num = hasN ? m.num : a?.num || null;
  if (!style && !num) return null;
  return { style: style ? { dir: style.dir, lv: style.lv } : null, num: num ? { from: num.from, to: num.to, lv: num.lv } : null, manual: { style: hasS, num: hasN } };
}

// 1頭に足す点。bias: courseBiasOf の戻り値、style: 前走の脚質(逃げ・先行・差し・追込)、hn: 馬番 → { value, note }
export function courseBiasBonusOf(bias, style, hn) {
  if (!bias) return { value: 0, note: "" };
  let v = 0;
  const notes = [];
  const sg = styleGroupOf(style ?? null);
  if (bias.style && ((bias.style.dir === "front" && sg === 1) || (bias.style.dir === "back" && sg === 2))) { v += bias.style.lv; notes.push(`${style}+${bias.style.lv}`); }
  const n = Number(hn);
  if (bias.num && n >= bias.num.from && n <= bias.num.to) { v += bias.num.lv; notes.push(`${n}番+${bias.num.lv}`); }
  return { value: v, note: notes.length ? `コースの傾向 ${notes.join("・")}` : "" };
}

export async function saveCourseBias(db, bias) {
  return saveComputedSetting(db, COURSE_BIAS_KEY, bias);
}
export async function loadCourseBias(db, { fresh = false } = {}) {
  const read = async () => {
    const v = await readSetting(db, COURSE_BIAS_KEY);
    return v && v.v === COURSE_BIAS_VERSION && v.courses ? v : null;
  };
  return fresh ? read() : memoized(COURSE_BIAS_KEY, read);
}
export async function loadCourseBiasManual(db, { fresh = false } = {}) {
  const read = async () => {
    const v = await readSetting(db, COURSE_BIAS_MANUAL_KEY);
    return v && typeof v === "object" && v.entries && typeof v.entries === "object" ? v.entries : {};
  };
  return fresh ? read() : memoized(COURSE_BIAS_MANUAL_KEY, read);
}
