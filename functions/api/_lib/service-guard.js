// D1 の使用量が増えたときに、重い機能だけを自動で一時停止する仕組み(2026-10-08追加)。
// 仕様は docs/design/ops.md「重い機能の自動一時停止」。
//
// 背景: 2026-10-08 に D1 の1日の読み取り上限(アカウント全体)を超え、日本時間の翌朝9時まで全画面が止まった。
// 上限に近づいたら重い機能(データ検索・一括補正等)だけを止め、購入・履歴・予想などの普段の操作は続けられるようにする。
//
// 設定(管理画面「重い機能の自動一時停止」で変更。app_settings の key='service_guard' に JSON で保存):
//   enabled               … 自動一時停止を使うか
//   thresholdPercent      … 読み取りの使用量がこの割合(%)以上で targets を止める
//   targets               … 読み取りで止める機能(下の FEATURES のキー)
//   writeThresholdPercent … 書き込みの使用量がこの割合(%)以上で writeTargets を止める(2026-11-02)
//   writeTargets          … 書き込みで止める機能
//   manualPause           … 使用量に関係なく今すぐ止める(緊急用。targets と writeTargets の両方)
//   overrideUntil         … この時刻までは自動停止しない(管理者の「一時停止を解除」。次のリセット〈日本時間9時〉まで)
// 2026-11-02 変更: 以前は「読み取り・書き込みの割合の大きい方」1つで targets を止めていた。書き込みが上限に近づいても
// 止まるのは読み取りの重い機能(データ検索・全期間表示等)で書き込みは減らず、過去の結果の取り込み(1日に約900レース・
// race_results 約7.3万行)で書き込みが上限(10万行)を超え、全画面が止まった(10/14・10/15・11/01)。読み・書きを分けた。
// 使用量は Cloudflare の分析API(_lib/d1-usage.js。CF_ANALYTICS_TOKEN が必要。未設定なら自動停止は働かない)。
// 普段の操作を遅くしないよう、判定は「止める対象の機能」へのリクエストのときだけ行い、設定は1分・使用量は5分
// 同じ実行環境で使い回す(古い使用量はすぐ返して裏で取り直す)。

import { memoized, invalidateMemo } from "./memo-cache.js";
import { getD1Usage, d1UsageRatio } from "./d1-usage.js";

export const SERVICE_GUARD_KEY = "service_guard";
const MEMO_GUARD_SETTINGS = "service_guard_settings";
const USAGE_MAX_AGE_MS = 5 * 60 * 1000;

// 止められる機能。match(request, url) が true のリクエストを止める。
export const SERVICE_GUARD_FEATURES = {
  data_search: {
    label: "データ検索(レース成績・馬情報検索・騎手検索・重賞検索)",
    // コースメモ(2026-12-04)は小さい表を2分使い回すだけなので止めない
    match: (req, url) => url.pathname.startsWith("/api/data-search/") && url.pathname !== "/api/data-search/course-notes",
  },
  admin_bulk: {
    label: "一括補正・再計算(騎手名・馬名の一括補正、ベース名の再計算、距離の換算の比の今すぐ計算)",
    match: (req, url) =>
      /^\/api\/admin\/(jockey-aliases|horse-aliases)\/normalize-existing$/.test(url.pathname) ||
      url.pathname === "/api/admin/races/recompute-base-names" ||
      (req.method === "POST" && url.pathname === "/api/admin/distance-ratios"), // 2026-10-16。1回で約15万行を読む
  },
  imports: {
    label: "取り込み(出走馬一覧・結果のPDF/HTML/netkeiba、購入履歴CSV、馬柱)",
    match: (req, url) =>
      req.method === "POST" &&
      (url.pathname === "/api/races/results-import" ||
        url.pathname === "/api/races/entries-import" ||
        url.pathname === "/api/ticket-imports" ||
        url.pathname === "/api/admin/horses/paste-import"),
  },
  // 2026-10-18: 結果を取り込んだ日の夜は30〜40条件の比率を計算し直す(採点で約75〜100万行)ため。止めた分は計算待ちに残り、次の晩に計算する。
  // 管理画面の「今すぐ計算」(同じ採点の API)も止まる
  nightly: {
    label: "比率の計算(夜間の GitHub Actions・管理画面の今すぐ計算)と距離の換算の比の夜間の計算",
    match: (req, url) => url.pathname === "/api/admin/pace-backtest" || url.pathname === "/api/cron/pace-step",
  },
  history_all: {
    label: "購入履歴・集計画面の全期間の表示",
    match: (req, url) =>
      req.method === "GET" &&
      (url.pathname === "/api/tickets" || url.pathname === "/api/ticket-imports") &&
      !url.searchParams.get("race_id") && !url.searchParams.get("since"),
  },
};

export const SERVICE_GUARD_DEFAULTS = {
  enabled: true,
  thresholdPercent: 80,
  targets: ["data_search", "admin_bulk", "nightly"],
  writeThresholdPercent: 80,
  writeTargets: ["imports", "admin_bulk"],
  manualPause: false,
  overrideUntil: null,
};

