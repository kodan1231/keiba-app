// データ点検(2026-12-12 ユーザー要望。docs/design/data-audit.md)。
// 過去に取り込んだレース・全着順の不足(結果が無い・全着順が無い・騎手や通過順や単勝オッズが空など)を数え、
// 取り直しが要るレースを「開催日×競馬場」ごとにまとめる。管理画面「取り込み」タブの「データ点検」に、件数と、
// 開催ごとの netkeiba のレース一覧へのリンク(一括取り込みのブックマークレットで取り直す)を出す。
//
// 数えるのは夜間の計算(scripts/pace-nightly.mjs の 2a)。2a がもともと読んでいる races・race_results のついでに数えるので
// 追加の読み取りは無い。払戻が未確定のまま残った購入(T1)は「3. ランキング」の読み取りのついでに数える。
// どちらも POST /api/cron/data-audit で app_settings の1行(key: data_audit)に部分ごとに保存する(races / tickets)。
// 1行の大きさ: 一覧は点検ごとに新しい開催から最大 AUDIT_LIST_MAX 件だけ持つ(レースが増えても上限で止まる)

import { JRA_TRACKS } from "./guest.js";

export const DATA_AUDIT_KEY = "data_audit";
export const DATA_AUDIT_VERSION = 1;
export const AUDIT_LIST_MAX = 400;
// 不足のあるレースの id の一覧(races の部分の race_ids。2026-12-17)の上限。「点検し直す」はこのレースだけを調べ直す
export const AUDIT_FLAGGED_MAX = 50000;

// 点検の一覧(画面の並び)。fix: 直し方の種類(refetch: netkeiba から取り直す / recompute: 払戻の再計算 / info: 参考)
export const AUDIT_CHECKS = [
  { code: "no_result", label: "過去のレースなのに結果(着順・払戻・全着順)が無い", fix: "refetch" },
  { code: "no_full_result", label: "着順か払戻はあるが全着順が無い", fix: "refetch" },
  { code: "no_payout", label: "着順はあるが払戻が無い", fix: "refetch" },
  { code: "no_finish", label: "払戻はあるが着順が無い", fix: "refetch" },
  { code: "missing_jockey", label: "全着順に騎手が空の馬がいる", fix: "refetch" },
  { code: "missing_time", label: "完走した馬のタイムが空", fix: "refetch" },
  { code: "missing_corner", label: "完走した馬の通過順が空", fix: "refetch" },
  { code: "missing_last3f", label: "完走した馬の上がり3Fが空", fix: "refetch" },
  { code: "missing_popularity", label: "完走した馬の人気が空", fix: "refetch" },
  { code: "missing_body", label: "完走した馬の馬体重が空", fix: "refetch" },
  { code: "missing_course", label: "芝ダ・距離が無い", fix: "refetch" },
  { code: "missing_condition", label: "馬場状態が無い", fix: "refetch" },
  { code: "missing_weather", label: "天候が無い", fix: "refetch" },
  { code: "missing_odds", label: "単勝オッズが空(2026-12-07 に足した項目。netkeiba の結果だけが持つ)", fix: "refetch" },
  { code: "pending_payout", label: "レースの払戻があるのに購入の払戻が未確定", fix: "recompute" },
];

