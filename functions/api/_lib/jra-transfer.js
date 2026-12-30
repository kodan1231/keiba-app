// 前走が中央の馬の加点(2026-12-30 ユーザー要望「地方競馬において、前走が中央の成績だった場合、評価をアップ」
// 「加点は過去の成績から自動的に算出・管理画面で微調整」・仕様確認済み。docs/design/race-class.md「前走中央の加点」)。
//
// 地方のレースで、前走が中央の馬の軸指数・相手指数へ点を足す(_lib/race-factors.js の totalAdjust。コースの傾向と同じ所)。着順は問わない(大敗でも足す)。
// 分ける組 = 今回の地方の級(_lib/class-levels.js の "S:C1"・"O:C" 等。級の無いレースは "none")× 前走の中央の格(maiden・1win・2win・3win・open)。
//   今回が重賞・オープンのレース、前走が障害・海外、ばんえいは対象外。
// 自動(夜間の 2a): 加点を抜いた指数で採点した過去の地方のレースから、「指数が同じ馬より何点分よく3着以内に来たか」を組ごとに出す。
//   1. 着順の並び(1〜3着)が exp(α × 指数 + 組の強さ) の大きい順に決まりやすいとして α を学ぶ(Plackett–Luce)
//   2. 全部の組をまとめて「1段下がるごとの強さ」γ を学ぶ(級なしの組は除く)
//   3. 組ごとの強さを学び、馬の数 n に応じて γ × 段の差へ寄せる(n ÷ (n + SHRINK))。30頭未満は γ × 段の差をそのまま使う(級なしは 0)
//   点 = 強さ ÷ α(指数で何点分か)。0〜AUTO_MAX に収め、前の晩との差が STICKY 未満なら前の点のまま
//   前走が中央の馬が全体で MIN_TOTAL 頭に届かない・α が正でないときは、1段につき FALLBACK_STEP 点(上限 FALLBACK_MAX)
// 手動(管理画面): 全体の倍率 rate(0〜2。自動の点に掛ける)と、組ごとの点(0〜MANUAL_MAX。そのまま使う。倍率は掛けない)。夜間の計算は書き換えない。
import { readSetting, writeSetting, saveComputedSetting } from "./app-settings.js";
import { memoized, invalidateMemo } from "./memo-cache.js";
import { JRA_TRACKS, isOverseasTrack } from "../../../public/race-class.js";
import { COND_GROUPS, COND_DEFAULTS, COND_LABELS, narCondKeyOf } from "./class-levels.js";
import { raceClassOf } from "./race-classification.js";
import { narOpenStepOf } from "./nar-grades.js";

export const TRANSFER_KEY = "jra_transfer_bonus";
export const TRANSFER_MANUAL_KEY = "jra_transfer_bonus_manual";
export const TRANSFER_VERSION = 1;
export const TRANSFER_PREVS = [["maiden", "未勝利"], ["1win", "1勝"], ["2win", "2勝"], ["3win", "3勝"], ["open", "オープン以上"]]; // maiden は新馬も含む
export const TRANSFER_TARGETS = [...COND_GROUPS.slice(1).flatMap((g) => g.grades.map(([k]) => [k, `${g.title} ${COND_LABELS[k]}`])), ["none", "級なし(2歳・3歳戦など)"]];
export const TRANSFER_GROUPS = TRANSFER_TARGETS.flatMap(([t]) => TRANSFER_PREVS.map(([p]) => `${t}|${p}`));
export const MIN_GROUP = 30;
export const MIN_TOTAL = 100;
export const SHRINK = 60;
export const AUTO_MAX = 10;
export const MANUAL_MAX = 20;
export const RATE_MAX = 2;
export const FALLBACK_STEP = 2;
export const FALLBACK_MAX = 6;
export const STICKY = 0.5;
const DEPTH = 3;
const PREV_LABEL = Object.fromEntries(TRANSFER_PREVS);
const r1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// 今回のレース → 組の「今回の級」| null(対象外)。nar: _lib/nar-grades.js の narGradesContext の戻り値
export function transferTargetOf(race, nar = null) {
  const t = String(race?.track ?? "").trim();
  if (!t || JRA_TRACKS.includes(t) || isOverseasTrack(t) || t.startsWith("帯広") || String(race?.course_type ?? "").includes("障")) return null;
  if (narOpenStepOf(race, nar) != null) return null;
  const k = narCondKeyOf(race);
  if (k) return k;
  return raceClassOf(race) === "open" ? null : "none";
}

