import { readJsonBody, jsonError } from "../_shared.js";
import { cleanTransfer, saveTransfer } from "../_lib/jra-transfer.js";

// 夜間の計算(scripts/pace-nightly.mjs の 2a)が出した「前走が中央の馬の加点」を保存する(2026-12-30。_lib/jra-transfer.js)。
// POST /api/cron/jra-transfer(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ){ transfer } → { ok, computed_at }
// D1: 書き込みは app_settings の1行(約8KB。組は60で固定)。読み取りは無し
export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const transfer = cleanTransfer(data?.transfer);
  if (!transfer) return jsonError("transfer の形が不正です", 400);
  try {
    return Response.json({ ok: true, ...(await saveTransfer(context.env.DB, transfer)) });
  } catch (e) {
    console.error("jra transfer save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
