import { readJsonBody, jsonError } from "../_shared.js";
import { backfillPastRaceSignals, BACKFILL_SIGNALS_MAX } from "../_lib/race-signals.js";

// 過去のレースの目印(2026-12-22〜「硬」「荒」。以前は自信度「高」「低」)をまとめて書く(2026-12-01)。夜間の計算(scripts/pace-nightly.mjs)を
// backfill_signals=true で手動実行したときだけ呼ばれる。docs/design/screens.md「レース一覧の目印(自信度)」。
// POST /api/cron/race-signals(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { items: [[レースID, "硬"|"荒"], ...](最大450件) } → { ok, written }
// D1: 読み取りは races を主キーで最大450行、書き込みは最大450行(+索引)
export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const items = data?.items;
  if (!Array.isArray(items) || items.length > BACKFILL_SIGNALS_MAX) return jsonError(`items は最大${BACKFILL_SIGNALS_MAX}件の配列です`, 400);
  try {
    const { written } = await backfillPastRaceSignals(context.env.DB, items);
    return Response.json({ ok: true, written });
  } catch (e) {
    console.error("race signals backfill failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
