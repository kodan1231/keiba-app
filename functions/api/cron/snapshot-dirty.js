import { readJsonBody, jsonError } from "../_shared.js";

// 夜間の計算の races・race_results の写し(scripts/lib/d1-snapshot.mjs)の「前回から変わったレース」の控え(2026-12-21。docs/design/ops.md「夜間の計算の写し」)。
// 夜間の計算の D1 のトークンは読み取り専用なので、控え(cache_dirty の tbl='nightly_snapshot'。トリガー trg_nsnap_*)の印の付け替えをここで行う。
// POST /api/cron/snapshot-dirty(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { release: 前の写しの token | null, claim: 今回の token }
//   → 1. claimed = release の行を消す(前の写しに入れたレース。その後に変わったものはトリガーが claimed を 0 に戻しているので消えない)
//     2. 残りの行に claimed = claim を付ける 3. その race_id を返す → { ok, ready, race_ids }
//   マイグレーション(@STEP: nightly_snapshot_dirty)の前は { ok, ready: false, race_ids: [] }(夜間の計算は全件を読み、写しを保存しない)
// D1: schema_migrations を主キーで1行 + 控えの行の数(ふだん数百。書き込みは消す行+付け替える行)
const TBL = "nightly_snapshot";

export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const claim = Number(data?.claim);
  const release = data?.release == null ? null : Number(data.release);
  if (!Number.isSafeInteger(claim) || claim <= 0) return jsonError("claim は正の整数です", 400);
  if (release !== null && (!Number.isSafeInteger(release) || release <= 0)) return jsonError("release は正の整数か null です", 400);
  const db = context.env.DB;
  try {
    const ready = await db.prepare("SELECT 1 AS x FROM schema_migrations WHERE name = ?").bind("nightly_snapshot_dirty").first();
    if (!ready) return Response.json({ ok: true, ready: false, race_ids: [] });
    const stmts = [];
    if (release !== null && release !== claim) stmts.push(db.prepare("DELETE FROM cache_dirty WHERE tbl = ? AND claimed = ?").bind(TBL, release));
    stmts.push(db.prepare("UPDATE cache_dirty SET claimed = ? WHERE tbl = ? AND claimed <> ?").bind(claim, TBL, claim));
    stmts.push(db.prepare("SELECT race_id FROM cache_dirty WHERE tbl = ? AND claimed = ?").bind(TBL, claim));
    const res = await db.batch(stmts);
    const rows = res[res.length - 1]?.results || [];
    return Response.json({ ok: true, ready: true, race_ids: rows.map((r) => Number(r.race_id)) });
  } catch (e) {
    return jsonError(String(e?.message || e), 500);
  }
}
