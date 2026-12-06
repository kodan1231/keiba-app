// 予想人気・予想オッズの目安(2026-12-07 ユーザー要望・仕様確認済み)。仕様は docs/design/screens.md「予想人気・予想オッズ」。
// 過去のレースの「レース前の材料 → 実際の単勝人気の並び」から式を作り、出走馬の人気の順位を予想する。
//   式: 馬ごとの点 s = w・特徴。レースの中で 1番人気・2番人気・3番人気を順に選ぶ確率をソフトマックスで表し(Plackett-Luce)、
//       過去のレースの実際の並びが一番起きやすくなる w をニュートン法で求める。予想人気 = s の大きい順。
//   特徴: 総合推奨馬の8要素の点・軸指数・相手指数・騎手の格と腕・近3走の人気と着順(popularityFeatures)。
//   オッズの目安: 「中央地方×頭数帯×人気」ごとの、過去にその人気で勝った馬の単勝の中央値を、予想人気に当てる
//     (各馬のオッズの記録が無いため。勝ち馬の単勝しか分からない)。
// 手元の試算(2026-12-07。2025年までで作り2026年の7,807レースで測る): 予想1位が実際の1番人気 49.2%(中央 53.3%・地方 46.4%)、
//   予想1位が3番人気以内 84.1%、人気の順位の誤差 平均1.88。勝ち馬のオッズの目安は実際の0.5〜2倍に63%(中央70%・地方59%)。
//   材料を指数だけ・前走の人気だけにすると 1番人気 42%・40% に落ちた。オッズを式の割合から直接出す方法(0.8÷割合)は外れが大きかった。
// 夜間の計算(scripts/pace-nightly.mjs の 2a。推奨馬比較と同じ採点のついで)が式を作り、POST /api/cron/pick-stats で
// app_settings の1行(key = popularity_model)に保存する。予想登録画面の race-factors が読んで当てはめる(主キーで1行。2分使い回し)。
import { memoized } from "./memo-cache.js";
import { FACTOR_KEYS } from "./race-factors.js";

export const POPULARITY_KEY = "popularity_model";
export const POPULARITY_VERSION = 1;
const PL_DEPTH = 3; // 何番人気まで並びを学ぶか(1〜6で試し、ほぼ同じ。3にした)
const PREV_RUNS = 3;
const MIN_RACES = 1000;
const ODDS_MIN_SAMPLES = 5;
const MAX_RANK = 18;

// 近走(そのレースより前の完走・中止。新しい順に3走)→ [[人気, 着順, 頭数], ...](無い値は 0)。
// runs: [{ race_id, race_date, race_number, status, finish_position, win_popularity }]、fieldSizeOf(race_id) → 頭数。
// サーバー(_lib/race-signals.js)と夜間の計算(_lib/pick-stats.js)で共用
export function prevRunsOf(runs, date, fieldSizeOf) {
  return (runs || [])
    .filter((x) => String(x.race_date) < String(date) && (x.status === "finished" || x.status === "stopped"))
    .sort((a, b) => String(b.race_date).localeCompare(String(a.race_date)) || Number(b.race_number) - Number(a.race_number))
    .slice(0, PREV_RUNS)
    .map((x) => [Number(x.win_popularity) || 0, Number(x.finish_position) || 0, Number(fieldSizeOf(Number(x.race_id))) || 0]);
}

// 式の材料(1頭分): { ax, pa, f: 8要素の点(データ無しは null。FACTOR_KEYS の順), jk: [格, 腕] | null, prev: prevRunsOf の戻り値 }
export function popularityInputOf(factors, axis, partner, prev) {
  return {
    ax: Math.round(axis * 10) / 10,
    pa: Math.round(partner * 10) / 10,
    f: FACTOR_KEYS.map((k) => (factors[k] && !factors[k].missing ? factors[k].score : null)),
    jk: Array.isArray(factors.jockey?.parts) && !factors.jockey?.missing ? factors.jockey.parts : null,
    prev: prev || [],
  };
}

const lg = (v) => Math.log(Math.max(1, v));
const z = (v) => (v == null ? 0 : (v - 50) / 10);

// 材料 → 特徴の数の並び(32個)。順番を変えたら POPULARITY_VERSION を上げる
export function popularityFeatures(h) {
  const [p1, p2, p3] = h.prev || [];
  const pv = (x) => (x && x[0] > 0 ? lg(x[0]) : 0);
  const pm = (x) => (x && x[0] > 0 ? 0 : 1);
  const fn = (x) => (x && x[1] > 0 ? lg(x[1]) : 0);
  const f = h.f || [];
  return [
    z(h.ax), z(h.pa),
    ...FACTOR_KEYS.map((_, i) => z(f[i] ?? null)),
    ...FACTOR_KEYS.map((_, i) => (f[i] == null ? 1 : 0)),
    h.jk ? z(h.jk[0]) : 0, h.jk ? z(h.jk[1]) : 0, h.jk ? 0 : 1,
    pv(p1), pm(p1), p1 && p1[0] > 0 && p1[2] > 0 ? p1[0] / p1[2] : 0, fn(p1), p1 && p1[1] > 0 && p1[2] > 0 ? p1[1] / p1[2] : 0,
    pv(p2), pm(p2), fn(p2), pv(p3), pm(p3),
    p1 && p1[0] > 0 && p1[1] > 0 ? lg(p1[0]) - lg(p1[1]) : 0, // 前走で人気より着順が良かった
  ];
}

