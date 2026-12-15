import { requireAdmin, jsonError, gradedRaceOf, loadGradedRaceMapCached } from "../../_shared.js";

// 管理者向け: レース名が重賞一覧(graded_races)のどの重賞に当たるか(2026-12-15。レース管理画面の出走馬表の「格」の自動選択・警告用。
// docs/design/entries-import.md「レースの格」)。判定は重賞の判定と同じ gradedRaceOf(冠付きのレース名・開催日での付け替えも解決)。
//   GET ?name=レース名&date=YYYY-MM-DD → { ok, graded: { id, name, grade, is_jump } | null }
// D1: 重賞一覧の写し(table_snapshots。数行)を同じ実行環境で2分使い回す(loadGradedRaceMapCached)。レース名の入力のたびに呼ばれても軽い
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const url = new URL(context.request.url);
  const name = String(url.searchParams.get("name") || "").trim().slice(0, 100);
  const date = String(url.searchParams.get("date") || "");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return jsonError("date が不正です", 400);
  if (!name) return Response.json({ ok: true, graded: null });
  const map = await loadGradedRaceMapCached(context.env.DB);
  // 条件(class_flags)は渡さない: 格の欄で選び直している途中の条件で、名前の判定を変えないため
  return Response.json({ ok: true, graded: gradedRaceOf(map, { race_name: name, race_date: date || null }) });
}
