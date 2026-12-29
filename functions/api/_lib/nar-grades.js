// 地方の重賞の格(2026-12-28 ユーザー要望「地方重賞についても管理するようにしたい。G1 と Jpn1 では格が違う。Jpn2 を勝った馬でも
// 中央 G3 で惨敗することはよくある」・仕様確認済み。docs/design/race-class.md「地方の重賞の格」)。
//
// - 一覧(どのレースがどの格か): 管理画面で足す・直す・消す。app_settings の1行 NAR_GRADES_KEY = { rows: [{ track, name, grade, from, to }] }。
//   地方の取り込みは条件(class_flags)に格の語が入らないことが多いため。条件・レース名に格の語があればそちらが先。
//   まだ一度も保存していなければ public/race-class.js の既定の一覧(東京大賞典・Jpn1)を使う。
// - 格の段(予想人気・仮想着順の式のクラスの段。中央 OP 4・L 5・G3 6・G2 7・G1 8): 夜間の計算(scripts/pace-nightly.mjs の 2a)が
//   computeNarGradeLevels で過去の結果から推し量って NAR_LEVELS_KEY に保存。管理画面で格ごとに手で上書き(NAR_MANUAL_KEY)。
//   使う段 = 手動 → 自動(馬が NAR_LEVEL_MIN_N 頭以上) → 既定(NAR_GRADE_DEFAULTS)。
// - 効かせるのは予想人気・仮想着順だけ(馬柱の昇級・降級の印は変えない。ユーザー判断)。
// - 中央・海外の格の段(2026-12-29 ユーザー要望「重賞の格付けも中央、地方、海外でまとめてコントロール」・仕様確認済み「1つの表、中央も直せる」):
//   既定は中央 OP 4・L 5・G3 6・G2 7・G1 8、海外は中央と同じ(G1+ は中央の G1 の2段上)。管理画面「重賞管理」タブ「重賞の格付け」で
//   格ごとに手で上書き(GRADE_MANUAL_KEY = { jra: { 格: 段 }, ovs: { 格: 段 } })。地方の自動の段・既定の段は中央の既定の物差し(4〜8)で
//   出しているので、中央の段を直したら同じ割合で換算する(toCentralScale)。地方の手動の段はそのまま。
// DB を読む関数は loadNarGrades だけ(app_settings 4行。2分使い回し)。ほかは DB 不使用(夜間の Node でも使う)。
import { readSetting, writeSetting, saveComputedSetting } from "./app-settings.js";
import { memoized, invalidateMemo } from "./memo-cache.js";
import { JRA_TRACKS, isOverseasTrack, NAR_GRADE_BY_NAME, openGradeStepOf } from "../../../public/race-class.js";

export const NAR_GRADES_KEY = "nar_graded_races";
export const NAR_LEVELS_KEY = "nar_grade_levels";
export const NAR_MANUAL_KEY = "nar_grade_levels_manual";
export const GRADE_MANUAL_KEY = "grade_levels_manual";
export const NAR_LEVELS_VERSION = 1;
export const NAR_LEVEL_MIN_N = 30;
const MEMO = "nar_grades";

