import { requireAdmin } from "../../_shared.js";
import { loadDataAudit, AUDIT_CHECKS } from "../../_lib/data-audit.js";

// 管理者向け: データ点検(2026-12-12。docs/design/data-audit.md)。夜間の計算が保存した1行を返すだけ。
// GET /api/admin/data-audit → { checks: AUDIT_CHECKS, audit: { races: {counts, lists, computed_at}, tickets: {...} } | null }
// D1: 主キーで1行(約30KB)。管理画面の「取り込み」タブを開いたときだけ
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  return Response.json({ checks: AUDIT_CHECKS, audit: await loadDataAudit(context.env.DB) });
}
