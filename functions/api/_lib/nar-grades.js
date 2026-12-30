// 地方の重賞の格(2026-12-28 ユーザー要望「地方重賞についても管理するようにしたい。G1 と Jpn1 では格が違う。Jpn2 を勝った馬でも
// 中央 G3 で惨敗することはよくある」・仕様確認済み。docs/design/race-class.md「地方の重賞の格」)。
//
// - 一覧(どのレースがどの格か): 管理画面で足す・直す・消す。app_settings の1行 NAR_GRADES_KEY = { rows: [{ track, name, grade, from, to }] }。
//   地方の取り込みは条件(class_flags)に格の語が入らないことが多いため。条件・レース名に格の語があればそちらが先。
//   まだ一度も保存していなければ public/race-class.js の既定の一覧(東京大賞典・Jpn1)を使う。
// - 格の段(予想人気・仮想着順の式のクラスの段。中央 OP 4・L 5・G3 6・G2 7・G1 8): 夜間の計算(scripts/pace-nightly.mjs の 2a)が
//   computeGradeLevels(2026-12-29〜 中央・地方・海外をまとめて。以前は computeNarGradeLevels)で過去の結果から推し量って NAR_LEVELS_KEY に保存。管理画面で格ごとに手で上書き(NAR_MANUAL_KEY)。
//   使う段 = 手動 → 自動(馬が NAR_LEVEL_MIN_N 頭以上) → 既定(NAR_GRADE_DEFAULTS)。
// - 効かせるのは予想人気・仮想着順だけ(馬柱の昇級・降級の印は変えない。ユーザー判断)。
// - 中央・海外の格の段(2026-12-29 ユーザー要望「重賞の格付けも中央、地方、海外でまとめてコントロール」・仕様確認済み「1つの表、中央も直せる」):
//   既定は中央 OP 4・L 5・G3 6・G2 7・G1 8、海外は中央と同じ(G1+ は中央の G1 の2段上)。管理画面「重賞管理」タブ「重賞の格付け」で
//   格ごとに手で上書き(GRADE_MANUAL_KEY = { jra: { 格: 段 }, ovs: { 格: 段 } })。地方の自動の段・既定の段は中央の既定の物差し(4〜8)で
//   出しているので、中央の段を直したら同じ割合で換算する(toCentralScale)。地方の手動の段はそのまま。
// DB を読む関数は loadNarGrades だけ(app_settings 4行。2分使い回し)。ほかは DB 不使用(夜間の Node でも使う)。
import { readSetting, writeSetting, saveComputedSetting } from "./app-settings.js";
import { memoized, invalidateMemo } from "./memo-cache.js";
import { JRA_TRACKS, isOverseasTrack, NAR_GRADE_BY_NAME, openGradeStepOf, isFillyOnlyRace, hasNarLetterClass, narRaceNameMatches } from "../../../public/race-class.js";
import { COND_KEYS, COND_DEFAULTS, condKeyOf, computeCondLevels, resolveCondLevels, stickyCondLevels, normalizeCondManual } from "./class-levels.js";

export const NAR_GRADES_KEY = "nar_graded_races";
export const NAR_LEVELS_KEY = "nar_grade_levels";
export const NAR_MANUAL_KEY = "nar_grade_levels_manual";
export const GRADE_MANUAL_KEY = "grade_levels_manual";
export const NAR_LEVELS_VERSION = 2; // 2: 中央・地方・海外をまとめて推し量る(2026-12-29。computeGradeLevels)。1: 地方だけ(computeNarGradeLevels)
export const NAR_LEVEL_MIN_N = 30;
const MEMO = "nar_grades";

// 格の区分。地区の重賞は S(南関東)・M(岩手)・H(北海道)・SP(東海)等の1〜3をまとめる。「重賞」は数字の無い地区の重賞
export const NAR_GRADES = [
  ["G1", "G1"], // 2026-12-29 ユーザー要望で「(東京大賞典など国際G1)」を外した
  ["Jpn1", "Jpn1"],
  ["Jpn2", "Jpn2"],
  ["Jpn3", "Jpn3"],
  ["R1", "地区の重賞1(S1・M1・H1・SP1 等)"],
  ["R2", "地区の重賞2(S2・M2 等)"],
  ["R3", "地区の重賞3(S3・M3 等)"],
  ["R", "そのほかの重賞"],
];
const GRADE_KEYS = NAR_GRADES.map(([k]) => k);
// 既定の段(自動で決められず手動も無いとき。2026-12-28。Jpn2 を中央の G3 より下に置く)
export const NAR_GRADE_DEFAULTS = { G1: 8, Jpn1: 7, Jpn2: 5.5, Jpn3: 5, R1: 4.5, R2: 4, R3: 4, R: 4 };
const MAX_ROWS = 500;