const isOverseas = (track) => /[（(]/.test(String(track || ""));
const isLocalTrack = (track) => { const t = String(track || "").trim(); return Boolean(t) && !JRA_TRACKS.includes(t); };
const hasFinishOrder = (v) => v != null && !["", "[]", "{}", "null"].includes(String(v));
function hasPayoutRates(payouts) {
  let p = payouts;
  if (typeof p === "string") { try { p = JSON.parse(p); } catch { return false; } }
  if (!p || typeof p !== "object") return false;
  return Object.entries(p).some(([k, v]) => k !== "refunds" && Array.isArray(v) && v.length > 0);
}

// 全着順の行をレースごとにまとめ、空の項目の点検コードを集める。results: [{ race_id, status, jockey, ... }] → Map(race_id → { n, codes: Set })
function auditResultsByRace(results) {
  const byRace = new Map();
  for (const x of results) {
    const id = Number(x.race_id);
    let a = byRace.get(id);
    if (!a) byRace.set(id, (a = { n: 0, codes: new Set() }));
    a.n++;
    if (!x.jockey) a.codes.add("missing_jockey");
    if (x.status === "finished") {
      if (!x.time_text) a.codes.add("missing_time");
      if (!x.corner_positions) a.codes.add("missing_corner");
      if (x.final_furlong_time == null) a.codes.add("missing_last3f");
      if (x.win_popularity == null) a.codes.add("missing_popularity");
      // 元のページに馬体重が無い(取り込みが body_weight_change に「計不」「不明」の印を入れた)馬は数えない(2026-12-16。取り直しても埋まらない)
      if (x.body_weight == null && !x.body_weight_change) a.codes.add("missing_body");
      if (x.win_odds == null) a.codes.add("missing_odds");
    }
  }
  return byRace;
}

// レースの取りやめ(payouts.race_cancelled。docs/design/payout-refund.md「レースの取りやめ」)。着順・払戻・全着順が無いのが正しい状態
function isRaceCancelled(payouts) {
  let p = payouts;
  if (typeof p === "string") { try { p = JSON.parse(p); } catch { return false; } }
  return Boolean(p && typeof p === "object" && p.race_cancelled === true);
}

// 1レースの不足(点検コードの配列。AUDIT_CHECKS の並び)。a: auditResultsByRace の1件(全着順が無ければ undefined)
// 取りやめのレースは点検しない(2026-12-16。以前は「結果が無い」に数え、12/6 の高知・佐賀の取りやめ17レースが一覧に残っていた)
function raceAuditCodesOf(r, a) {
  if (isRaceCancelled(r.payouts)) return [];
  const out = new Set();
  const fo = hasFinishOrder(r.finish_order), rates = hasPayoutRates(r.payouts);
  if (!fo && !rates && !a) out.add("no_result");
  if ((fo || rates) && !a) out.add("no_full_result");
  if (fo && !rates) out.add("no_payout");
  if (rates && !fo) out.add("no_finish");
  if (!r.course_type || !r.distance) out.add("missing_course");
  if (!r.track_condition) out.add("missing_condition");
  if (!r.weather) out.add("missing_weather");
  if (a) for (const code of a.codes) out.add(code);
  return AUDIT_CHECKS.map((c) => c.code).filter((code) => out.has(code));
}

// 取り込みの画面(まとめて取り込み)の「結果」の欄用(2026-12-16)。夜間の点検と同じ規則で、レースごとの不足を返す。
// races: [{ id, track, course_type, distance, track_condition, weather, finish_order, payouts }]、results: 全着順の行
// → { [race_id]: 点検コードの配列(空なら不足なし) }。開催日・海外は見ない(画面が過去のレースだけ使う)
export function raceAuditCodes(races, results) {
  const byRace = auditResultsByRace(results);
  const out = {};
  for (const r of races) out[Number(r.id)] = raceAuditCodesOf(r, byRace.get(Number(r.id)));
  return out;
}

// 保存済みの点検の結果(races の部分)から、その場で調べて不足が無くなったレースを外す(2026-12-18 ユーザー要望。docs/design/data-audit.md
// 「一覧からその場で外す」)。「点検し直す」を押さなくても、取り込み直して直ったレースが一覧に残り続けないように。
// part: { counts, lists, race_ids }(書き換える)、checked: [{ id, race_date, track, race_number, codes }](codes はその場の点検コード)。
// 外すだけで足さない(新しく見つかった不足は次の点検で数える)。一覧(新しい方から AUDIT_LIST_MAX 開催)に無い古い開催は件数も触らない。外したら true
export function pruneRaceAudit(part, checked) {
  if (!part || typeof part !== "object" || !part.lists) return false;
  let changed = false;
  const flagged = new Set((part.race_ids || []).map(Number));
  for (const r of checked || []) {
    const has = new Set(r.codes || []);
    const n = Number(r.race_number) || 0;
    for (const code of Object.keys(part.lists)) {
      if (has.has(code)) continue;
      const list = part.lists[code] || [];
      const gi = list.findIndex((g) => g[0] === r.race_date && g[1] === r.track);
      if (gi < 0) continue;
      const g = list[gi];
      const ri = (g[3] || []).indexOf(n);
      if (ri < 0) continue;
      g[3].splice(ri, 1);
      changed = true;
      const c = part.counts?.[code];
      if (c) {
        c.races = Math.max(0, (c.races || 0) - 1);
        if (g[2]) c.local = Math.max(0, (c.local || 0) - 1);
        else c.jra = Math.max(0, (c.jra || 0) - 1);
      }
      if (!g[3].length) {
        list.splice(gi, 1);
        if (c) c.kaisai = Math.max(0, (c.kaisai || 1) - 1);
      }
      if (!list.length && (!c || c.races === 0)) {
        delete part.lists[code];
        if (part.counts) delete part.counts[code];
      }
    }
    if (flagged.has(Number(r.id)) && ![...has].some((code) => code !== "missing_odds")) {
      flagged.delete(Number(r.id));
      changed = true;
    }
  }
  if (changed) {
    part.race_ids = [...flagged].sort((a, b) => a - b);
    part.pruned_at = new Date().toISOString();
  }
  return changed;
}

// races: Map(id → { id, race_date, track, race_number, course_type, distance, track_condition, weather, finish_order, payouts })
// results: [{ race_id, status, jockey, time_text, corner_positions, final_furlong_time, win_popularity, body_weight, body_weight_change, win_odds }]
// today: "YYYY-MM-DD"(日本時間。これより前のレースだけを見る)
export function computeRaceAudit(races, results, today) {
  const byRace = auditResultsByRace(results);
  const counts = new Map();
  const lists = new Map(); // code → Map("date|track" → { date, track, local, rs: Set })
  // 不足のあるレースの id(2026-12-17。「点検し直す」が調べ直す対象)。単勝オッズだけの不足は入れない
  // (JRA公式で取り込んだレース・古い地方のレースは元々無く約1.45万レースあり、入れるとほぼ全件を読み直すことになる。単勝オッズは毎朝の全件の点検で数える)
  const flagged = new Set();
  const hit = (code, r) => {
    if (code !== "missing_odds") flagged.add(Number(r.id));
    const c = counts.get(code) || { races: 0, jra: 0, local: 0 };
    const local = isLocalTrack(r.track);
    c.races++; local ? c.local++ : c.jra++;
    counts.set(code, c);
    let m = lists.get(code);
    if (!m) lists.set(code, (m = new Map()));
    const k = `${r.race_date}|${r.track}`;
    let g = m.get(k);
    if (!g) m.set(k, (g = { date: r.race_date, track: r.track, local, rs: new Set() }));
    g.rs.add(Number(r.race_number) || 0);
  };
  for (const r of races.values()) {
    if (!r || !(String(r.race_date || "") < today) || isOverseas(r.track)) continue;
    for (const code of raceAuditCodesOf(r, byRace.get(Number(r.id)))) hit(code, r);
  }
  const outCounts = {};
  const outLists = {};
  for (const [code, c] of counts) outCounts[code] = c;
  for (const [code, m] of lists) {
    outCounts[code].kaisai = m.size; // 開催(日×競馬場)の数。一覧は新しい方から AUDIT_LIST_MAX 件まで
    outLists[code] = [...m.values()]
      .sort((x, y) => (x.date === y.date ? String(x.track).localeCompare(String(y.track), "ja") : x.date < y.date ? 1 : -1))
      .slice(0, AUDIT_LIST_MAX)
      .map((g) => [g.date, g.track, g.local ? 1 : 0, [...g.rs].sort((x, y) => x - y)]);
  }
  return { counts: outCounts, lists: outLists, race_ids: [...flagged].sort((a, b) => a - b).slice(0, AUDIT_FLAGGED_MAX) };
}

// 払戻が未確定のまま残った購入(T1)。tickets: [{ race_id, payout }]、raceRows: [{ id, race_date, track, race_number, payouts }]
// → { counts: { pending_payout }, lists: { pending_payout }, race_ids: [再計算するレースの id] }
export function computeTicketAudit(tickets, raceRows) {
  const pendingByRace = new Map();
  for (const t of tickets) if (t.payout == null && t.race_id != null) pendingByRace.set(Number(t.race_id), (pendingByRace.get(Number(t.race_id)) || 0) + 1);
  const targets = raceRows.filter((r) => pendingByRace.has(Number(r.id)) && hasPayoutRates(r.payouts));
  const local = targets.filter((r) => isLocalTrack(r.track)).length;
  const groups = new Map(); // "date|track" → [date, track, local, [R...]]
  for (const r of targets) {
    const k = `${r.race_date}|${r.track}`;
    if (!groups.has(k)) groups.set(k, [r.race_date, r.track, isLocalTrack(r.track) ? 1 : 0, []]);
    groups.get(k)[3].push(Number(r.race_number) || 0);
  }
  const list = [...groups.values()]
    .sort((x, y) => (x[0] === y[0] ? String(x[1]).localeCompare(String(y[1]), "ja") : x[0] < y[0] ? 1 : -1))
    .slice(0, AUDIT_LIST_MAX);
  for (const g of list) g[3].sort((x, y) => x - y);
  return {
    counts: targets.length ? { pending_payout: { races: targets.length, jra: targets.length - local, local, kaisai: groups.size, tickets: targets.reduce((s, r) => s + pendingByRace.get(Number(r.id)), 0) } } : {},
    lists: targets.length ? { pending_payout: list } : {},
    // 再計算するレースの id(管理画面のボタン。1回で最大500レース)
    race_ids: targets.map((r) => Number(r.id)).slice(0, 500),
  };
}

// 「点検し直す」(夜間の計算の点検だけの回)の途中経過(2026-12-16 ユーザー要望。docs/design/data-audit.md「点検だけの回」)。
// app_settings の1行(key: data_audit_progress)に { run_id, stage, stages, label, done, total, started_at, updated_at, finished_at?, last_ms? }。
// 夜間の計算が段の切り替わりと、読み進めた量を数秒おきに書く(1回の実行で数十行)。画面は pace-dispatch の GET(?progress=audit)で1行読む
export const AUDIT_PROGRESS_KEY = "data_audit_progress";

export async function loadAuditProgress(db) {
  const row = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(AUDIT_PROGRESS_KEY).first();
  if (!row?.value) return null;
  try { return JSON.parse(row.value); } catch { return null; }
}

// p: 夜間の計算から来た途中経過(検証済み)。終わったとき(finished)は所要時間を last_ms に残す(次の回の残り時間の見積もり用)。
// 同じ回の途中は、前の回の last_ms を引き継ぐ
// 所要時間は調べ方(p.scope: "full" 全件 / "flagged" 不足のあるレースだけ。2026-12-17)ごとに last_ms_by に残し、last_ms はその回の調べ方の値
export async function saveAuditProgress(db, p) {
  const cur = await loadAuditProgress(db).catch(() => null);
  const now = new Date().toISOString();
  const scope = p.scope === "flagged" ? "flagged" : "full";
  const by = { ...(cur?.last_ms_by || {}) };
  if (p.finished && p.started_at) {
    const ms = Math.max(0, Date.parse(now) - Date.parse(p.started_at));
    if (Number.isFinite(ms)) by[scope] = ms;
  }
  const next = { ...p, scope, updated_at: now, ...(p.finished ? { finished_at: now } : {}), last_ms_by: by, last_ms: by[scope] ?? null };
  await db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(AUDIT_PROGRESS_KEY, JSON.stringify(next), now).run();
  return { updated_at: now };
}

export async function loadDataAudit(db) {
  const row = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(DATA_AUDIT_KEY).first();
  if (!row?.value) return null;
  try { return JSON.parse(row.value); } catch { return null; }
}

// part: "races" | "tickets"。保存済みの行に部分を重ねて保存する(夜間の別々の段から来るため)
export async function saveDataAuditPart(db, part, data) {
  const cur = (await loadDataAudit(db)) || { v: DATA_AUDIT_VERSION };
  const now = new Date().toISOString();
  const next = { ...cur, v: DATA_AUDIT_VERSION, [part]: { ...data, computed_at: now } };
  await db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(DATA_AUDIT_KEY, JSON.stringify(next), now).run();
  return { computed_at: now };
}
