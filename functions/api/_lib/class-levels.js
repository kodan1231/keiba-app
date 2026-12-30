// 条件戦の格付け = 中央の条件戦と地方の A・B・C級の対照表(2026-12-30 ユーザー要望「中央の格が地方のどの格に値するかの対照表」
// 「対照表も過去の成績から夜間計算」・仕様確認済み。docs/design/race-class.md「条件戦の格付け」)。
//
// 段は重賞の格付け(_lib/nar-grades.js)と同じ物差し(中央 OP 4・G1 8)。使う段 = 手動 → 自動(COND_MIN_N 頭以上)→ 既定。
// 区分のキー: 中央 "jra:maiden"・"jra:1win"・"jra:2win"・"jra:3win"、地方は南関東 "S:A1"〜"S:C3"・その他 "O:A"・"O:B"・"O:C"。
//   ばんえい(帯広)と、級の無い地方のレース(2歳・3歳の限定戦等)は null(分からない)
// DB 不使用(夜間の Node とサーバーで共用)。
import { JRA_TRACKS, isOverseasTrack, narLetterClassOf } from "../../../public/race-class.js";
import { raceClassOf } from "./race-classification.js";

export const NANKAN_TRACKS = ["大井", "川崎", "船橋", "浦和"];
export const COND_GROUPS = [
  { title: "中央", grades: [["jra:3win", "3勝"], ["jra:2win", "2勝"], ["jra:1win", "1勝"], ["jra:maiden", "新馬・未勝利"]] },
  { title: "南関東", grades: ["A1", "A2", "B1", "B2", "B3", "C1", "C2", "C3"].map((c) => [`S:${c}`, c]) },
  { title: "地方のその他", grades: ["A", "B", "C"].map((c) => [`O:${c}`, c]) },
];
// 既定(2026-12-31〜): 本番の結果 約30.6万行での試算値(computeCondLevels と同じ計算)。A1 は15頭しかいないので A2 と同じ。
// 2026-12-30 の仮の値(0.5刻み)は、試算で地方の予想を変更前より悪くした
export const COND_DEFAULTS = {
  "jra:3win": 3.2, "jra:2win": 1.1, "jra:1win": -1.1, "jra:maiden": -4.1,
  "S:A1": 1.6, "S:A2": 1.6, "S:B1": 0.3, "S:B2": -1.5, "S:B3": -1.8, "S:C1": -4.3, "S:C2": -6.9, "S:C3": -8.9,
  "O:A": -2.8, "O:B": -5.7, "O:C": -9.1,
};
export const COND_KEYS = Object.keys(COND_DEFAULTS);
export const COND_LABELS = Object.fromEntries(COND_GROUPS.flatMap((g) => g.grades));
export const COND_MIN_N = 30; // 自動の段を使う最低の馬の数(その格とほかの格の両方を走った馬)
// 段に上下限は置かない(2026-12-31。以前の −3〜8 は根拠が無く、未勝利・C1〜C3・他地区の B・C が全部 −3 に張り付いて差が消えていた)。
// 計算がおかしいときは値を丸めず、前の段を使う(keepCondIfBroken)
const NANKAN_LAST = { A: 2, B: 3, C: 3 };
const round1 = (v) => Math.round(v * 10) / 10;

// 地方のレース → "S:C1" 等 | null。南関東で数字の無い級は真ん中(2)、数字がその級より大きければ一番下にする
export function narCondKeyOf(race) {
  const t = String(race?.track ?? "").trim();
  if (!t || JRA_TRACKS.includes(t) || isOverseasTrack(t) || t.startsWith("帯広")) return null;
  const c = narLetterClassOf(race);
  if (!c) return null;
  return NANKAN_TRACKS.includes(t) ? `S:${c.letter}${Math.min(c.num ?? 2, NANKAN_LAST[c.letter])}` : `O:${c.letter}`;
}
// レース → 条件戦の区分 | null(オープン以上・障害・海外・分からない)
export function condKeyOf(race) {
  if (String(race?.course_type ?? "").includes("障")) return null;
  if (!JRA_TRACKS.includes(String(race?.track ?? "").trim())) return narCondKeyOf(race);
  const c = raceClassOf(race);
  return c && c !== "open" ? `jra:${c}` : null;
}

// 手動の段の検証。→ { manual: { 区分: 段 } } | { error }
export function normalizeCondManual(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "条件戦の手動の段の形が不正です" };
  const manual = {};
  for (const [k, v] of Object.entries(input)) {
    if (!COND_KEYS.includes(k)) return { error: `条件戦に格「${k}」はありません` };
    if (v === "" || v == null) continue;
    const n = Number(v);
    if (!Number.isFinite(n)) return { error: `条件戦の ${COND_LABELS[k]} の段は数で入れてください` };
    manual[k] = round1(n);
  }
  return { manual };
}

