import { readJsonBody, jsonError } from "../_shared.js";
import { saveDataAuditPart, AUDIT_CHECKS, AUDIT_LIST_MAX } from "../_lib/data-audit.js";

// 夜間の計算(scripts/pace-nightly.mjs)が数えたデータ点検の結果を保存する(2026-12-12。docs/design/data-audit.md)。
// POST /api/cron/data-audit(ヘッダー X-Cron-Secret。認証は functions/_middleware.js。管理者用アプリだけ)
//   { part: "races" | "tickets", data: { counts: { code: { races, jra, local, kaisai?, tickets? } }, lists: { code: [[日付, 競馬場, 地方0/1, [R...]]] }, race_ids? } }
//   → { ok, computed_at }。D1: app_settings の1行を読んで書く
const CODES = new Set(AUDIT_CHECKS.map((c) => c.code));

export async function onRequestPost(context) {
  if (!context.data?.isCron) return Response.json({ error: "forbidden" }, { status: 403 });
  const { data, error } = await readJsonBody(context.request);
  if (error) return error;
  const part = data?.part;
  if (part !== "races" && part !== "tickets") return jsonError("part は races か tickets です", 400);
  const src = data?.data || {};
  const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
  if (!isObj(src.counts) || !isObj(src.lists)) return jsonError("counts / lists が要ります", 400);
  const counts = {};
  for (const [code, c] of Object.entries(src.counts)) {
    if (!CODES.has(code) || !isObj(c) || !Number.isFinite(c.races)) return jsonError(`counts.${code} の形が不正です`, 400);
    counts[code] = { races: c.races, jra: Number(c.jra) || 0, local: Number(c.local) || 0, ...(Number.isFinite(c.kaisai) ? { kaisai: c.kaisai } : {}), ...(Number.isFinite(c.tickets) ? { tickets: c.tickets } : {}) };
  }
  const okItem = (g) => Array.isArray(g) && g.length === 4 && /^\d{4}-\d{2}-\d{2}$/.test(String(g[0])) && typeof g[1] === "string" && g[1].length <= 30
    && Array.isArray(g[3]) && g[3].length <= 30 && g[3].every(Number.isFinite);
  const lists = {};
  for (const [code, l] of Object.entries(src.lists)) {
    if (!CODES.has(code) || !Array.isArray(l) || l.length > AUDIT_LIST_MAX || !l.every(okItem)) return jsonError(`lists.${code} の形が不正です`, 400);
    lists[code] = l.map((g) => [g[0], g[1], g[2] ? 1 : 0, g[3]]);
  }
  const raceIds = Array.isArray(src.race_ids) ? src.race_ids.filter(Number.isInteger).slice(0, 500) : undefined;
  try {
    return Response.json({ ok: true, ...(await saveDataAuditPart(context.env.DB, part, { counts, lists, ...(raceIds ? { race_ids: raceIds } : {}) })) });
  } catch (e) {
    console.error("data audit save failed", e);
    return jsonError(String(e?.message || e), 500);
  }
}