// 中央の格が今回の級より何段上か(級なしは null)。cond: 条件戦の段、jra: 中央のオープンの中の段
export function transferStepsOf(group, cond, jra = null) {
  const [target, prev] = group.split("|");
  if (target === "none") return null;
  const c = cond || COND_DEFAULTS;
  const from = prev === "open" ? jra?.OP ?? 4 : c[`jra:${prev}`];
  return r1(from - c[target]);
}
const fallbackOf = (d) => (d == null ? 0 : r1(clamp(d * FALLBACK_STEP, 0, FALLBACK_MAX)));

// 使う点。→ { axis, partner, src: "manual"|"auto"|"default" }
export function transferUsedOf(group, auto, manual, cond, jra = null) {
  const m = manual?.points?.[group];
  if (Number.isFinite(m)) return { axis: m, partner: m, src: "manual" };
  const rate = Number.isFinite(manual?.rate) ? manual.rate : 1;
  const a = auto?.ok ? auto.groups?.[group] : null;
  const base = a && Number.isFinite(a.axis) && Number.isFinite(a.partner) ? a : null;
  const f = fallbackOf(transferStepsOf(group, cond, jra));
  return { axis: r1((base ? base.axis : f) * rate), partner: r1((base ? base.partner : f) * rate), src: base ? "auto" : "default" };
}

// このレースの加点 { target, points: { 前走の格: [軸, 相手] } } | null(対象外)。点数の使い回しのキーにも入れる
export function transferOf(race, auto, manual, nar) {
  const target = transferTargetOf(race, nar);
  if (!target) return null;
  return {
    target,
    points: Object.fromEntries(TRANSFER_PREVS.map(([p]) => {
      const u = transferUsedOf(`${target}|${p}`, auto, manual, nar?.cond, nar?.jra);
      return [p, [u.axis, u.partner]];
    })),
  };
}

// 1頭分。last: 前走(取消・除外を除く一番新しい走)、info: ctx.flatById の値(クラス)。前走が中央の平地でなければ null。
// → { prev, axis, partner, note }
export function transferPointsOf(transfer, last, info) {
  if (!JRA_TRACKS.includes(String(last?.track ?? "").trim()) || String(last.course_type ?? "").includes("障")) return null;
  const prev = info?.cls;
  const p = transfer.points[prev];
  if (!p) return null;
  const [axis, partner] = p;
  const note = axis || partner ? `前走中央 ${PREV_LABEL[prev]}${axis === partner ? `+${axis}` : ` 軸+${axis}・相手+${partner}`}` : "";
  return { prev, axis, partner, note };
}

// ---- 自動の算出(夜間の Node。DB 不使用) ----

// 1〜3着の並びの対数尤度の傾きと曲がり。強さ = base[i] + x[i] × θ の θ を1つだけ動かす。rows: [{ s: 強さ, x, order }]
function newton1(rows, start = 0, ridge = 1e-3) {
  let th = start;
  for (let it = 0; it < 40; it++) {
    let g = -ridge * th, h = ridge;
    for (const { s, x, order } of rows) {
      const n = s.length;
      const used = new Uint8Array(n);
      const e = new Float64Array(n);
      let mx = -Infinity;
      for (let i = 0; i < n; i++) { e[i] = s[i] + x[i] * th; if (e[i] > mx) mx = e[i]; }
      for (let i = 0; i < n; i++) e[i] = Math.exp(e[i] - mx);
      for (const c of order) {
        let z = 0, m = 0, q = 0;
        for (let i = 0; i < n; i++) if (!used[i]) { z += e[i]; m += e[i] * x[i]; q += e[i] * x[i] * x[i]; }
        if (!(z > 0)) break;
        m /= z;
        g += x[c] - m;
        h += q / z - m * m;
        used[c] = 1;
      }
    }
    const step = clamp(g / h, -2, 2);
    th += step;
    if (Math.abs(step) < 1e-6) break;
  }
  return th;
}

// 強さ → 各馬の3着以内の見込み(Harville)
export function top3Probs(s) {
  const mx = Math.max(...s);
  const e = s.map((v) => Math.exp(v - mx));
  const Z = e.reduce((a, b) => a + b, 0);
  const n = s.length;
  const p = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const p1 = e[i] / Z;
    p[i] += p1;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const p2 = (p1 * e[j]) / (Z - e[i]);
      p[j] += p2;
      const rest = Z - e[i] - e[j];
      if (rest > 0) for (let k = 0; k < n; k++) if (k !== i && k !== j) p[k] += (p2 * e[k]) / rest;
    }
  }
  return p.map((v) => Math.min(1, v));
}