// 中央・海外の格(2026-12-29)。キーはオープンの中の格の段(public/race-class.js の openGradeStepOf。OP 0・L 1・G3 2・G2 3・G1 4・海外の G1+ 6)と対応
// 名前は2026-12-29 ユーザー要望で短く(リステッド → L。「G1+(国内G1より上)」→ G1+)
export const JRA_LEVEL_GRADES = [["G1", "G1"], ["G2", "G2"], ["G3", "G3"], ["L", "L"], ["OP", "オープン"]];
export const JRA_LEVEL_DEFAULTS = { G1: 8, G2: 7, G3: 6, L: 5, OP: 4 };
export const OVS_LEVEL_GRADES = [["G1+", "G1+"], ["G1", "G1"], ["G2", "G2"], ["G3", "G3"], ["L", "L"], ["OP", "オープン"]];
const OVS_G1PLUS_UP = 2; // 海外の G1+ の既定: 中央の G1 の2段上
const STEP_KEY = { 0: "OP", 1: "L", 2: "G3", 3: "G2", 4: "G1", 6: "G1+" };
const LEVEL_MAX = 12;
const round1 = (v) => Math.round(v * 10) / 10;

// 自動の段(夜間・管理画面の「自動で計算し直す」が保存したもの。版2 は { jra, nar, ovs: { 格: { level, n } } }、版1 は地方だけ { auto: {…} })のうち、
// 馬の組が足りる格の段 { 格: 段 }
const autoUsable = (a) => a && a.n >= NAR_LEVEL_MIN_N && Number.isFinite(a.level);
function autoLevelsOf(auto, sys) {
  const src = sys === "nar" ? auto?.nar || auto?.auto : auto?.v === 2 ? auto?.[sys] : null;
  const out = {};
  for (const [k, a] of Object.entries(src || {})) if (autoUsable(a)) out[k] = a.level;
  return out;
}
// 自動の段の物差し(版2 は中央の自動の段。無い格は既定)
function autoBaseJra(auto) {
  const a = auto?.v === 2 ? autoLevelsOf(auto, "jra") : {};
  return Object.fromEntries(JRA_LEVEL_GRADES.map(([k]) => [k, Number.isFinite(a[k]) ? a[k] : JRA_LEVEL_DEFAULTS[k]]));
}

// 使う段 { jra: { 格: 段 }, ovs: { 格: 段 } }。gm: GRADE_MANUAL_KEY の値 | null、auto: 自動の段 | null(2026-12-29〜)。
// 中央 = 手動 → 自動 → 既定。海外 = 手動 → 自動(中央の物差しに換算)→ 中央に合わせた既定
export function resolveJraOvsLevels(gm, auto = null) {
  const base = autoBaseJra(auto);
  const jra = {};
  for (const [k] of JRA_LEVEL_GRADES) jra[k] = Number.isFinite(gm?.jra?.[k]) ? gm.jra[k] : base[k];
  const ao = autoLevelsOf(auto, "ovs");
  const ovs = {};
  for (const [k] of OVS_LEVEL_GRADES) {
    ovs[k] = Number.isFinite(gm?.ovs?.[k]) ? gm.ovs[k] : Number.isFinite(ao[k]) ? toCentralScale(ao[k], jra, base) : ovsDefaultOf(k, jra);
  }
  return { jra, ovs };
}
// 海外の格の既定の段(中央の使う段に合わせる)
export function ovsDefaultOf(k, jra) {
  return k === "G1+" ? round1(jra.G1 + OVS_G1PLUS_UP) : jra[k];
}
const isDefaultJraOvs = ({ jra, ovs }) =>
  JRA_LEVEL_GRADES.every(([k]) => jra[k] === JRA_LEVEL_DEFAULTS[k]) && OVS_LEVEL_GRADES.every(([k]) => ovs[k] === ovsDefaultOf(k, JRA_LEVEL_DEFAULTS));

