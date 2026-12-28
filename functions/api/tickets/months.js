import { ticketMonths } from "../_lib/ticket-view-version.js";

// GET /api/tickets/months(2026-12-29): 購入履歴画面・集計画面が月ごとに取るための、月の一覧と月ごとの鍵。
// { months: [{ ym: "2026-12", k: "<鍵>" }, ...] }(新しい月から。日付の無い取込は "none" で最後)。
// 表が無い(マイグレーション前)ときは { months: null } を返し、画面は以前の全件の取得を使う。
// 読むのはその利用者の月の数の行(1年で12行)と data_versions の1行。毎回確かめる(保存させない)
// docs/design/data-model.md「購入履歴の月ごとの取得」・functions/api/_lib/ticket-view-version.js
export async function onRequestGet(context) {
  const res = await ticketMonths(context.env.DB, context.data.userId);
  return Response.json({ months: res ? res.months : null }, { headers: { "Cache-Control": "private, no-store" } });
}