// rows: [{ date, target, horses: [{ ax, pa, prev, fin }] }](地方の対象のレース全部。前走が中央の馬がいないレースも α を学ぶのに使う)、
// cond・jra: その晩の対照表、prevAuto: 前の晩の保存(揺れ止め)
// → { v, ok, from, to, races, horses, per_step: { axis, partner }, groups: { 組: { n, d, act, exp, raw_axis, raw_partner, axis, partner } } }
export function computeTransfer(rows, { cond, jra = null, prevAuto = null } = {}) {
  const usable = [];
  for (const r of rows) {
    if (r.horses.length < DEPTH + 1) continue;
    const order = r.horses.map((h, i) => [h.fin, i]).filter(([f]) => f >= 1 && f <= DEPTH).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    if (order.length < DEPTH) continue;
    usable.push({ ...r, order });
  }
  const withPrev = usable.filter((r) => r.horses.some((h) => h.prev));
  const stat = Object.fromEntries(TRANSFER_GROUPS.map((k) => [k, { n: 0, d: transferStepsOf(k, cond, jra), act: 0, exp: 0 }]));
  let total = 0;
  const seenRaces = new Map(); // 組 → その組の馬がいるレース
  for (const r of withPrev) {
    for (const h of r.horses) {
      const k = `${r.target}|${h.prev}`;
      const st = h.prev ? stat[k] : null;
      if (!st) continue;
      st.n++;
      total++;
      if (h.fin >= 1 && h.fin <= 3) st.act++;
      if (!seenRaces.has(k)) seenRaces.set(k, new Set());
      seenRaces.get(k).add(r);
    }
  }
  const dates = usable.map((r) => r.date).sort();
  const out = { v: TRANSFER_VERSION, ok: false, from: dates[0] || "", to: dates[dates.length - 1] || "", races: usable.length, horses: total, per_step: { axis: null, partner: null }, groups: {} };
  for (const k of TRANSFER_GROUPS) out.groups[k] = { ...stat[k], act: 0, exp: 0, raw_axis: null, raw_partner: null, axis: null, partner: null };
  const done = {};
  if (total >= MIN_TOTAL) {
    for (const [kind, f] of [["axis", "ax"], ["partner", "pa"]]) {
      const zero = (n) => new Array(n).fill(0);
      let alpha = newton1(usable.map((r) => ({ s: zero(r.horses.length), x: r.horses.map((h) => h[f] / 10), order: r.order })));
      const stepX = (r) => r.horses.map((h) => (h.prev ? stat[`${r.target}|${h.prev}`]?.d ?? 0 : 0));
      const bases = withPrev.map((r) => ({ r, x: r.horses.map((h) => h[f] / 10), dx: stepX(r) }));
      let gamma = 0;
      // α と γ を交互に(前走が中央の馬の強さを除いて α を決める)
      for (let it = 0; it < 4; it++) {
        gamma = newton1(bases.map((b) => ({ s: b.x.map((v) => v * alpha), x: b.dx, order: b.r.order })), gamma);
        alpha = newton1(usable.map((r) => ({ s: stepX(r).map((d) => d * gamma), x: r.horses.map((h) => h[f] / 10), order: r.order })), alpha);
      }
      if (!(alpha > 0.01) || !Number.isFinite(gamma)) break;
      // 組ごとの強さ(ほかの組は今の値のまま1つずつ。2回りで落ち着く)
      const b = Object.fromEntries(TRANSFER_GROUPS.map((k) => [k, (stat[k].d ?? 0) * gamma]));
      const raw = {};
      for (let it = 0; it < 2; it++) {
        for (const k of TRANSFER_GROUPS) {
          const n = stat[k].n;
          if (n < MIN_GROUP) continue;
          const mle = newton1([...seenRaces.get(k)].map((r) => ({
            s: r.horses.map((h) => (h[f] / 10) * alpha + (h.prev && `${r.target}|${h.prev}` !== k ? b[`${r.target}|${h.prev}`] ?? 0 : 0)),
            x: r.horses.map((h) => (h.prev && `${r.target}|${h.prev}` === k ? 1 : 0)), order: r.order,
          })), b[k], 0.5);
          raw[k] = mle;
          b[k] = (mle * n + (stat[k].d ?? 0) * gamma * SHRINK) / (n + SHRINK);
        }
      }
      done[kind] = { alpha, gamma, b, raw };
    }
  }
  if (done.axis && done.partner) {
    out.ok = true;
    for (const kind of ["axis", "partner"]) {
      const { alpha, gamma, b, raw } = done[kind];
      const pt = (v) => (v / alpha) * 10; // 指数は 10 で割って学んだ
      out.per_step[kind] = r1(pt(gamma));
      for (const k of TRANSFER_GROUPS) {
        const g = out.groups[k];
        g[`raw_${kind}`] = r1(pt(raw[k] ?? b[k]));
        const v = r1(clamp(pt(b[k]), 0, AUTO_MAX));
        const p = prevAuto?.v === TRANSFER_VERSION && prevAuto.ok ? prevAuto.groups?.[k]?.[kind] : null;
        g[kind] = Number.isFinite(p) && Math.abs(v - p) < STICKY ? p : v;
      }
    }
    // 見込み = 加点なしの指数(軸指数)だけでの3着内率
    for (const r of withPrev) {
      const p = top3Probs(r.horses.map((h) => (h.ax / 10) * done.axis.alpha));
      r.horses.forEach((h, i) => { const st = h.prev ? stat[`${r.target}|${h.prev}`] : null; if (st) st.exp += p[i]; });
    }
  }
  for (const k of TRANSFER_GROUPS) {
    const st = stat[k];
    out.groups[k].act = st.n ? Math.round((st.act / st.n) * 1000) / 1000 : null;
    out.groups[k].exp = st.n && out.ok ? Math.round((st.exp / st.n) * 1000) / 1000 : null;
  }
  return out;
}