// 中央の物差し from(既定は OP 4〜G1 8)での段 v を、中央の物差し jra へ換算する(区切りの間は直線、外は端の差だけずらす)
export function toCentralScale(v, jra, from = JRA_LEVEL_DEFAULTS) {
  if (!Number.isFinite(v) || !jra) return v;
  const pts = JRA_LEVEL_GRADES.map(([k]) => [from[k], jra[k]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)).sort((a, b) => a[0] - b[0])
    .filter((p, i, arr) => i === 0 || p[0] > arr[i - 1][0]);
  if (!pts.length) return v;
  if (v <= pts[0][0]) return round1(v + (pts[0][1] - pts[0][0]));
  const last = pts[pts.length - 1];
  if (v >= last[0]) return round1(v + (last[1] - last[0]));
  const i = pts.findIndex((p) => p[0] >= v) - 1;
  const [x0, y0] = pts[i];
  const [x1, y1] = pts[i + 1];
  return round1(y0 + ((v - x0) / (x1 - x0)) * (y1 - y0));
}

// 中央・海外の手動の段の検証。→ { gm } | { error }
export function normalizeGradeManual(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "手動の段の形が不正です" };
  const gm = { jra: {}, ovs: {} };
  for (const [sys, grades, label] of [["jra", JRA_LEVEL_GRADES, "中央"], ["ovs", OVS_LEVEL_GRADES, "海外"]]) {
    const src = input[sys] || {};
    if (typeof src !== "object" || Array.isArray(src)) return { error: `${label}の手動の段の形が不正です` };
    const keys = grades.map(([k]) => k);
    for (const [k, v] of Object.entries(src)) {
      if (!keys.includes(k)) return { error: `${label}に格「${k}」はありません` };
      if (v === "" || v == null) continue;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > LEVEL_MAX) return { error: `${label}の ${k} の段は0〜${LEVEL_MAX}の数で入れてください` };
      gm[sys][k] = round1(n);
    }
  }
  // 条件戦の手動の段(2026-12-30。_lib/class-levels.js)
  if (input.cond !== undefined) {
    const c = normalizeCondManual(input.cond);
    if (c.error) return c;
    gm.cond = c.manual;
  }
  return { gm };
}

// 中央・海外のレースのオープンの中の格の段 og(openGradeStepOf の値)を、使う段に合わせて直す(地方・分からない段はそのまま)
export function remapOpenStep(track, og, g) {
  if (!g || og == null || !Number.isFinite(Number(og))) return og;
  const key = STEP_KEY[Number(og)];
  if (!key) return og;
  const t = String(track ?? "").trim();
  let lv = null;
  if (isOverseasTrack(t)) lv = g.ovs?.[key];
  else if (JRA_TRACKS.includes(t) && key !== "G1+") lv = g.jra?.[key];
  return Number.isFinite(lv) ? round1(lv - 4) : og;
}

const nameKeyOf = (s) => String(s ?? "").normalize("NFKC").replace(/\s/g, "").replace(/^第\d+回/, "").replace(/競走$/, "");
const isNarTrack = (track) => {
  const t = String(track ?? "").trim();
  return Boolean(t) && !JRA_TRACKS.includes(t) && !isOverseasTrack(t);
};

// 条件・レース名の格の語 → 区分(無ければ null)
function gradeKeyOfText(s) {
  const t = String(s ?? "").normalize("NFKC");
  let m = t.match(/Jpn\s*([1-3]|I{1,3})(?![0-9I])/i);
  if (m) return `Jpn${/^\d$/.test(m[1]) ? m[1] : m[1].length}`;
  m = t.match(/(?:^|[^A-Za-z])G([1-3]|I{1,3})(?![0-9I])/);
  if (m) { const n = /^\d$/.test(m[1]) ? Number(m[1]) : m[1].length; return n === 1 ? "G1" : `Jpn${n}`; }
  m = t.match(/(?:^|[^A-Za-z])(SP|S|M|H)([1-3])(?![0-9])/);
  if (m) return `R${m[2]}`;
  return null;
}

// 保存された一覧(無ければ既定の一覧)
export function narGradeRowsOf(saved) {
  if (saved && Array.isArray(saved.rows)) return saved.rows;
  return NAR_GRADE_BY_NAME.map(([name, grade]) => ({ track: "", name, grade, from: null, to: null }));
}

