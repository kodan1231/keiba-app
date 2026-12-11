import { requireAdmin, recomputeTicketPayoutsForRaces, jsonError } from "../../_shared.js";
import { loadDataAudit, saveDataAuditPart } from "../../_lib/data-audit.js";

// 管理者向け: データ点検の「払戻が未確定の購入」を直す(2026-12-12。docs/design/data-audit.md)。
// POST /api/admin/data-audit/recompute → 夜間の点検が控えたレース(最大500件)の購入の払戻を計算し直す(購入の処理と同じ
// recomputeTicketPayoutsForRaces)。終わったら点検の購入の部分を空にする(次の晩に数え直す)。
// D1: 点検の1行 + 対象のレースを90件ずつ(主キー)+ 再計算(そのレースの購入を読んで書く)
export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const db = context.env.DB;
  const audit = await loadDataAudit(db);
  const ids = (audit?.tickets?.race_ids || []).filter(Number.isInteger);
  if (!ids.length) return Response.json({ ok: true, races: 0 });
  const updates = [];
  // IN に渡す id は最大500件(点検の上限)なので90件ずつに分ける(100バインド上限)
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT id, entries, finish_order, payouts FROM races WHERE id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all();
    for (const r of results || []) {
      if (!(r.finish_order || r.payouts)) continue;
      try {
        updates.push({ raceId: r.id, finishOrder: r.finish_order ? JSON.parse(r.finish_order) : null, payoutsObj: r.payouts ? JSON.parse(r.payouts) : null, entries: r.entries ? JSON.parse(r.entries) : [] });
      } catch { /* 壊れた JSON のレースは飛ばす */ }
    }
  }
  try {
    if (updates.length) await recomputeTicketPayoutsForRaces(db, updates);
    await saveDataAuditPart(db, "tickets", { counts: {}, lists: {}, race_ids: [] });
    return Response.json({ ok: true, races: updates.length });
  } catch (e) {
    console.error("data audit recompute failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
