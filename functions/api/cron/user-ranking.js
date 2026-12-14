import { readJsonBody, jsonError } from "../_shared.js";
import { saveUserRanking } from "../_lib/user-ranking.js";

// 夜間の計算(scripts/pace-nightly.mjs)が Node で数えた、集計画面「ランキング」タブの的中率・回収率の順位を保存する(2026-12-12)。
// POST /api/cron/user-ranking(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { ranking: { year, month, min_races, periods: { all|year|month: [{ name, races, hits, hit_rate, rate, bt?: { 券種: { share, races, hits, hit_rate, rate } } }] },
//                popular?: { all|year|month: { jockey_amount|jockey_races|horse_amount|horse_races: [{ name, amount, races }] } } } } → { ok, computed_at }
// D1: 書き込みは app_settings の1行。読み取りは無し
const MAX_ROWS = 2000;
const num = (v) => (v === null || Number.isFinite(v));
// 馬券別(2026-12-12): 券種のキーは英小文字(tan〜sanrentan)か「不明」。1人あたり最大12券種
function cleanBt(bt) {
  if (bt == null) return {};
  if (typeof bt !== "object" || Array.isArray(bt)) return null;
  const entries = Object.entries(bt);
  if (entries.length > 12) return null;
  const out = {};
  for (const [k, x] of entries) {
    if (!/^([a-z_]{1,20}|不明)$/.test(k) || !x || !Number.isFinite(x.share) || !Number.isFinite(x.races) || !Number.isFinite(x.hits) || !num(x.hit_rate) || !num(x.rate)) return null;
    out[k] = { share: x.share, races: x.races, hits: x.hits, hit_rate: x.hit_rate, rate: x.rate };
  }
  return out;
}

// 騎手・馬(2026-12-14): popular[期間] の4つの表。各最大10件 { name, amount, races }
const POPULAR_LISTS = ["jockey_amount", "jockey_races", "horse_amount", "horse_races"];
function cleanPopular(p) {
  if (p == null) return null;
  const out = {};
  for (const period of ["all", "year", "month"]) {
    const src = p?.[period];
    if (!src || typeof src !== "object") return undefined;
    const o = {};
    for (const k of POPULAR_LISTS) {
      const l = src[k];
      if (!Array.isArray(l) || l.length > 10) return undefined;
      if (!l.every((x) => x && typeof x.name === "string" && x.name.length <= 100 && Number.isFinite(x.amount) && Number.isFinite(x.races))) return undefined;
      o[k] = l.map((x) => ({ name: x.name, amount: x.amount, races: x.races }));
    }
    out[period] = o;
  }
  return out;
}

export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const src = data?.ranking;
  const okRow = (r) => r && typeof r.name === "string" && r.name.length <= 100 && Number.isFinite(r.races) && Number.isFinite(r.hits)
    && Number.isFinite(r.hit_rate) && (r.rate === null || Number.isFinite(r.rate)) && cleanBt(r.bt) !== null;
  const periods = {};
  for (const p of ["all", "year", "month"]) {
    const l = src?.periods?.[p];
    if (!Array.isArray(l) || l.length > MAX_ROWS || !l.every(okRow)) return jsonError(`ranking.periods.${p} の形が不正です`, 400);
    periods[p] = l.map((r) => ({ name: r.name, races: r.races, hits: r.hits, hit_rate: r.hit_rate, rate: r.rate, bt: cleanBt(r.bt) }));
  }
  const popular = cleanPopular(src?.popular);
  if (popular === undefined) return jsonError("ranking.popular の形が不正です", 400);
  if (!/^\d{4}$/.test(String(src.year)) || !/^\d{4}-\d{2}$/.test(String(src.month))) return jsonError("ranking.year / month の形が不正です", 400);
  try {
    return Response.json({ ok: true, ...(await saveUserRanking(context.env.DB, { year: src.year, month: src.month, min_races: Number(src.min_races) || 0, periods, ...(popular ? { popular } : {}) })) });
  } catch (e) {
    console.error("user ranking save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
