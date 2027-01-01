import { readJsonBody, jsonError } from "../_shared.js";
import { saveRaceConfidence, RACE_CONFIDENCE_VERSION } from "../_lib/race-confidence.js";
import { savePopularityModel, POPULARITY_VERSION, savePopularityReview, POPULARITY_REVIEW_VERSION } from "../_lib/popularity.js";
import { saveBetAdviceTable } from "../_lib/bet-advice-table.js";
import { BET_ADVICE_VERSION } from "../../../public/bet-advice.js";
import { savePickStats, PICK_STATS_COURSE_TYPES, PICK_STATS_SOURCES, PICK_STATS_VERSION, PICK_CELL_LEN, PICK_COMBO_CELL_LEN } from "../_lib/pick-stats.js";

// 夜間の計算(scripts/pace-nightly.mjs の 2a)が Node で数えた、推奨馬の印ごとの単勝・複勝の的中と払戻を保存する(2026-11-10)。
// POST /api/cron/pick-stats(ヘッダー X-Cron-Secret: 秘密情報 PACE_CRON_SECRET。認証は functions/_middleware.js。管理者用アプリだけ)
//   { marker: 結果の最大 id, stats: { v: 2, races, recorded, cells: { "年|競馬場|芝ダ|r or c": [数21個] },
//     combo_cells: { 同じキー: [数16個] }(2026-12-01〜。印の組み合わせ〈馬連・ワイド・3連複・3連単マルチ〉) },
//     confidence: 自信度の式(2026-12-01〜。_lib/race-confidence.js の buildRaceConfidence。省略可。app_settings の別の1行 race_confidence へ),
//     popularity: 予想人気の式(2026-12-07〜。_lib/popularity.js の buildPopularityModel。省略可。app_settings の別の1行 popularity_model へ),
//     popularity_review: 予想人気の検証(2026-12-07〜。analyzePopularity。省略可。app_settings の別の1行 popularity_review へ。約50KB),
//     bet_advice: おすすめの買い目の表(2026-12-23〜。public/bet-advice.js の buildAdviceTable。省略可。app_settings の別の1行 bet_advice へ。数KB) } → { ok, computed_at }
// 仕様は docs/design/data-search.md「推奨馬比較タブ」。_lib/pick-stats.js 参照。
// D1: 書き込みは app_settings の1行。読み取りは無し(1晩1回)
const MAX_BYTES = 1_500_000; // D1 の1行の上限(200万バイト)より小さく