// 一覧の検証(管理画面の保存)。→ { rows } | { error }
export function normalizeNarGradeRows(input) {
  if (!Array.isArray(input)) return { error: "一覧の形が不正です" };
  if (input.length > MAX_ROWS) return { error: `一覧は${MAX_ROWS}件までです` };
  const rows = [];
  const seen = new Set();
  for (const [i, r] of input.entries()) {
    const name = String(r?.name ?? "").normalize("NFKC").trim();
    const track = String(r?.track ?? "").normalize("NFKC").trim();
    const grade = String(r?.grade ?? "").trim();
    const yr = (v) => (v === "" || v == null ? null : Number(v));
    const from = yr(r?.from);
    const to = yr(r?.to);
    if (!name || name.length > 40) return { error: `${i + 1}行目: レース名を40文字以内で入れてください` };
    if (track.length > 20) return { error: `${i + 1}行目: 競馬場が長すぎます` };
    if (!GRADE_KEYS.includes(grade)) return { error: `${i + 1}行目: 格を選んでください` };
    for (const y of [from, to]) if (y != null && !(Number.isInteger(y) && y >= 1990 && y <= 2100)) return { error: `${i + 1}行目: 年は1990〜2100の数で入れてください` };
    if (from != null && to != null && from > to) return { error: `${i + 1}行目: 「何年から」が「何年まで」より後です` };
    const k = `${track}|${nameKeyOf(name)}|${from}|${to}`;
    if (seen.has(k)) return { error: `${i + 1}行目: 同じ行が2つあります(${name})` };
    seen.add(k);
    rows.push({ track, name, grade, from, to });
  }
  return { rows };
}

// 手動の段の検証。→ { manual } | { error }
export function normalizeNarManual(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "手動の段の形が不正です" };
  const manual = {};
  for (const [k, v] of Object.entries(input)) {
    if (!GRADE_KEYS.includes(k)) return { error: `格「${k}」はありません` };
    if (v === "" || v == null) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > LEVEL_MAX) return { error: `${k} の段は0〜${LEVEL_MAX}の数で入れてください` };
    manual[k] = Math.round(n * 10) / 10;
  }
  return { manual };
}

// レース → 地方の重賞の区分(地方の競馬場のレースだけ。当たらなければ null)。rows: narGradeRowsOf の戻り値
export function narGradeKeyOf(race, rows) {
  if (!race || !isNarTrack(race.track)) return null;
  const byText = gradeKeyOfText(race.class_flags) || gradeKeyOfText(race.race_name);
  if (byText) return byText;
  const year = Number(String(race.race_date || "").slice(0, 4));
  const track = String(race.track || "").trim();
  for (const r of rows || []) {
    if (r.track && r.track !== track) continue;
    if (r.from != null && year < r.from) continue;
    if (r.to != null && year > r.to) continue;
    // 名前の末尾が一致、または途中で切れた名前(「第26回名古屋グラン」。2026-12-28)が一覧の名前の頭と同じ。
    // A・B・C の級があるレースは当てない(2026-12-30。以前は「含む」で、C1 の「来年も門別でJBC2歳優駿(C1)」が Jpn1 になっていた)
    if (narRaceNameMatches(race.race_name, r.name, race.class_flags, { truncated: true })) return hasNarLetterClass(race) ? null : r.grade;
  }
  return /重賞/.test(String(race.class_flags || "")) ? "R" : null;
}

// 使う段 { 区分: 段 }。auto: 自動の段(computeGradeLevels の戻り値。版1 の地方だけの形も読む)| null、manual: { 区分: 段 }、
// jra: 中央の使う段(2026-12-29。自動の段は自動の中央の物差しから、既定の段は既定の物差しから、使う中央の物差しへ換算する。無ければ換算しない)
export function resolveNarLevels(auto, manual, jra = null) {
  const out = {};
  const an = autoLevelsOf(auto, "nar");
  const base = autoBaseJra(auto);
  for (const k of GRADE_KEYS) {
    const m = manual?.[k];
    out[k] = Number.isFinite(m) ? m : Number.isFinite(an[k]) ? toCentralScale(an[k], jra, base) : toCentralScale(NAR_GRADE_DEFAULTS[k], jra);
  }
  return out;
}