// 夜間の計算から送られた値の検証(形が違えば null)
export function cleanTransfer(src) {
  const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
  if (!isObj(src) || src.v !== TRANSFER_VERSION || !isObj(src.groups)) return null;
  const num = (v) => (Number.isFinite(v) ? v : null);
  const groups = {};
  for (const k of TRANSFER_GROUPS) {
    const g = isObj(src.groups[k]) ? src.groups[k] : {};
    const pt = (v) => (Number.isFinite(v) && v >= 0 && v <= AUTO_MAX ? v : null);
    groups[k] = { n: Number.isInteger(g.n) && g.n >= 0 ? g.n : 0, d: num(g.d), act: num(g.act), exp: num(g.exp), raw_axis: num(g.raw_axis), raw_partner: num(g.raw_partner), axis: pt(g.axis), partner: pt(g.partner) };
  }
  return {
    v: src.v, ok: src.ok === true, from: String(src.from || "").slice(0, 10), to: String(src.to || "").slice(0, 10), races: Number(src.races) || 0, horses: Number(src.horses) || 0,
    per_step: { axis: num(src.per_step?.axis), partner: num(src.per_step?.partner) }, groups,
  };
}

// 手動の設定の検証。→ { manual: { rate, points } } | { error }
export function normalizeTransferManual(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "前走中央の加点の形が不正です" };
  const rate = input.rate === "" || input.rate == null ? 1 : Number(input.rate);
  if (!Number.isFinite(rate) || rate < 0 || rate > RATE_MAX) return { error: `倍率は0〜${RATE_MAX}の数で入れてください` };
  const points = {};
  if (input.points != null && (typeof input.points !== "object" || Array.isArray(input.points))) return { error: "組ごとの点の形が不正です" };
  for (const [k, v] of Object.entries(input.points || {})) {
    if (!TRANSFER_GROUPS.includes(k)) return { error: `組「${k}」はありません` };
    if (v === "" || v == null) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > MANUAL_MAX) return { error: `組ごとの点は0〜${MANUAL_MAX}の数で入れてください` };
    points[k] = r1(n);
  }
  return { manual: { rate: Math.round(rate * 100) / 100, points } };
}

// ---- 読み書き(app_settings 各1行) ----
export async function loadTransfer(db, { fresh = false } = {}) {
  const read = async () => { const v = await readSetting(db, TRANSFER_KEY); return v?.v === TRANSFER_VERSION && v.groups ? v : null; };
  return fresh ? read() : memoized(TRANSFER_KEY, read);
}
export async function loadTransferManual(db, { fresh = false } = {}) {
  const read = async () => { const v = await readSetting(db, TRANSFER_MANUAL_KEY); return v && typeof v === "object" ? { rate: Number.isFinite(v.rate) ? v.rate : 1, points: v.points || {} } : { rate: 1, points: {} }; };
  return fresh ? read() : memoized(TRANSFER_MANUAL_KEY, read);
}
export async function saveTransfer(db, auto) {
  const saved = await saveComputedSetting(db, TRANSFER_KEY, auto);
  invalidateMemo(TRANSFER_KEY);
  return saved;
}
export async function saveTransferManual(db, manual) {
  await writeSetting(db, TRANSFER_MANUAL_KEY, manual);
  invalidateMemo(TRANSFER_MANUAL_KEY);
}