// Plackett-Luce(上位 PL_DEPTH 頭)の重み。data: [{ X: [特徴の並び...], pop: [人気...] }]
function fitPlackettLuce(data, ridge = 1e-2, iterations = 30) {
  const dim = data[0].X[0].length;
  let w = new Array(dim).fill(0);
  for (let it = 0; it < iterations; it++) {
    const g = new Array(dim).fill(0);
    const H = Array.from({ length: dim }, (_, a) => Array.from({ length: dim }, (_, b) => (a === b ? ridge : 0)));
    for (const { X, pop } of data) {
      const order = pop.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      const s = X.map((x) => x.reduce((t, v, i) => t + v * w[i], 0));
      let rest = order.slice();
      for (let k = 0; k < Math.min(PL_DEPTH, order.length - 1); k++) {
        const m = Math.max(...rest.map((i) => s[i]));
        const e = rest.map((i) => Math.exp(s[i] - m));
        const Z = e.reduce((a, b) => a + b, 0);
        const mu = new Array(dim).fill(0);
        rest.forEach((i, j) => { const q = e[j] / Z; for (let a = 0; a < dim; a++) mu[a] += q * X[i][a]; });
        const c = order[k];
        for (let a = 0; a < dim; a++) g[a] += X[c][a] - mu[a];
        rest.forEach((i, j) => {
          const q = e[j] / Z;
          for (let a = 0; a < dim; a++) {
            const da = X[i][a] - mu[a];
            if (!da) continue;
            for (let b = a; b < dim; b++) H[a][b] += q * da * (X[i][b] - mu[b]);
          }
        });
        rest = rest.filter((i) => i !== c);
      }
    }
    for (let a = 0; a < dim; a++) { g[a] -= ridge * w[a]; for (let b = 0; b < a; b++) H[a][b] = H[b][a]; }
    const A = H.map((row, i) => [...row, g[i]]);
    for (let c = 0; c < dim; c++) {
      let p = c;
      for (let r = c + 1; r < dim; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      if (Math.abs(A[c][c]) < 1e-12) continue;
      for (let r = 0; r < dim; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let j = c; j <= dim; j++) A[r][j] -= f * A[c][j];
      }
    }
    const step = A.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[dim] / row[i]));
    w = w.map((v, i) => v + step[i]);
    if (step.every((s) => Math.abs(s) < 1e-6)) break;
  }
  return w;
}

const fieldBand = (n) => (n <= 8 ? 0 : n <= 12 ? 1 : n <= 15 ? 2 : 3);
const oddsKey = (local, n, rank) => `${local ? 1 : 0}|${fieldBand(n)}|${Math.min(rank, MAX_RANK)}`;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

// races: [{ local, n: 頭数, tan: 勝ち馬の単勝の払戻(100円あたり。無ければ 0), horses: [{ input: popularityInputOf の戻り値, pop: 実際の人気, fin: 着順 }] }]
// (全頭の人気があるレースだけ渡す)→ 保存する形 { v, w, odds: { "地方|頭数帯|人気": 単勝の中央値 }, races } | null
export function buildPopularityModel(races) {
  const usable = (races || []).filter((r) => r && r.horses?.length >= 5 && r.horses.every((h) => h.pop > 0));
  if (usable.length < MIN_RACES) return null;
  const w = fitPlackettLuce(usable.map((r) => ({ X: r.horses.map((h) => popularityFeatures(h.input)), pop: r.horses.map((h) => h.pop) })));
  if (!w.every(Number.isFinite)) return null;
  const samples = new Map();
  for (const r of usable) {
    const winner = r.horses.find((h) => h.fin === 1);
    if (!winner || !(r.tan > 0)) continue;
    const k = oddsKey(r.local, r.n, winner.pop);
    if (!samples.has(k)) samples.set(k, []);
    samples.get(k).push(r.tan / 100);
  }
  const odds = {};
  for (const [k, v] of samples) if (v.length >= ODDS_MIN_SAMPLES) odds[k] = Math.round(median(v) * 10) / 10;
  return { v: POPULARITY_VERSION, w: w.map((x) => Math.round(x * 1e6) / 1e6), odds, races: usable.length };
}

// 予想人気の順位のオッズの目安。表に無い人気は、表にある一つ上の人気から1つ下がるごとに15%ずつ上げる
function oddsOf(model, local, n, rank) {
  for (let r = rank; r >= 1; r--) {
    const v = model.odds?.[oddsKey(local, n, r)];
    if (v) return Math.round(v * (1 + 0.15 * (rank - r)) * 10) / 10;
  }
  return null;
}

// inputs: 出走馬の popularityInputOf の戻り値(並びは出走馬の順)→ [{ rank: 予想人気, odds: オッズの目安 | null }](同じ並び)。
// 式が無い・古い・頭数が足りなければ null
export function predictPopularity(model, inputs, { local = false } = {}) {
  if (!model || model.v !== POPULARITY_VERSION || !Array.isArray(model.w) || !inputs || inputs.length < 2) return null;
  const s = inputs.map((h) => popularityFeatures(h).reduce((t, v, i) => t + v * (model.w[i] || 0), 0));
  const order = s.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => x[1]);
  const out = new Array(inputs.length);
  order.forEach((i, k) => { out[i] = { rank: k + 1, odds: oddsOf(model, local, inputs.length, k + 1) }; });
  return out;
}

export async function savePopularityModel(db, model) {
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(POPULARITY_KEY, JSON.stringify({ computed_at: now, ...model }), now).run();
  return { computed_at: now };
}

// 読み取り(主キーで1行。同じ実行環境で2分使い回す)。無ければ null
export async function loadPopularityModel(db) {
  return memoized(POPULARITY_KEY, async () => {
    const row = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(POPULARITY_KEY).first();
    if (!row) return null;
    try { return JSON.parse(row.value); } catch { return null; }
  });
}