export const condAutoUsable = (a) => Boolean(a) && a.n >= COND_MIN_N && Number.isFinite(a.level);

// 使う段 { 区分: 段 }。auto: computeCondLevels の戻り値 | null、manual: { 区分: 段 } | null、
// scale: (段, 自動か) → 中央の OP〜G1 を手で直したときの換算(_lib/nar-grades.js の toCentralScale)
export function resolveCondLevels(auto, manual, scale = (v) => v) {
  const out = {};
  for (const k of COND_KEYS) {
    const a = auto?.levels?.[k];
    out[k] = Number.isFinite(manual?.[k]) ? manual[k] : condAutoUsable(a) ? scale(a.level, true) : scale(COND_DEFAULTS[k], false);
  }
  return out;
}

// 上の級が下の級を下回らないようにならす(隣どうしを馬の数で重み付けして平均する)。levels: { 区分: { level, n } } を書き換える
function smoothOrder(levels) {
  for (const { grades } of COND_GROUPS) {
    const blocks = [];
    for (const [k] of [...grades].reverse()) { // 下の級から上へ
      const a = levels[k];
      if (!condAutoUsable(a)) continue;
      blocks.push({ keys: [k], sum: a.level * a.n, n: a.n });
      while (blocks.length > 1) {
        const [p, q] = blocks.slice(-2);
        if (p.sum / p.n <= q.sum / q.n) break;
        blocks.splice(-2, 2, { keys: [...p.keys, ...q.keys], sum: p.sum + q.sum, n: p.n + q.n });
      }
    }
    for (const b of blocks) if (b.keys.length > 1) for (const k of b.keys) levels[k] = { ...levels[k], level: round1(b.sum / b.n) };
  }
}