// 採点で使う形 { rows, levels, jra, ovs, cond, sig }(cond: 条件戦の段。2026-12-30。_lib/class-levels.js。sig: 点数の使い回しのキーに入れる。中央・海外が既定のままなら前と同じ形にして、保存済みの点数を使い続ける)
// gm: 中央・海外の手動の段(GRADE_MANUAL_KEY。2026-12-29)
export function narGradesContext(saved, auto, manual, gm = null) {
  const rows = narGradeRowsOf(saved);
  const jo = resolveJraOvsLevels(gm, auto);
  const levels = resolveNarLevels(auto, manual, jo.jra);
  const base = autoBaseJra(auto);
  const cond = resolveCondLevels(auto?.cond, gm?.cond, (v, isAuto) => toCentralScale(v, jo.jra, isAuto ? base : JRA_LEVEL_DEFAULTS));
  return { rows, levels, jra: jo.jra, ovs: jo.ovs, cond, sig: JSON.stringify([...(isDefaultJraOvs(jo) ? [rows, levels] : [rows, levels, jo.jra, jo.ovs]), ...(COND_KEYS.some((k) => cond[k] !== COND_DEFAULTS[k]) ? [cond] : [])]) };
}

// 地方の重賞のレースのオープンの中の格の段(クラスの段 − 4。当たらなければ null)
export function narOpenStepOf(race, nar) {
  if (!nar) return null;
  const k = narGradeKeyOf(race, nar.rows);
  return k ? Math.round((nar.levels[k] - 4) * 10) / 10 : null;
}

export async function loadNarGrades(db, { fresh = false } = {}) {
  const load = async () => {
    const [saved, auto, manual, gm] = await Promise.all([
      readSetting(db, NAR_GRADES_KEY).catch(() => null),
      readSetting(db, NAR_LEVELS_KEY).catch(() => null),
      readSetting(db, NAR_MANUAL_KEY).catch(() => null),
      readSetting(db, GRADE_MANUAL_KEY).catch(() => null),
    ]);
    return { saved, auto, manual: manual || {}, gm: gm || { jra: {}, ovs: {} }, ...narGradesContext(saved, auto, manual || {}, gm) };
  };
  return fresh ? load() : memoized(MEMO, load);
}
export async function saveNarGradeRows(db, rows) {
  await writeSetting(db, NAR_GRADES_KEY, { rows });
  invalidateMemo(MEMO);
}
export async function saveNarManual(db, manual) {
  await writeSetting(db, NAR_MANUAL_KEY, manual);
  invalidateMemo(MEMO);
}
export async function saveGradeManual(db, gm) {
  await writeSetting(db, GRADE_MANUAL_KEY, gm);
  invalidateMemo(MEMO);
}
export async function saveNarLevels(db, levels) {
  const saved = await saveComputedSetting(db, NAR_LEVELS_KEY, levels);
  invalidateMemo(MEMO);
  return saved;
}

