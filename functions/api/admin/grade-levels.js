import { requireAdmin, jsonError, readJsonBody } from "../_shared.js";
import {
  loadNarGrades, normalizeNarManual, normalizeGradeManual, saveNarManual, saveGradeManual, ovsDefaultOf, toCentralScale,
  NAR_GRADES, NAR_GRADE_DEFAULTS, NAR_LEVEL_MIN_N, JRA_LEVEL_GRADES, JRA_LEVEL_DEFAULTS, OVS_LEVEL_GRADES,
} from "../_lib/nar-grades.js";
import { COND_GROUPS, COND_DEFAULTS, COND_MIN_N } from "../_lib/class-levels.js";

// 管理者向け: 重賞の格付け(2026-12-29 ユーザー要望「重賞の格付けも中央、地方、海外でまとめてコントロール」・仕様確認済み「1つの表、中央も直せる」。
// 管理画面「重賞管理」タブ「重賞の格付け」。_lib/nar-grades.js。docs/design/race-class.md「重賞の格付け」)。
// 段は予想人気・仮想着順の式のクラスの段(中央 OP 4〜G1 8 が既定)。
//   GET  → { jra|nar|ovs: { grades, defaults, manual, levels, auto: { 格: { level, n } } }, auto_info: { computed_at, from, to, pairs, beta, v } | null, min_n }
//          defaults は今の中央の段に合わせた既定(地方の既定・海外の既定は中央の段を直すと動く)。auto は夜間・「自動で計算し直す」が推し量った段
//          (2026-12-29〜 中央・地方・海外。版1〈地方だけ〉が残っていれば地方だけ)
//          cond(2026-12-30): 条件戦の格付け(中央の条件戦と地方の A・B・C級の対照表。_lib/class-levels.js){ groups, defaults, manual, levels, auto, min_n }
//   POST { cond?: { "S:C1": 段 | "" }, jra?: { 格: 段 | "" }, nar?: {…}, ovs?: {…} } → GET と同じ形。送った系統だけ置き換える
// D1: GET は app_settings 4行(主キー)。POST は1〜2行を書く(管理者の操作のときだけ)
function payloadOf(g) {
  const a = g.auto || null;
  const v2 = a?.v === 2;
  return {
    jra: { grades: JRA_LEVEL_GRADES, defaults: { ...JRA_LEVEL_DEFAULTS }, manual: g.gm?.jra || {}, levels: g.jra, auto: v2 ? a.jra : {} },
    nar: {
      grades: NAR_GRADES, manual: g.manual || {}, levels: g.levels, auto: (v2 ? a.nar : a?.auto) || {},
      defaults: Object.fromEntries(Object.entries(NAR_GRADE_DEFAULTS).map(([k, v]) => [k, toCentralScale(v, g.jra)])),
    },
    ovs: { grades: OVS_LEVEL_GRADES, defaults: Object.fromEntries(OVS_LEVEL_GRADES.map(([k]) => [k, ovsDefaultOf(k, g.jra)])), manual: g.gm?.ovs || {}, levels: g.ovs, auto: v2 ? a.ovs : {} },
    cond: {
      groups: COND_GROUPS, manual: g.gm?.cond || {}, levels: g.cond, auto: a?.cond?.levels || {}, min_n: COND_MIN_N,
      defaults: Object.fromEntries(Object.entries(COND_DEFAULTS).map(([k, v]) => [k, toCentralScale(v, g.jra)])),
    },
    auto_info: a ? { v: a.v ?? 1, computed_at: a.computed_at || null, from: a.from || "", to: a.to || "", pairs: a.pairs ?? null, beta: a.beta ?? null } : null,
    min_n: NAR_LEVEL_MIN_N,
  };
}

export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  try {
    return Response.json(payloadOf(await loadNarGrades(context.env.DB, { fresh: true })));
  } catch (e) {
    return jsonError(`格付けを読めませんでした: ${e.message}`, 500);
  }
}

export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  let nar = null;
  let gm = null;
  if (data?.nar !== undefined) {
    const v = normalizeNarManual(data.nar);
    if (v.error) return jsonError(`地方: ${v.error}`, 400);
    nar = v.manual;
  }
  if (data?.jra !== undefined || data?.ovs !== undefined || data?.cond !== undefined) {
    const cur = (await loadNarGrades(db, { fresh: true })).gm || {};
    const v = normalizeGradeManual({ jra: data.jra !== undefined ? data.jra : cur.jra, ovs: data.ovs !== undefined ? data.ovs : cur.ovs, cond: data.cond !== undefined ? data.cond : cur.cond || {} });
    if (v.error) return jsonError(v.error, 400);
    gm = v.gm;
  }
  if (!nar && !gm) return jsonError("jra・nar・ovs・cond のどれかを送ってください", 400);
  try {
    if (nar) await saveNarManual(db, nar);
    if (gm) await saveGradeManual(db, gm);
    return Response.json({ ok: true, ...payloadOf(await loadNarGrades(db, { fresh: true })) });
  } catch (e) {
    console.error("grade levels save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
