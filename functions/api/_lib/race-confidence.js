// レースの自信度「高」「低」(2026-12-01。ユーザー要望・仕様確認済み)。仕様は docs/design/screens.md「レース一覧の目印(自信度)」。
// ◎(総合推奨馬の印)が複勝圏(3着内)に入る見込みを、過去のレースから作った式(ロジスティック回帰)で出し、
// 中央・地方それぞれで直近1年のレースの上位20%を「高」、下位20%を「低」、残りを無印にする。
// 式に使うもの: 合計1位−2位の差・2位−3位の差(どちらも log(1+差))・頭数・地方・合計1位の点数・芝。
// 夜間の計算(scripts/pace-nightly.mjs の 2a。推奨馬比較と同じ採点のついで)が式と境目・組ごとの実際の的中率を作り、
// POST /api/cron/pick-stats で app_settings の1行(key = race_confidence)に保存する。目印の計算(_lib/race-signals.js)がそれを読む。
// 手元の写し(2026-11-30)で、2025年までで作った式を2026年に当てると、◎の複勝率は 中央 低 35.5%/高 63.1%(平均 51.1%)、
// 地方 低 46.7%/高 68.0%(平均 58.0%)。式の出す%は実際より低めに出たため、画面には式の値ではなく「同じ組の実際の的中率」を出す。
import { memoized } from "./memo-cache.js";

export const RACE_CONFIDENCE_KEY = "race_confidence";
export const RACE_CONFIDENCE_VERSION = 1;
export const CONFIDENCE_SHARE = 0.2; // 上位・下位それぞれの割合
const RECENT_DAYS = 365; // 境目と組ごとの的中率を見る期間(最新のレースの日から)
const MIN_RECENT = 500; // 直近の件数がこれ未満なら全期間で見る
const GROUPS = ["jra", "nar"];

// 式の入力。t1〜t3 = 合計(軸指数+相手指数)の1〜3位、field = 頭数、local = 地方、turf = 芝
export function confidenceFeatures({ t1, t2, t3, field, local, turf }) {
  const g12 = Math.max(0, t1 - t2), g23 = Math.max(0, t2 - t3);
  return [1, Math.log1p(Math.min(g12, 30)), Math.log1p(Math.min(g23, 30)), Number(field) || 0, local ? 1 : 0, Math.min(Math.max(t1, 80), 120) / 10, turf ? 1 : 0];
}

// 軸指数・相手指数の付いた出走馬([{ horse_number, axis, partner }])→ 合計の1〜3位 [t1, t2, t3]。3頭未満なら null。
// 並びは pickRecommended の byTotal と同じ(合計 → 軸指数 → 馬番)。目印の計算と夜間の計算で共用
export function confidenceTotals(horses) {
  if (!horses || horses.length < 3) return null;
  const total = (x) => x.axis + x.partner;
  const num = (h) => (h.horse_number == null ? 999 : Number(h.horse_number));
  const sorted = [...horses].sort((a, b) => total(b) - total(a) || b.axis - a.axis || num(a) - num(b));
  return sorted.slice(0, 3).map(total);
}

const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const dot = (w, x) => x.reduce((s, v, i) => s + v * (w[i] || 0), 0);

// ロジスティック回帰(ニュートン法。わずかな正則化で解が発散しないようにする)
function fitLogistic(X, y, iterations = 25, ridge = 1e-3) {
  const k = X[0].length;
  let w = new Array(k).fill(0);
  for (let it = 0; it < iterations; it++) {
    const g = new Array(k).fill(0);
    const H = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => (a === b ? ridge : 0)));
    for (let i = 0; i < X.length; i++) {
      const x = X[i];
      const p = sigmoid(dot(w, x));
      const e = y[i] - p, v = p * (1 - p);
      for (let a = 0; a < k; a++) {
        g[a] += e * x[a];
        for (let b = 0; b < k; b++) H[a][b] += v * x[a] * x[b];
      }
    }
    for (let a = 0; a < k; a++) g[a] -= ridge * w[a];
    // H d = g(ガウスの消去法)
    const A = H.map((row, i) => [...row, g[i]]);
    for (let c = 0; c < k; c++) {
      let p = c;
      for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      if (Math.abs(A[c][c]) < 1e-12) continue;
      for (let r = 0; r < k; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j];
      }
    }
    const step = A.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[k] / row[i]));
    w = w.map((v, i) => v + step[i]);
    if (step.every((s) => Math.abs(s) < 1e-7)) break;
  }
  return w;
}