// 格の区分。地区の重賞は S(南関東)・M(岩手)・H(北海道)・SP(東海)等の1〜3をまとめる。「重賞」は数字の無い地区の重賞
export const NAR_GRADES = [
  ["G1", "G1(東京大賞典など国際G1)"],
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
export const JRA_LEVEL_GRADES = [["G1", "G1"], ["G2", "G2"], ["G3", "G3"], ["L", "リステッド"], ["OP", "オープン"]];
export const JRA_LEVEL_DEFAULTS = { G1: 8, G2: 7, G3: 6, L: 5, OP: 4 };
export const OVS_LEVEL_GRADES = [["G1+", "G1+(国内G1より上)"], ["G1", "G1"], ["G2", "G2"], ["G3", "G3"], ["L", "リステッド"], ["OP", "オープン"]];
const OVS_G1PLUS_UP = 2; // 海外の G1+ の既定: 中央の G1 の2段上
const STEP_KEY = { 0: "OP", 1: "L", 2: "G3", 3: "G2", 4: "G1", 6: "G1+" };
const LEVEL_MAX = 12;
const round1 = (v) => Math.round(v * 10) / 10;

// 使う段 { jra: { 格: 段 }, ovs: { 格: 段 } }。gm: GRADE_MANUAL_KEY の値 | null
export function resolveJraOvsLevels(gm) {
  const jra = {};
  for (const [k] of JRA_LEVEL_GRADES) jra[k] = Number.isFinite(gm?.jra?.[k]) ? gm.jra[k] : JRA_LEVEL_DEFAULTS[k];
  const ovs = {};
  for (const [k] of OVS_LEVEL_GRADES) ovs[k] = Number.isFinite(gm?.ovs?.[k]) ? gm.ovs[k] : ovsDefaultOf(k, jra);
  return { jra, ovs };
}
// 海外の格の既定の段(中央の使う段に合わせる)
export function ovsDefaultOf(k, jra) {
  return k === "G1+" ? round1(jra.G1 + OVS_G1PLUS_UP) : jra[k];
}
const isDefaultJraOvs = ({ jra, ovs }) =>
  JRA_LEVEL_GRADES.every(([k]) => jra[k] === JRA_LEVEL_DEFAULTS[k]) && OVS_LEVEL_GRADES.every(([k]) => ovs[k] === ovsDefaultOf(k, JRA_LEVEL_DEFAULTS));

// 中央の既定の物差し(OP 4〜G1 8)の段 v を、直した中央の段の物差しへ換算する(区切りの間は直線、外は端の差だけずらす)
export function toCentralScale(v, jra) {
  if (!Number.isFinite(v) || !jra) return v;
  const pts = [[4, jra.OP], [5, jra.L], [6, jra.G3], [7, jra.G2], [8, jra.G1]];
  if (v <= 4) return round1(v + (jra.OP - 4));
  if (v >= 8) return round1(v + (jra.G1 - 8));
  const i = Math.min(3, Math.floor(v) - 4);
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
  const nk = nameKeyOf(race.race_name);
  if (!nk || /トライアル/.test(nk)) return null;
  const year = Number(String(race.race_date || "").slice(0, 4));
  const track = String(race.track || "").trim();
  for (const r of rows || []) {
    if (r.track && r.track !== track) continue;
    if (r.from != null && year < r.from) continue;
    if (r.to != null && year > r.to) continue;
    // 含む、または途中で切れた名前(地方の取り込みはレース名が切れることがある。「第26回名古屋グラン」。2026-12-28)が一覧の名前の頭と同じ。
    // 切れた名前は4文字以上のときだけ(短い名前でほかのレースに当てないため)
    const rk = nameKeyOf(r.name);
    if (nk.includes(rk) || (nk.length >= 4 && rk.startsWith(nk))) return r.grade;
  }
  return /重賞/.test(String(race.class_flags || "")) ? "R" : null;
}

// 使う段 { 区分: 段 }。auto: 夜間に保存したもの(computeNarGradeLevels の戻り値)| null、manual: { 区分: 段 }、
// jra: 中央の使う段(2026-12-29。自動・既定の段を直した中央の物差しへ換算する。無ければ換算しない)
export function resolveNarLevels(auto, manual, jra = null) {
  const out = {};
  for (const k of GRADE_KEYS) {
    const m = manual?.[k];
    const a = auto?.auto?.[k];
    out[k] = Number.isFinite(m) ? m : toCentralScale(a && a.n >= NAR_LEVEL_MIN_N && Number.isFinite(a.level) ? a.level : NAR_GRADE_DEFAULTS[k], jra);
  }
  return out;
}

// 採点で使う形 { rows, levels, jra, ovs, sig }(sig: 点数の使い回しのキーに入れる。中央・海外が既定のままなら前と同じ形にして、保存済みの点数を使い続ける)
// gm: 中央・海外の手動の段(GRADE_MANUAL_KEY。2026-12-29)
export function narGradesContext(saved, auto, manual, gm = null) {
  const rows = narGradeRowsOf(saved);
  const jo = resolveJraOvsLevels(gm);
  const levels = resolveNarLevels(auto, manual, jo.jra);
  return { rows, levels, jra: jo.jra, ovs: jo.ovs, sig: JSON.stringify(isDefaultJraOvs(jo) ? [rows, levels] : [rows, levels, jo.jra, jo.ovs]) };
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

// ---- 格の段の自動の推し量り(夜間の計算。DB 不使用) ----
// 地方の重賞(区分 g)で3着以内だった馬が、次に180日以内に走った中央のダートのオープン以上のレースでの着順の点
// (1 −(着順 − 1)÷(頭数 − 1)。1着 1・最下位 0)の平均を、中央のダートのオープン以上(段 4〜8)で3着以内だった馬の次走の平均と比べ、
// 同じ平均になる中央の段を g の段とする。次走のレースの格(段)ごとに比べて頭数で重み付けして平均する(次走の格の違いを均す)。
// 中央の段ごとの平均は段が上がるほど下がらないようにならす(隣と入れ替わっていれば平均する)。段は 3〜9 に収める。
// races: Map<id, { id, race_date, track, course_type, race_name, class_flags }>、results: [{ race_id, horse_key, status, finish_position }]、
// rows: 一覧、gradedMap: 中央の重賞一覧(条件に G の語が無い昔の重賞の格)、gradedRaceOf・raceClassOf: race-classification.js の関数
export function computeNarGradeLevels(races, results, rows, { gradedMap = null, gradedRaceOf = null, raceClassOf } = {}) {
  const fieldSize = new Map();
  const runs = new Map();
  for (const x of results) {
    if (x.status !== "finished" && x.status !== "stopped") continue;
    fieldSize.set(Number(x.race_id), (fieldSize.get(Number(x.race_id)) || 0) + 1);
    if (x.status !== "finished" || !(Number(x.finish_position) > 0) || !x.horse_key) continue;
    const r = races.get(Number(x.race_id));
    if (!r) continue;
    if (!runs.has(x.horse_key)) runs.set(x.horse_key, []);
    runs.get(x.horse_key).push({ r, fin: Number(x.finish_position) });
  }
  const levelCache = new Map();
  // 中央のダートのオープン以上の段(4〜8)| 地方の重賞の区分 | null
  const keyOfRace = (r) => {
    const id = Number(r.id);
    if (levelCache.has(id)) return levelCache.get(id);
    let k = null;
    const t = String(r.track || "").trim();
    if (JRA_TRACKS.includes(t)) {
      if (String(r.course_type || "").includes("ダ") && raceClassOf(r) === "open") {
        k = `J${4 + openGradeStepOf({ ...r, graded: gradedMap && gradedRaceOf ? gradedRaceOf(gradedMap, r) : null })}`;
      }
    } else k = narGradeKeyOf(r, rows);
    levelCache.set(id, k);
    return k;
  };
  const days = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;
  // byNext: 次走の段 → 前走の区分 → [点の合計, 頭数]
  const byNext = new Map();
  let from = "";
  let to = "";
  for (const list of runs.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => String(a.r.race_date).localeCompare(String(b.r.race_date)));
    for (let i = 0; i + 1 < list.length; i++) {
      const a = list[i];
      const b = list[i + 1];
      if (a.fin > 3) continue;
      const d = days(String(a.r.race_date), String(b.r.race_date));
      if (!(d > 0 && d <= 180)) continue;
      const nb = keyOfRace(b.r);
      if (!nb || !nb.startsWith("J")) continue;
      const ka = keyOfRace(a.r);
      if (!ka) continue;
      const n = fieldSize.get(Number(b.r.id)) || 0;
      if (n < 2 || b.fin > n) continue;
      const score = 1 - (b.fin - 1) / (n - 1);
      if (!byNext.has(nb)) byNext.set(nb, new Map());
      const m = byNext.get(nb);
      const cur = m.get(ka) || [0, 0];
      cur[0] += score;
      cur[1]++;
      m.set(ka, cur);
      const dt = String(b.r.race_date);
      if (!from || dt < from) from = dt;
      if (!to || dt > to) to = dt;
    }
  }
  const jraLevels = [4, 5, 6, 7, 8];
  const acc = Object.fromEntries(GRADE_KEYS.map((k) => [k, { w: 0, sum: 0, n: 0, score: 0 }]));
  const jra = {};
  for (const [nb, m] of byNext) {
    // 中央の段ごとの平均(5頭以上ある段だけ)を、段が上がるほど下がらないようにならす
    const pts = jraLevels.map((l) => [l, m.get(`J${l}`)]).filter(([, v]) => v && v[1] >= 5).map(([l, v]) => ({ l, y: v[0] / v[1], n: v[1] }));
    for (const p of pts) {
      const j = (jra[p.l] ||= { sum: 0, n: 0 });
      j.sum += p.y * p.n;
      j.n += p.n;
    }
    if (pts.length < 2) continue;
    const blocks = pts.map((p) => ({ ls: [p.l], y: p.y, n: p.n }));
    for (let i = 0; i + 1 < blocks.length;) {
      if (blocks[i].y > blocks[i + 1].y) {
        const a = blocks[i];
        const b = blocks[i + 1];
        blocks.splice(i, 2, { ls: [...a.ls, ...b.ls], y: (a.y * a.n + b.y * b.n) / (a.n + b.n), n: a.n + b.n });
        if (i > 0) i--;
      } else i++;
    }
    const curve = blocks.flatMap((bk) => bk.ls.map((l) => ({ l, y: bk.y })));
    const levelOf = (y) => {
      if (y <= curve[0].y) return curve[0].l - (curve[0].y - y) * 4; // 下へは点の差 0.25 で1段ほど伸ばす
      for (let i = 0; i + 1 < curve.length; i++) {
        const p = curve[i];
        const q = curve[i + 1];
        if (y <= q.y) return q.y > p.y ? p.l + ((y - p.y) / (q.y - p.y)) * (q.l - p.l) : (p.l + q.l) / 2;
      }
      const last = curve[curve.length - 1];
      return last.l + (y - last.y) * 4;
    };
    for (const k of GRADE_KEYS) {
      const v = m.get(k);
      if (!v || v[1] < 3) continue;
      const lv = Math.min(9, Math.max(3, levelOf(v[0] / v[1])));
      const a = acc[k];
      a.w += v[1];
      a.sum += lv * v[1];
      a.n += v[1];
      a.score += v[0];
    }
  }
  const auto = {};
  for (const k of GRADE_KEYS) {
    const a = acc[k];
    auto[k] = a.n ? { level: Math.round((a.sum / a.w) * 10) / 10, n: a.n, score: Math.round((a.score / a.n) * 1000) / 1000 } : { level: null, n: 0, score: null };
  }
  const jraOut = Object.fromEntries(Object.entries(jra).map(([l, j]) => [l, { score: Math.round((j.sum / j.n) * 1000) / 1000, n: j.n }]));
  return { v: NAR_LEVELS_VERSION, from, to, auto, jra: jraOut };
}