// ---- 格の段の自動の推し量り(夜間の計算・管理画面の「自動で計算し直す」。DB 不使用) ----
// 2026-12-29〜(ユーザー要望「過去の成績を元に自動算出」・仕様確認済み「中央も含めて全部」。docs/design/race-class.md「重賞の格付け」):
// 中央(OP・L・G3・G2・G1)・地方(G1・Jpn1〜3・地区の重賞・そのほか)・海外(G1+・G1〜G3・L・OP)の格を1つの物差しに乗せる。
// 同じ馬が続けて(180日以内)別の格を走ったとき、着順の点(1 −(着順 − 1)÷(頭数 − 1)。1着 1・最下位 0)の差を
// 「2つの格の段の差 × 傾き」と見て、全部の組から最小二乗で各格の値を出す。中央の OP を 4・G1 を 8 に固定して段にする
// (傾き = 中央の G1 と OP の値の差 ÷ 4)。障害・牝馬限定のレースは使わない。馬の組が GRADE_PAIR_MIN に届かない格は外して解き直す。
// 以前(2026-12-28)は地方の重賞の3着以内の馬の次走の中央での着順を、中央の OP〜G1 の次走と比べていた(computeNarGradeLevels。版1)。
// races: Map<id, { id, race_date, track, course_type, race_name, class_flags }>、results: [{ race_id, horse_key, status, finish_position }]、
// rows: 地方の重賞の一覧、gradedMap・gradedRaceOf: 中央の重賞一覧(条件に G の語が無い昔の重賞の格)、raceClassOf: race-classification.js の関数、
// fieldSizeOf: (race_id) → 頭数 | null(海外のレースは日本の馬の結果しか無いので races.field_size を渡す)
export const GRADE_PAIR_MIN = NAR_LEVEL_MIN_N;
const PAIR_DAYS = 180;
export function computeGradeLevels(races, results, rows, { gradedMap = null, gradedRaceOf = null, raceClassOf, fieldSizeOf = null } = {}) {
  const counted = new Map();
  for (const x of results) {
    if (x.status !== "finished" && x.status !== "stopped") continue;
    counted.set(Number(x.race_id), (counted.get(Number(x.race_id)) || 0) + 1);
  }
  const sizeOf = (id) => Number(fieldSizeOf?.(id)) || counted.get(id) || 0;
  const keyCache = new Map();
  // レース → "jra:G1" 等 | null
  const keyOfRace = (r) => {
    const id = Number(r.id);
    if (keyCache.has(id)) return keyCache.get(id);
    let k = null;
    const t = String(r.track || "").trim();
    if (!String(r.course_type || "").includes("障") && !isFillyOnlyRace(r)) {
      if (JRA_TRACKS.includes(t)) {
        if (raceClassOf(r) === "open") {
          const g = STEP_KEY[openGradeStepOf({ ...r, graded: gradedMap && gradedRaceOf ? gradedRaceOf(gradedMap, r) : null })];
          if (g && g !== "G1+") k = `jra:${g}`;
        }
      } else if (isOverseasTrack(t)) {
        const step = openGradeStepOf(r);
        if (raceClassOf(r) === "open" || step > 0) k = STEP_KEY[step] ? `ovs:${STEP_KEY[step]}` : null;
      } else {
        const g = narGradeKeyOf(r, rows);
        if (g) k = `nar:${g}`;
      }
    }
    keyCache.set(id, k);
    return k;
  };
  const condCache = new Map();
  const condKeyCached = (r) => {
    const id = Number(r.id);
    if (!condCache.has(id)) condCache.set(id, condKeyOf(r));
    return condCache.get(id);
  };
  // 馬ごとの格のある走(着順の点つき)
  const runs = new Map();
  const condRuns = []; // 条件戦の段の推し量りの材料(2026-12-30。[馬, 格のキー, 着順の点, 日付])
  for (const x of results) {
    if (x.status !== "finished" || !(Number(x.finish_position) > 0) || !x.horse_key) continue;
    const r = races.get(Number(x.race_id));
    if (!r) continue;
    const k = keyOfRace(r);
    const ck = k || condKeyCached(r);
    if (!ck) continue;
    const n = sizeOf(Number(r.id));
    if (n < 2 || Number(x.finish_position) > n) continue;
    condRuns.push([x.horse_key, ck, 1 - (Number(x.finish_position) - 1) / (n - 1), r.race_date]);
    if (!k) continue;
    if (!runs.has(x.horse_key)) runs.set(x.horse_key, []);
    runs.get(x.horse_key).push({ date: String(r.race_date), k, s: 1 - (Number(x.finish_position) - 1) / (n - 1) });
  }
  const days = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;
  const pairs = []; // [前の格, 次の格, 次の点 − 前の点]
  let from = "";
  let to = "";
  for (const list of runs.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 0; i + 1 < list.length; i++) {
      const a = list[i];
      const b = list[i + 1];
      if (a.k === b.k) continue;
      const d = days(a.date, b.date);
      if (!(d > 0 && d <= PAIR_DAYS)) continue;
      pairs.push([a.k, b.k, b.s - a.s]);
      if (!from || b.date < from) from = b.date;
      if (!to || b.date > to) to = b.date;
    }
  }
  // 組の数(全部の組で数える。表に出す)
  const nAll = new Map();
  for (const [a, b] of pairs) { nAll.set(a, (nAll.get(a) || 0) + 1); nAll.set(b, (nAll.get(b) || 0) + 1); }
  // 組の足りない格を外しながら解く(外すと組が減るので、足りる格だけになるまで繰り返す)
  let keys = new Set([...nAll].filter(([, n]) => n >= GRADE_PAIR_MIN).map(([k]) => k));
  let use = [];
  for (let iter = 0; iter < 10; iter++) {
    use = pairs.filter(([a, b]) => keys.has(a) && keys.has(b));
    const n = new Map();
    for (const [a, b] of use) { n.set(a, (n.get(a) || 0) + 1); n.set(b, (n.get(b) || 0) + 1); }
    const next = new Set([...keys].filter((k) => (n.get(k) || 0) >= GRADE_PAIR_MIN));
    if (next.size === keys.size) break;
    keys = next;
  }
  const out = { v: NAR_LEVELS_VERSION, from, to, pairs: use.length, beta: null, jra: {}, nar: {}, ovs: {}, cond: computeCondLevels(condRuns, solveLinear) };
  const put = (k, level) => {
    const [sys, g] = k.split(":");
    out[sys][g] = { level, n: nAll.get(k) || 0 };
  };
  for (const [k] of nAll) put(k, null);
  for (const [g] of JRA_LEVEL_GRADES) if (!out.jra[g]) out.jra[g] = { level: null, n: 0 };
  for (const [g] of NAR_GRADES) if (!out.nar[g]) out.nar[g] = { level: null, n: 0 };
  for (const [g] of OVS_LEVEL_GRADES) if (!out.ovs[g]) out.ovs[g] = { level: null, n: 0 };
  if (!keys.has("jra:OP") || !keys.has("jra:G1")) return out; // 物差しの両端が無い
  // 最小二乗: 次の点 − 前の点 ≈ u[前] − u[次](u = 傾き × 段。段が上がると点が下がる)。中央の OP の u を 0 に固定する
  const idx = [...keys].filter((k) => k !== "jra:OP");
  const pos = new Map(idx.map((k, i) => [k, i]));
  const m = idx.length;
  const A = Array.from({ length: m }, () => new Array(m).fill(0));
  const c = new Array(m).fill(0);
  for (const [a, b, y] of use) {
    const ia = pos.get(a);
    const ib = pos.get(b);
    if (ia != null) { A[ia][ia] += 1; c[ia] += y; }
    if (ib != null) { A[ib][ib] += 1; c[ib] -= y; }
    if (ia != null && ib != null) { A[ia][ib] -= 1; A[ib][ia] -= 1; }
  }
  for (let i = 0; i < m; i++) A[i][i] += 1e-6; // つながっていない格があっても解けるように
  const u = solveLinear(A, c);
  if (!u) return out;
  const uOf = (k) => (k === "jra:OP" ? 0 : u[pos.get(k)]);
  const beta = uOf("jra:G1") / 4;
  if (!(beta > 0.005)) return out; // 格が上がっても点が下がらない(データがおかしい)
  out.beta = Math.round(beta * 10000) / 10000;
  for (const k of keys) put(k, k === "jra:OP" ? 4 : k === "jra:G1" ? 8 : round1(Math.min(12, Math.max(2, 4 + uOf(k) / beta))));
  return out;
}