function quantile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))];
}

// rows: [{ date: "YYYY-MM-DD", t1, t2, t3, field, local, turf, fuku: 0|1 }](夜間の計算で採点した全レース)
// → 保存する形 { v, w, groups: { jra|nar: { lo, hi, from, n, rates: { 高|低|"": { n, hit } } } } }。作れなければ null
export function buildRaceConfidence(rows) {
  const usable = (rows || []).filter((r) => r && r.field >= 5 && Number.isFinite(r.t1) && Number.isFinite(r.t2) && Number.isFinite(r.t3));
  if (usable.length < 1000) return null;
  const w = fitLogistic(usable.map(confidenceFeatures), usable.map((r) => (r.fuku ? 1 : 0)));
  if (!w.every(Number.isFinite)) return null;
  const latest = usable.reduce((m, r) => (r.date > m ? r.date : m), "");
  const fromDate = new Date(Date.parse(`${latest}T00:00:00Z`) - RECENT_DAYS * 86400000).toISOString().slice(0, 10);
  const groups = {};
  for (const g of GROUPS) {
    const all = usable.filter((r) => (g === "nar") === !!r.local);
    if (!all.length) continue;
    const recent = all.filter((r) => r.date >= fromDate);
    const base = recent.length >= MIN_RECENT ? recent : all;
    const scored = base.map((r) => ({ p: sigmoid(dot(w, confidenceFeatures(r))), fuku: r.fuku ? 1 : 0 }));
    const ps = scored.map((s) => s.p).sort((a, b) => a - b);
    const lo = quantile(ps, CONFIDENCE_SHARE), hi = quantile(ps, 1 - CONFIDENCE_SHARE);
    const rates = { 高: { n: 0, hit: 0 }, 低: { n: 0, hit: 0 }, "": { n: 0, hit: 0 } };
    for (const s of scored) {
      const level = levelOfProbability(s.p, lo, hi);
      rates[level].n++;
      rates[level].hit += s.fuku;
    }
    groups[g] = { lo, hi, from: base === recent ? fromDate : null, n: base.length, rates };
  }
  return { v: RACE_CONFIDENCE_VERSION, w, groups };
}

function levelOfProbability(p, lo, hi) {
  if (p >= hi) return "高";
  if (p <= lo) return "低";
  return "";
}

// model: buildRaceConfidence の戻り値(保存した形)。→ { level: "高"|"低"|"", rate: 同じ組の実際の◎複勝率(0〜1)|null, n } | null(式が無い)
export function raceConfidenceOf(model, input) {
  if (!model || model.v !== RACE_CONFIDENCE_VERSION || !Array.isArray(model.w)) return null;
  const g = model.groups?.[input.local ? "nar" : "jra"];
  if (!g || g.lo == null || g.hi == null) return null;
  const p = sigmoid(dot(model.w, confidenceFeatures(input)));
  const level = levelOfProbability(p, g.lo, g.hi);
  const r = g.rates?.[level];
  return { level, rate: r && r.n ? r.hit / r.n : null, n: r?.n || 0 };
}

export async function saveRaceConfidence(db, model) {
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(RACE_CONFIDENCE_KEY, JSON.stringify({ computed_at: now, ...model }), now).run();
  return { computed_at: now };
}

// 読み取り(主キーで1行。同じ実行環境で2分使い回す)。無ければ null
export async function loadRaceConfidence(db) {
  return memoized(RACE_CONFIDENCE_KEY, async () => {
    const row = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(RACE_CONFIDENCE_KEY).first();
    if (!row) return null;
    try { return JSON.parse(row.value); } catch { return null; }
  });
}