// 自動の段(夜間・「自動で計算し直す」)。runs: [[馬, 格のキー, 着順の点(1着 1・最下位 0), 日付], …](オープン以上は "jra:G1"・"nar:Jpn1"・"ovs:G1" 等)。
// 「着順の点 = 最初に走った格ごとの平均 + その馬の力 − 傾き × 格の段」と見て、全部の走から同時に解き、中央の OP を 4・G1 を 8 にする
// (馬の力は平均0のばらつきとして扱う変量効果のモデル。ばらつきの大きさもデータから出す)。
// 重賞の段(続けて走った2走の差)と違う方式なのは、条件戦では勝って上がる・負けて下がるため、きっかけの1走の着順が必ず良すぎ・悪すぎて
// 差が何倍にも大きく出るから(2026-12-30 の模擬データ: 本当は 1 の1勝クラスが −15。馬ごとの平均を引くだけの方式でも幅が約1.4倍に広がった)。
// solve: 連立一次方程式を解く関数
// → { beta, runs, levels: { 区分: { level | null, n(その格とほかの格の両方を走った馬の数) } } }
export function computeCondLevels(runs, solve) {
  const levels = Object.fromEntries(COND_KEYS.map((k) => [k, { level: null, n: 0 }]));
  const out = { beta: null, runs: 0, levels };
  const byHorse = new Map();
  for (const [h, k, s, date] of runs) {
    if (!byHorse.has(h)) byHorse.set(h, []);
    byHorse.get(h).push([k, s, String(date || "")]);
  }
  let lists = [...byHorse.values()].map((l) => l.sort((a, b) => a[2].localeCompare(b[2])));
  const count = () => {
    const n = new Map();
    for (const l of lists) {
      const ks = new Set(l.map((x) => x[0]));
      if (ks.size >= 2) for (const k of ks) n.set(k, (n.get(k) || 0) + 1);
    }
    return n;
  };
  for (const [k, n] of count()) if (levels[k]) levels[k].n = n;
  // 馬の足りない格を外す(外すと材料の馬も減るので、足りる格だけになるまで繰り返す)
  let keys = null;
  for (let iter = 0; iter < 20; iter++) {
    const next = new Set([...count()].filter(([, c]) => c >= COND_MIN_N).map(([k]) => k));
    if (keys && next.size === keys.size) break;
    keys = next;
    lists = lists.map((l) => l.filter(([k]) => keys.has(k))).filter((l) => l.length);
  }
  if (!keys?.has("jra:OP") || !keys.has("jra:G1")) return out; // 物差しの両端が無い
  // 未知数: 格の u(= 傾き × 段。中央の OP を 0 に固定)と、最初に走った格ごとの平均 m
  const pos = new Map([...keys].filter((k) => k !== "jra:OP").map((k, i) => [k, i]));
  const K = pos.size;
  const starts = new Map([...new Set(lists.map((l) => l[0][0]))].map((k, i) => [k, K + i]));
  const M = K + starts.size;
  const N = lists.reduce((a, l) => a + l.length, 0);
  out.runs = N;
  let ratio = 2; // 1走のばらつきの分散 ÷ 馬の力の分散
  let u = null;
  for (let it = 0; it < 12; it++) {
    const A = Array.from({ length: M }, () => new Array(M).fill(0));
    const c = new Array(M).fill(0);
    for (const l of lists) {
      const n = l.length;
      const w = 1 / (n + ratio); // 馬の力を消去した重み(ratio が 0 なら馬ごとの平均を引くのと同じ)
      const cnt = new Map([[starts.get(l[0][0]), n]]); // 未知数の番号 → 係数の合計(m は +1、u は −1)
      let sum = 0;
      for (const [k, s] of l) {
        sum += s;
        const m = starts.get(l[0][0]);
        A[m][m] += 1;
        c[m] += s;
        const i = pos.get(k);
        if (i == null) continue;
        cnt.set(i, (cnt.get(i) || 0) - 1);
        A[i][i] += 1;
        c[i] -= s;
        A[i][m] -= 1;
        A[m][i] -= 1;
      }
      for (const [i, a] of cnt) {
        c[i] -= w * a * sum;
        for (const [j, b] of cnt) A[i][j] -= w * a * b;
      }
    }
    for (let i = 0; i < M; i++) A[i][i] += 1e-6; // つながっていない格があっても解けるように
    u = solve(A, c);
    if (!u || !u.every(Number.isFinite)) return out;
    // ばらつきの大きさを残差から出し直す(馬の中のばらつきと、馬ごとの平均のばらつき)
    let within = 0, between = 0, inv = 0;
    for (const l of lists) {
      const r = l.map(([k, s]) => s - u[starts.get(l[0][0])] + (pos.has(k) ? u[pos.get(k)] : 0));
      const mean = r.reduce((a, b) => a + b, 0) / r.length;
      for (const v of r) within += (v - mean) ** 2;
      between += mean * mean;
      inv += 1 / r.length;
    }
    const s2 = within / Math.max(1, N - lists.length);
    const t2 = Math.max(s2 / 100, (between - s2 * inv) / lists.length);
    const next = Math.min(100, Math.max(0.01, s2 / t2 || 2));
    const same = Math.abs(next - ratio) < 0.01;
    ratio = next;
    if (same) break;
  }
  const beta = u[pos.get("jra:G1")] / 4;
  if (!(beta > 0.005)) return out; // 格が上がっても点が下がらない(データがおかしい)
  out.beta = Math.round(beta * 10000) / 10000;
  for (const k of COND_KEYS) if (keys.has(k)) levels[k].level = round1(4 + u[pos.get(k)] / beta);
  smoothOrder(levels);
  return out;
}

// 計算がおかしい(格が上がっても着順の点が下がらない・数にならない)ときは、前の段を使う。→ { cond, kept }
export function keepCondIfBroken(next, prev) {
  const ok = (c) => Number.isFinite(c?.beta) && c.beta > 0 && Object.values(c.levels || {}).every((a) => a.level == null || Number.isFinite(a.level));
  return !ok(next) && ok(prev) ? { cond: prev, kept: true } : { cond: next, kept: false };
}

// 毎晩の揺れ止め: 前の段との差が step 未満の格は前の段のまま
export function stickyCondLevels(next, prev, step) {
  const levels = Object.fromEntries(Object.entries(next.levels).map(([k, a]) => {
    const p = prev?.levels?.[k];
    return [k, Number.isFinite(a.level) && Number.isFinite(p?.level) && Math.abs(a.level - p.level) < step ? { ...a, level: p.level } : { ...a }];
  }));
  smoothOrder(levels);
  return { ...next, levels };
}

// 夜間の計算から送られた値の検証(形の違うものは null)
export function cleanCondLevels(src) {
  if (!src || typeof src !== "object" || !src.levels || typeof src.levels !== "object") return null;
  const levels = Object.fromEntries(COND_KEYS.map((k) => {
    const a = src.levels[k];
    const ok = a && Number.isInteger(a.n) && a.n >= 0 && (a.level == null || Number.isFinite(a.level));
    return [k, ok ? { level: a.level ?? null, n: a.n } : { level: null, n: 0 }];
  }));
  return { beta: Number.isFinite(src.beta) ? src.beta : null, runs: Number.isInteger(src.runs) ? src.runs : 0, levels };
}