// 連立一次方程式 A x = c(部分ピボットのガウスの消去法。解けなければ null)
function solveLinear(A, c) {
  const n = c.length;
  const M = A.map((row, i) => [...row, c[i]]);
  for (let col = 0; col < n; col++) {
    let p = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[p][col])) p = r;
    if (Math.abs(M[p][col]) < 1e-12) return null;
    [M[col], M[p]] = [M[p], M[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      if (f) for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// 自動の段を保存するときの揺れ止め(毎晩の計算で 0.1 ずつ動くと、段を入れた点数の使い回しのキーが毎晩変わって作り直しになるため)。
// prev(前に保存した版2 の自動の段)と比べ、差が GRADE_STICKY 未満の格は前の段のままにする(管理画面の「自動で計算し直す」は使わない)
export const GRADE_STICKY = 0.2;
export function stickyGradeLevels(next, prev) {
  if (!next || prev?.v !== 2) return next;
  const out = { ...next };
  for (const sys of ["jra", "nar", "ovs"]) {
    out[sys] = { ...next[sys] };
    for (const [k, a] of Object.entries(next[sys] || {})) {
      const p = prev[sys]?.[k];
      if (Number.isFinite(a.level) && Number.isFinite(p?.level) && Math.abs(a.level - p.level) < GRADE_STICKY) out[sys][k] = { ...a, level: p.level };
    }
  }
  if (next.cond) out.cond = stickyCondLevels(next.cond, prev.cond, GRADE_STICKY);
  return out;
}