const percentOf = (v, fallback) => {
  const t = Number(v);
  return Number.isFinite(t) ? Math.min(99, Math.max(10, Math.round(t))) : fallback;
};
const featureKeys = (list) => (Array.isArray(list) ? list : []).filter((k) => SERVICE_GUARD_FEATURES[k]);

function normalizeSettings(raw) {
  const s = { ...SERVICE_GUARD_DEFAULTS, ...(raw && typeof raw === "object" ? raw : {}) };
  s.enabled = Boolean(s.enabled);
  s.thresholdPercent = percentOf(s.thresholdPercent, SERVICE_GUARD_DEFAULTS.thresholdPercent);
  s.targets = featureKeys(s.targets);
  s.writeThresholdPercent = percentOf(s.writeThresholdPercent, SERVICE_GUARD_DEFAULTS.writeThresholdPercent);
  s.writeTargets = featureKeys(s.writeTargets);
  s.manualPause = Boolean(s.manualPause);
  s.overrideUntil = s.overrideUntil ? String(s.overrideUntil) : null;
  return s;
}

// 設定を読む(表が無い・読めないときは既定値)。fresh=false なら1分使い回す。
export async function getServiceGuardSettings(db, { fresh = false } = {}) {
  const load = async () => {
    try {
      const row = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(SERVICE_GUARD_KEY).first();
      return normalizeSettings(row ? JSON.parse(row.value) : null);
    } catch {
      return normalizeSettings(null);
    }
  };
  return fresh ? load() : memoized(MEMO_GUARD_SETTINGS, load, 60 * 1000);
}

export async function saveServiceGuardSettings(db, settings) {
  const s = normalizeSettings(settings);
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(SERVICE_GUARD_KEY, JSON.stringify(s), new Date().toISOString())
    .run();
  invalidateMemo(MEMO_GUARD_SETTINGS);
  return s;
}

// 今止めているか。{ active, reason: "manual"|"usage"|null, readActive, writeActive, ratio, readRatio, writeRatio, settings, usage }
// readActive … 読み取りがしきい値以上(targets を止める)、writeActive … 書き込みがしきい値以上(writeTargets を止める)
export async function getServiceGuardState(env, { waitUntil = null, freshUsage = false, settings = null } = {}) {
  const s = settings || (await getServiceGuardSettings(env.DB));
  const none = { ratio: null, readRatio: null, writeRatio: null, settings: s, usage: null };
  if (s.manualPause) return { ...none, active: true, reason: "manual", readActive: true, writeActive: true };
  if (!s.enabled || !env.CF_ANALYTICS_TOKEN) return { ...none, active: false, reason: null, readActive: false, writeActive: false };
  let usage = null;
  try {
    usage = await getD1Usage(env.CF_ANALYTICS_TOKEN, { maxAgeMs: USAGE_MAX_AGE_MS, fresh: freshUsage, waitUntil });
  } catch {
    usage = null; // 使用量が取れないときは止めない
  }
  const ratio = d1UsageRatio(usage);
  const readRatio = ratio === null ? null : usage.total.rowsRead / usage.limits.rowsRead;
  const writeRatio = ratio === null ? null : usage.total.rowsWritten / usage.limits.rowsWritten;
  const overridden = s.overrideUntil && Date.parse(s.overrideUntil) > Date.now();
  const readActive = readRatio !== null && readRatio * 100 >= s.thresholdPercent && !overridden;
  const writeActive = writeRatio !== null && writeRatio * 100 >= s.writeThresholdPercent && !overridden;
  const active = readActive || writeActive;
  return { active, reason: active ? "usage" : null, readActive, writeActive, ratio, readRatio, writeRatio, settings: s, usage };
}

// _middleware.js から呼ぶ。止める対象の機能へのリクエストで、今止めているなら 503 の応答を返す(それ以外は null)。
export async function serviceGuardResponse(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  let feature = null;
  for (const [key, f] of Object.entries(SERVICE_GUARD_FEATURES)) {
    if (f.match(request, url)) { feature = key; break; }
  }
  if (!feature) return null;
  const settings = await getServiceGuardSettings(env.DB);
  const byRead = settings.targets.includes(feature), byWrite = settings.writeTargets.includes(feature);
  if (!byRead && !byWrite) return null; // 手動停止も「止める機能」に選んだものだけ止める
  const state = await getServiceGuardState(env, { settings, waitUntil: context.waitUntil?.bind(context) });
  const stopByWrite = byWrite && state.writeActive;
  if (!(byRead && state.readActive) && !stopByWrite) return null;
  // 書き込みで止めた取り込み等は、その日のうちには再開しないことが多い(書き込みは減らない)ので、やり直す時刻を書く
  const error = stopByWrite && state.reason === "usage"
    ? "ただいまデータベースへの書き込みが多いため、この機能を一時的に停止しています。日本時間の朝9時以降にもう一度お試しください。"
    : "ただいま混雑のため、この機能を一時的に停止しています。時間をおいてお試しください。";
  return new Response(
    JSON.stringify({ error, guard: true }),
    { status: 503, headers: { "Content-Type": "application/json", "X-Service-Guard": "1", "Retry-After": "600" } }
  );
}