export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const s = data?.stats;
  if (!s || s.v !== PICK_STATS_VERSION || !s.cells || typeof s.cells !== "object" || Array.isArray(s.cells)) return jsonError("stats の形が不正です", 400);
  const cells = {};
  for (const [k, c] of Object.entries(s.cells)) {
    const [year, track, ct, src] = String(k).split("|");
    if (!/^\d{4}$/.test(year || "") || !track || !PICK_STATS_COURSE_TYPES.includes(ct) || !PICK_STATS_SOURCES.includes(src)) return jsonError(`組が不正です: ${k}`, 400);
    if (!Array.isArray(c) || c.length !== PICK_CELL_LEN || !c.every((v) => Number.isFinite(v) && v >= 0)) return jsonError(`数が不正です: ${k}`, 400);
    cells[k] = c;
  }
  const comboCells = {};
  if (s.combo_cells != null) {
    if (typeof s.combo_cells !== "object" || Array.isArray(s.combo_cells)) return jsonError("combo_cells の形が不正です", 400);
    for (const [k, c] of Object.entries(s.combo_cells)) {
      if (!cells[k]) return jsonError(`組が不正です: ${k}`, 400);
      if (!Array.isArray(c) || c.length !== PICK_COMBO_CELL_LEN || !c.every((v) => Number.isFinite(v) && v >= 0)) return jsonError(`数が不正です: ${k}`, 400);
      comboCells[k] = c;
    }
  }
  const stats = { v: PICK_STATS_VERSION, races: Number(s.races) || 0, recorded: Number(s.recorded) || 0, cells, combo_cells: comboCells };
  if (JSON.stringify(stats).length > MAX_BYTES) return jsonError("stats が大きすぎます", 400);
  // 自信度の式(省略可)。形だけ確かめる(数は夜間の計算が作る。1行数KB)
  const conf = data.confidence;
  if (conf != null) {
    const okW = Array.isArray(conf.w) && conf.w.every(Number.isFinite);
    const okG = conf.groups && typeof conf.groups === "object" && Object.values(conf.groups).every((g) => g && Number.isFinite(g.lo) && Number.isFinite(g.hi) && g.rates && typeof g.rates === "object");
    if (conf.v !== RACE_CONFIDENCE_VERSION || !okW || !okG || JSON.stringify(conf).length > 20000) return jsonError("confidence の形が不正です", 400);
  }
  // 予想人気の式(省略可)。形だけ確かめる(版2〈2026-12-07〉は調教師・父の平均 enc を含み1行十数KB。上限 200KB)
  const pop = data.popularity;
  const isMap = (o) => o && typeof o === "object" && !Array.isArray(o);
  if (pop != null) {
    const okW = Array.isArray(pop.w) && pop.w.length > 0 && pop.w.every(Number.isFinite);
    const okOdds = isMap(pop.odds) && Object.values(pop.odds).every((v) => Number.isFinite(v) && v > 0);
    const okOb = pop.ob == null || (isMap(pop.ob) && Object.values(pop.ob).every((v) => Number.isFinite(v) && v > 0));
    const okEnc = pop.enc == null || (isMap(pop.enc) && ["tr", "sr"].every((k) => pop.enc[k] == null || (isMap(pop.enc[k]) && Object.values(pop.enc[k]).every(Number.isFinite))));
    // fin: 仮想着順の式と勝ちタイム・着差の物差し(2026-12-07。省略可。buildFinishModel)。上限は fin を含めて 400KB
    const fin = pop.fin;
    const okFin = fin == null || (Array.isArray(fin.w) && fin.w.length > 0 && fin.w.every(Number.isFinite)
      && isMap(fin.base) && Object.values(fin.base).every((v) => Array.isArray(v) && Number.isFinite(v[0]))
      && isMap(fin.cls) && Object.values(fin.cls).every(Number.isFinite) && isMap(fin.gap) && Object.values(fin.gap).every(Number.isFinite)
      && ["ta", "gb", "gc"].every((k) => fin[k] == null || Number.isFinite(fin[k]))
      && (fin.gm == null || (isMap(fin.gm) && Object.values(fin.gm).every((v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)))));
    // rt: 重賞の Rt の補正(2026-12-24。省略可)。{ w: [3つの数] | null, races, min }
    const rt = pop.rt;
    const okRt = rt == null || (isMap(rt) && (rt.w == null || (Array.isArray(rt.w) && rt.w.length === 3 && rt.w.every(Number.isFinite))) && Number.isFinite(Number(rt.races)));
    if (pop.v !== POPULARITY_VERSION || !okW || !okOdds || !okOb || !okEnc || !okFin || !okRt || JSON.stringify(pop).length > 400000) return jsonError("popularity の形が不正です", 400);
  }
  // 予想人気の検証(省略可)。形と大きさだけ確かめる
  const review = data.popularity_review;
  if (review != null && (review.v !== POPULARITY_REVIEW_VERSION || !Array.isArray(review.groups) || !Array.isArray(review.misses) || JSON.stringify(review).length > 500000)) {
    return jsonError("popularity_review の形が不正です", 400);
  }
  // おすすめの買い目の表(省略可)。形と大きさだけ確かめる
  const advice = data.bet_advice;
  if (advice != null && (advice.v !== BET_ADVICE_VERSION || !isMap(advice.jra) || !isMap(advice.nar) || JSON.stringify(advice).length > 50000)) {
    return jsonError("bet_advice の形が不正です", 400);
  }
  // push: 中央の「推」の式(2027-01-01。_lib/push-pick.js の buildPushModel。省略可)
  const push = advice?.push;
  if (push != null && (!Array.isArray(push.w) || !push.w.length || !push.w.every(Number.isFinite) || !isMap(push.check))) return jsonError("bet_advice.push の形が不正です", 400);
  try {
    const saved = await savePickStats(context.env.DB, { marker: data.marker ?? null, stats });
    if (conf != null) await saveRaceConfidence(context.env.DB, { v: conf.v, w: conf.w, groups: conf.groups });
    if (pop != null) await savePopularityModel(context.env.DB, { v: pop.v, w: pop.w, odds: pop.odds, ob: pop.ob || null, enc: pop.enc || null, races: Number(pop.races) || 0, fin: pop.fin ? { w: pop.fin.w, base: pop.fin.base, cls: pop.fin.cls, gap: pop.fin.gap, ta: pop.fin.ta ?? null, gb: pop.fin.gb ?? null, gc: pop.fin.gc ?? null, gm: pop.fin.gm ?? null, races: Number(pop.fin.races) || 0 } : null,
      rt: pop.rt ? { w: Array.isArray(pop.rt.w) ? pop.rt.w : null, races: Number(pop.rt.races) || 0, min: Number(pop.rt.min) || 0 } : null });
    if (review != null) await savePopularityReview(context.env.DB, review);
    if (advice != null) await saveBetAdviceTable(context.env.DB, { v: advice.v, races: Number(advice.races) || 0, jra: advice.jra, nar: advice.nar,
      graded: isMap(advice.graded) ? advice.graded : null, graded_races: Number(advice.graded_races) || 0, // graded: 中央の重賞だけの表(2026-12-25)
      push: push ? { w: push.w, races: Number(push.races) || 0, check: push.check } : null,
      check: isMap(advice.check) ? advice.check : null }); // check: 選び方の確かめ(2026-12-29。前半で選び後半で買ったときの今までと新しい選び方の回収率・的中率)
    return Response.json({ ok: true, ...saved, confidence: conf != null, popularity: pop != null, popularity_review: review != null, bet_advice: advice != null });
  } catch (e) {
    console.error("pick stats save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
