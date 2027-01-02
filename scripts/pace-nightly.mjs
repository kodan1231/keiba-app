// 夜間の計算(2026-10-14追加。2026-10-18 から GitHub Actions〈.github/workflows/pace-nightly.yml〉で毎晩動かす。
// 仕様は docs/design/screens.md「比率の選び方の見直し」「比率の計算(夜間・今すぐ計算)」)。
//   1. 総合推奨馬の比率の計算待ち(pace_recompute_queue)の重賞・コースごとに、手で保存した比率なら計算せず計算待ちから外す
//      (計算待ちに積むのは結果が入ったとき・まだ今の方式で計算していないときだけ〈_lib/pace-queue.js〉で、同じ条件は1晩1回)。
//      それ以外は過去のレースを採点し、public/pace-search.js の総当たりで比率を選んで保存し(PUT /api/admin/pace-weights/auto-result)、
//      計算待ちから外す(DELETE /api/admin/pace-queue)。
//      **採点はこの Node で行う**(2026-10-19。CF_D1_TOKEN があるとき): D1 を Cloudflare の API で読み(scripts/lib/d1-rest.mjs)、
//      サーバーと同じ採点のコード(functions/api/_lib/pace-score.js の backtestChunk)を動かす。以前は採点の API(/api/admin/pace-backtest)を
//      数レースずつ呼んでいたが、Cloudflare の1回の処理の CPU 時間の上限を続けて超え、途中から呼び出しがまとめて 503 で断られた
//      (2026-10-19 の手動実行で30件中11件)。CF_D1_TOKEN が無ければ従来どおり採点の API を呼ぶ。
//   2a.(2026-11-04)毎晩1回、結果の表を Node で読み、距離の換算の比と換算の組み合わせごとの偏りを出して POST /api/cron/conversion で保存する。
//   2. 同じ馬の組から出す距離の換算の比を、POST /api/cron/pace-step を「やることが無い」と返るまで呼んで1歩ずつ進める
//      (2a で保存した晩は何もしない。D1 を読めないときの予備)。
//   2a'.(2026-11-05)2a と同じ読み取りで、馬情報検索タブの出走回数・勝利回数のトップ10を数えて POST /api/cron/horse-ranking で保存する
//      (2a で計算する晩と、まだ一度も保存していない晩)。
//   2a''.(2026-11-07)同じ読み取りで、総合推奨馬の展開・同コースの物差しを数えて POST /api/cron/course-history で保存する(同じ条件)。
//   2a'''.(2026-11-10)同じ読み取りで、結果のあるレースの推奨馬の印(結果登録の直前に記録した印。無ければ今の比率で採点し直した印)から、
//      データ検索「推奨馬比較」タブの印ごとの的中・回収を
//      POST /api/cron/pick-stats で保存する(同じ条件)。
//   2a''''.(2026-12-12)同じ読み取りで、データ点検(過去のレース・全着順の不足)を数えて POST /api/cron/data-audit で保存する(同じ条件。docs/design/data-audit.md)。
//   3.(2026-12-12)集計画面のランキング。同じ読み取りで、データ点検の「払戻が未確定の購入」も数える。
//   FORCE_AUDIT=1(2026-12-16〜 点検だけの回。管理画面「点検し直す」・毎朝 7:47 の定時起動): 上の段はどれもせず、データ点検だけを数えて終わる。
// races・race_results(2026-12-21〜): 前の回の写し(GitHub Actions のキャッシュ。scripts/lib/d1-snapshot.mjs)に、前回から変わったレースだけ
//   D1 から読んで差し替えたものを、点検・2a・比率の採点で使う(以前は回ごとに全件を読み直していた)。NIGHTLY_SNAPSHOT_FILE で置き場所を変えられる
// 失敗した条件は計算待ちに残し、最後に1分待ってもう一度やり直す。それでも残ったものを一覧に出し、終了コード1(GitHub のメールで分かる)。
// 環境変数: KEIBA_BASE_URL(管理者用アプリ)、KEIBA_CRON_SECRET(管理者用アプリの秘密情報 PACE_CRON_SECRET と同じ値。ヘッダー X-Cron-Secret)
//   CF_D1_TOKEN(D1 を読める Cloudflare の API トークン)、CF_ACCOUNT_ID・CF_D1_DATABASE_ID(省略時は本番の値)
//   DRY_RUN=1(手元の確認用): 計算待ちを D1 から読み、計算だけして保存・計算待ちの削除・距離の比はしない(KEIBA_* は要らない)
//   手で動かすときは KEIBA_CRON_SECRET の代わりに KEIBA_API_TOKEN(管理者の API トークン)でもよい(2 の距離の比は秘密情報が要る)
import { collectAndChoose } from "../public/pace-search.js";
import { createD1Rest } from "./lib/d1-rest.mjs";
import { loadNightlyData, readSnapshotFile } from "./lib/d1-snapshot.mjs";
import { loadTicketData } from "./lib/ticket-snapshot.mjs";

const BASE = String(process.env.KEIBA_BASE_URL || "").replace(/\/+$/, "");
const SECRET = process.env.KEIBA_CRON_SECRET || "";
const TOKEN = process.env.KEIBA_API_TOKEN || "";
const D1_TOKEN = process.env.CF_D1_TOKEN || "";
const DRY_RUN = process.env.DRY_RUN === "1";
const ACCOUNT_ID = process.env.CF_ACCOUNT_ID || "c3dc56a1eaad703f636e2a990aaa7d1c";
const DATABASE_ID = process.env.CF_D1_DATABASE_ID || "82cd3353-2185-4c83-bcde-4cf8db2b905b"; // keiba-yosou-db(wrangler.toml)
const LOCAL_CHUNK = 30; // Node で1回に採点するレース数(対象レースの IN の数。100バインド上限より小さく)
const DISTANCE_STEPS_MAX = 2000; // 距離の比の1歩の上限(1回の計算は約40歩)

if (DRY_RUN ? !D1_TOKEN : !BASE || (!SECRET && !TOKEN)) {
  console.error(DRY_RUN ? "DRY_RUN には CF_D1_TOKEN が要ります" : "KEIBA_BASE_URL と、KEIBA_CRON_SECRET か KEIBA_API_TOKEN を設定してください");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => encodeURIComponent(s);
const authHeaders = SECRET ? { "X-Cron-Secret": SECRET } : { Authorization: `Bearer ${TOKEN}` };

// アプリの API。混雑・CPU の上限(503)・一時的な失敗は 5秒→15秒→30秒→60秒 待ってやり直す
async function api(path, init = {}) {
  let last = null;
  for (const wait of [0, 5000, 15000, 30000, 60000]) {
    if (wait) await sleep(wait);
    try {
      const res = await fetch(`${BASE}${path}`, { ...init, headers: { ...authHeaders, "Content-Type": "application/json", ...(init.headers || {}) } });
      const text = await res.text();
      let data = {};
      try { data = JSON.parse(text); } catch { data = {}; }
      if (res.ok) return data;
      last = new Error(`${init.method || "GET"} ${path} → HTTP ${res.status} ${data.error || text.slice(0, 80)}`);
      if (res.status !== 429 && res.status < 500) throw Object.assign(last, { permanent: true });
    } catch (e) {
      if (e.permanent) throw e;
      last = e;
    }
  }
  throw last;
}

// 採点: Node(D1 を API で読む)か、従来の採点の API
let d1 = null, backtestChunk = null, getPaceScoreSettings = null;
// 表の全行を主キー(id)の順に page 行ずつ読む(2026-12-19。以前は点検の回・2a・ランキングに同じ関数が3つあった)。
// sql は WHERE の無い SELECT。onPage(last, rows) は1回読むごとに呼ぶ(途中経過用。省略可)
async function readAllById(sql, page = 5000, onPage = null) {
  const out = [];
  for (let last = 0; ;) {
    const { results } = await d1.prepare(`${sql} WHERE id > ? ORDER BY id LIMIT ${page}`).bind(last).all();
    out.push(...results);
    if (results.length) last = results[results.length - 1].id;
    if (onPage) await onPage(last, results);
    if (results.length < page) return out;
  }
}
// IN 句の ? は 1文につき最大90個(D1 の上限 100)。sql の ?IDS を ? の並びに置き換える
async function readByIds(sql, ids, onChunk = null) {
  const out = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await d1.prepare(sql.replace("?IDS", part.map(() => "?").join(","))).bind(...part).all();
    out.push(...results);
    if (onChunk) await onChunk(Math.min(i + 90, ids.length), ids.length);
  }
  return out;
}

// ---- races・race_results の写し(2026-12-21。scripts/lib/d1-snapshot.mjs・docs/design/ops.md「夜間の計算の写し」) ----
// 1回の実行で1回だけ用意し、点検・2a・比率の採点で使い回す。用意したらすぐ写しを保存する(後の段が失敗しても次の回が使える)。
// DRY_RUN は控えの印を付け替えない(秘密情報が無い)ので全件を読み、写しは保存しない
const SNAPSHOT_FILE = process.env.NIGHTLY_SNAPSHOT_FILE || ".nightly-snapshot/data.json.gz";
// 購入・CSV 取込の暗号にした写し(2026-12-29。scripts/lib/ticket-snapshot.mjs。同じキャッシュのフォルダに置く)
const TICKET_SNAPSHOT_FILE = process.env.TICKET_SNAPSHOT_FILE || ".nightly-snapshot/tickets.bin";
let nightlyData = null;
const snapshotUsable = () => !!readSnapshotFile(SNAPSHOT_FILE).snap;
async function getNightlyData(readTable = (table, cols, page) => readAllById(`SELECT ${cols} FROM ${table}`, page)) {
  if (nightlyData) return nightlyData;
  const t0 = Date.now(), r0 = localRowsRead();
  const data = await loadNightlyData({
    file: SNAPSHOT_FILE,
    claimDirty: DRY_RUN ? async () => ({ ready: false, race_ids: [] }) : (body) => api("/api/cron/snapshot-dirty", { method: "POST", body: JSON.stringify(body) }),
    readTable,
    readByIds: (sql, ids) => readByIds(sql, ids),
  });
  let saved = "保存しない";
  if (data.save) {
    try { saved = `保存 ${(data.save() / 1024 / 1024).toFixed(1)}MB`; } catch (e) { saved = `保存に失敗 ${e.message}`; }
  }
  console.log(`写し: ${data.mode === "delta" ? `変わった ${data.changed}レースだけ読んだ` : `全件を読んだ(${data.reason})`} → レース${data.races.size}件・全着順${data.results.length}行・D1 ${localRowsRead() - r0}行(${((Date.now() - t0) / 1000).toFixed(1)}秒)・${saved}`);
  useMemoryResults(data.results, data.races);
  nightlyData = data;
  return data;
}

if (D1_TOKEN) {
  d1 = createD1Rest({ accountId: ACCOUNT_ID, databaseId: DATABASE_ID, token: D1_TOKEN });
  ({ backtestChunk } = await import("../functions/api/_lib/pace-score.js"));
  ({ getPaceScoreSettings } = await import("../functions/api/_lib/pace-settings.js"));
}
// ---- 使用量による打ち切り(2026-11-18 ユーザー要望・仕様確認済み。docs/design/ops.md「夜間の計算の使用量による打ち切り」) ----
// 処理(換算の比の 2a・比率の1条件・距離の比の10歩)を始める前に、今日(UTC。日本時間9時に切り替わる)の D1 の読み取りの見込みが
// NIGHTLY_READ_LIMIT_PERCENT 以上なら、残りは始めずに次の回(次の定時起動・翌晩)へ回す(計算待ちに残る。失敗にはしない)。
// 見込み = 分析API の今日の読み取り(数分遅れる。10分ごとに取り直す)+ その後にこの実行が読んだ行数。
// 日本時間の5時〜8時台は判定しない(この時間は誰も使わず、100%に届いても9時に戻るため。2026-12-18 ユーザー判断。以前は8時台だけ)。
// 使用量が取れないときは止めない(以前どおり)。
// 2026-12-18〜 「今の見込み+次の段で読む見込み(estRows)」が READ_LIMIT_PERCENT(既定 98%)に届くまで進める(ユーザー要望:
// 80% を超えても進められるところまで進め、翌日への積み残しを減らす。80% を超えた時点で昼の重い機能は自動一時停止で止まっている)。
// 以前は既定 75% で止めていて、昼に 89% 使った 12/17 の晩は3回とも何もしなかった。積み残しは 9:17 の回(下の cron)で処理する。
// 2026-12-19〜 95%(ユーザー判断。98% だと 22時〜5時の画面の利用だけで100%を超え、9時まで全画面が止まるおそれがあるため少し残す)。
// 届いて残した分は 5:17 の回(判定しない時間)で進める。
// 実績(12/13〜12/17): 定時の1回 5万〜79万行(1〜16%)、比率の計算1件 数千〜1万数千行。
const READ_LIMIT_PERCENT = Number(process.env.NIGHTLY_READ_LIMIT_PERCENT) || 95;
const USAGE_TOKEN = process.env.CF_ANALYTICS_TOKEN || D1_TOKEN;
const USAGE_REFRESH_MS = 10 * 60 * 1000;
let usageBase = null; // { at, rowsRead(分析API), localAt(そのときこの実行が読んだ行数) }
let budgetStopped = null; // 打ち切った理由(まとめに出す)
const localRowsRead = () => (d1 ? d1.stats().rowsRead : 0);
async function readUsagePercent() {
  if (!USAGE_TOKEN) return null;
  if (!usageBase || Date.now() - usageBase.at > USAGE_REFRESH_MS) {
    try {
      const { loadD1Usage } = await import("../functions/api/_lib/d1-usage.js");
      const u = await loadD1Usage(USAGE_TOKEN);
      if (u?.ok) usageBase = { at: Date.now(), rowsRead: u.total.rowsRead, limit: u.limits.rowsRead, localAt: localRowsRead() };
    } catch (e) {
      console.error(`使用量の取得に失敗(止めずに続ける) ${e.message}`);
    }
  }
  if (!usageBase) return null;
  return ((usageBase.rowsRead + (localRowsRead() - usageBase.localAt)) / usageBase.limit) * 100;
}
// 続けてよいか。打ち切るときは理由を覚えて false
// estRows: これから始める段で読む行数の見込み
async function withinBudget(what, estRows = 0) {
  if (budgetStopped) return false;
  const jstHour = new Date(Date.now() + 9 * 3600 * 1000).getUTCHours();
  if (jstHour >= 5 && jstHour < 9) return true;
  const pct = await readUsagePercent();
  if (pct === null) return true;
  const estPct = usageBase ? (estRows / usageBase.limit) * 100 : 0;
  if (pct + estPct < READ_LIMIT_PERCENT) return true;
  budgetStopped = `D1 の読み取りの見込み ${pct.toFixed(1)}%+この段 ${estPct.toFixed(1)}% が ${READ_LIMIT_PERCENT}% に届くため、${what}から先は次の回へ回す`;
  console.log(budgetStopped);
  return false;
}

// 出走馬の全戦績を1回の実行の間使い回す(2026-10-27。D1 の読み取りを減らす。_lib/pace-score.js の scoreRaces の runsCache)
const runsCache = new Map();
// 写し(getNightlyData)を用意した回は、採点の出走馬(レースごと)と全馬の戦績をそこから作り、D1 に問い合わせない(2026-12-19。
// 12/18 は比率の計算のこの2つの問い合わせで約77万行〈1日の読み取りの約23%〉。2026-12-21〜 計算待ちがあれば写しを用意する)
let memResultsByRace = null;
function useMemoryResults(results, races) {
  const byRace = new Map();
  runsCache.clear();
  for (const x of results) {
    const rid = Number(x.race_id);
    if (!byRace.has(rid)) byRace.set(rid, []);
    byRace.get(rid).push(x);
    const r = races.get(rid);
    if (!x.horse_key || !r) continue; // D1 の問い合わせ(races と JOIN・horse_key の IN)と同じ行だけ
    if (!runsCache.has(x.horse_key)) runsCache.set(x.horse_key, []);
    runsCache.get(x.horse_key).push({
      horse_key: x.horse_key, race_id: x.race_id, status: x.status, finish_position: x.finish_position, corner_positions: x.corner_positions,
      time_text: x.time_text, final_furlong_time: x.final_furlong_time, body_weight: x.body_weight, jockey: x.jockey, weight_carried: x.weight_carried,
      race_date: r.race_date, race_number: r.race_number, track: r.track, course_type: r.course_type, distance: r.distance, track_condition: r.track_condition,
    });
  }
  memResultsByRace = byRace;
}
async function fetchChunk(kind, key, offset) {
  if (d1) {
    const s = await getPaceScoreSettings(d1);
    const r = await backtestChunk(d1, kind, key, offset, LOCAL_CHUNK, { missingScore: s.missing_score, chunkMax: LOCAL_CHUNK, runsCache, resultsByRace: memResultsByRace });
    // 重賞が見つからない等は採点するレースが無いのと同じ扱い(計算待ちから外す)
    if (r.error) return { kind, key: String(key), label: key, total: 0, offset, races: [], missing_score: s.missing_score, adjust_default: s.adjust, note: r.error };
    return { ...r, adjust_default: s.adjust };
  }
  return api(`/api/admin/pace-backtest?kind=${q(kind)}&key=${q(key)}&offset=${offset}&limit=6`);
}

async function loadQueue() {
  if (DRY_RUN) {
    const { results } = await d1.prepare("SELECT kind, key FROM pace_recompute_queue ORDER BY created_at").all();
    return results || [];
  }
  return (await api("/api/admin/pace-queue")).items || [];
}

// 1条件を計算して保存する。戻り値: 結果の一行の説明(失敗は throw)
async function processItem(it) {
  const label = `${it.kind} ${it.key}`;
  if (it.manual) {
    if (!DRY_RUN) await api(`/api/admin/pace-queue?kind=${q(it.kind)}&key=${q(it.key)}`, { method: "DELETE" });
    return `${label}: 手で保存した比率のため計算しない`;
  }
  const started = Date.now();
  const { result, info } = await collectAndChoose((offset) => fetchChunk(it.kind, it.key, offset));
  if (result.error) {
    if (!DRY_RUN) await api(`/api/admin/pace-queue?kind=${q(it.kind)}&key=${q(it.key)}`, { method: "DELETE" });
    return `${label}: ${result.error}${info?.note ? `(${info.note})` : ""}(計算待ちから外す)`;
  }
  if (!DRY_RUN) {
    await api("/api/admin/pace-weights/auto-result", { method: "PUT", body: JSON.stringify({ kind: it.kind, key: it.key, result }) });
    await api(`/api/admin/pace-queue?kind=${q(it.kind)}&key=${q(it.key)}`, { method: "DELETE" });
  }
  const d = result.detail;
  return `${label}(${info?.label || ""}): ${d.races}レースで計算${DRY_RUN ? "(DRY_RUN・保存しない)" : "・保存"}(${((Date.now() - started) / 1000).toFixed(1)}秒)`
    + ` 軸3着以内${d.best.show} / 4頭に1着馬${d.partner.best.win}${d.flat?.length ? ` / 差がつかない要素 ${d.flat.join(",")}` : ""}`
    + `${Object.keys(result.byPace || {}).length ? ` / ペースごと ${Object.keys(result.byPace).join(",")}` : ""}`;
}

// ---- 重賞の格の段(2026-12-29。_lib/nar-grades.js の computeGradeLevels。docs/design/race-class.md「重賞の格付け」) ----
// 推し量って保存し、採点で使う形(narGradesContext)を返す。推し量れなければ保存済みのもの。sticky: 前の段との差が小さい格は前の段のまま
async function computeAndSaveGradeLevels(races, results, gradedMap, { sticky = false } = {}) {
  const ng = await import("../functions/api/_lib/nar-grades.js");
  const { raceClassOf, gradedRaceOf } = await import("../functions/api/_lib/race-classification.js");
  const loaded = await ng.loadNarGrades(d1, { fresh: true });
  let auto = loaded.auto;
  try {
    // 海外のレースの頭数(日本の馬の結果しか無いので races.field_size。部分インデックス。数十行)
    const ovs = await d1.prepare("SELECT id, field_size FROM races WHERE field_size IS NOT NULL").all();
    const sizes = new Map((ovs.results || []).map((r) => [Number(r.id), Number(r.field_size)]));
    let next = ng.computeGradeLevels(races, results, loaded.rows, { gradedMap, gradedRaceOf, raceClassOf, fieldSizeOf: (id) => sizes.get(id) });
    const { keepCondIfBroken } = await import("../functions/api/_lib/class-levels.js");
    const { cond, kept } = keepCondIfBroken(next.cond, loaded.auto?.cond);
    if (kept) console.error("条件戦の格: 計算がおかしいので前の段を使う");
    next = { ...next, cond };
    if (sticky) next = ng.stickyGradeLevels(next, loaded.auto);
    if (!DRY_RUN) await api("/api/cron/nar-grade-levels", { method: "POST", body: JSON.stringify({ levels: next }) });
    auto = next;
  } catch (e) {
    console.error(`重賞の格: 推し量れなかった(保存済みのものを使う) ${e.message}`);
  }
  const nar = ng.narGradesContext(loaded.saved, auto, loaded.manual, loaded.gm);
  const fmt = (sys, used) => Object.entries(used).map(([k, v]) => `${k} ${v}(自動 ${auto?.[sys]?.[k]?.level ?? (sys === "nar" ? auto?.auto?.[k]?.level : null) ?? "—"}・${auto?.[sys]?.[k]?.n ?? 0}組)`).join(" / ");
  console.log(`重賞の格(傾き ${auto?.beta ?? "—"}・${auto?.pairs ?? 0}組): 中央 ${fmt("jra", nar.jra)} | 地方 ${fmt("nar", nar.levels)} | 海外 ${fmt("ovs", nar.ovs)}`);
  const cl = auto?.cond;
  console.log(`条件戦の格(傾き ${cl?.beta ?? "—"}・${cl?.runs ?? 0}走): ${Object.entries(nar.cond).map(([k, v]) => `${k} ${v}(自動 ${cl?.levels?.[k]?.level ?? "—"}・${cl?.levels?.[k]?.n ?? 0}頭)`).join(" / ")}`);
  return { nar, auto };
}

// ---- 格付けだけの回(2026-12-29 ユーザー要望「重賞の格付けは自動再計算ボタン」。管理画面「重賞の格付け」の「自動で計算し直す」=
// 手動実行の grades_only) ----
// GRADES_ONLY=1: 上の段はどれもせず、重賞の格の段だけを推し量って保存して終わる(揺れ止めは使わない)。D1 は写しの変わったレースと設定の数行だけ
if (process.env.GRADES_ONLY === "1") {
  let failed = null;
  try {
    if (!d1) throw new Error("CF_D1_TOKEN が要ります");
    if (!SECRET || DRY_RUN) throw new Error("KEIBA_CRON_SECRET が要ります(DRY_RUN では保存しない)");
    const { races, results } = await getNightlyData();
    const { loadGradedRaceMap } = await import("../functions/api/_lib/race-classification.js");
    const r = await computeAndSaveGradeLevels(races, results, await loadGradedRaceMap(d1), { sticky: false });
    if (!r.auto?.beta) throw new Error("格の段を推し量れませんでした(物差しの中央の OP・G1 の組が足りない)");
  } catch (e) {
    failed = e.message;
    console.error(`重賞の格: 失敗 ${failed}`);
  }
  if (d1) console.log(`D1 の読み取り: ${d1.stats().rowsRead}行(${d1.stats().queries}回)`);
  process.exit(failed ? 1 : 0);
}

// ---- ランキングだけの回(2026-12-25 ユーザー要望「すぐに再計算する導線」。管理画面「ユーザー」タブの「ランキングを今すぐ数え直す」=
// 手動実行の ranking_only) ----
// RANKING_ONLY=1: 上の段はどれもせず、ランキング(と購入の点検)だけを数えて終わる。12時間の待ちも使用量の見送りも見ない。
// D1 の読み取りは 3. と同じ(users・tickets・CSV 取込の全件+取りやめのレースを探す races 全件。数万行。写しはこの回では作らない)
if (process.env.RANKING_ONLY === "1") {
  let failed = null;
  try {
    if (!d1) throw new Error("CF_D1_TOKEN が要ります");
    if (!SECRET || DRY_RUN) throw new Error("KEIBA_CRON_SECRET が要ります(DRY_RUN では保存しない)");
    const r = await computeAndSaveUserRanking();
    if (r.auditError) console.error(`データ点検: ${r.auditError}`);
  } catch (e) {
    failed = e.message;
    console.error(`ランキング: 失敗 ${failed}`);
  }
  if (d1) console.log(`D1 の読み取り: ${d1.stats().rowsRead}行(${d1.stats().queries}回)`);
  process.exit(failed ? 1 : 0);
}

// ---- 点検だけの回(2026-12-16 ユーザー要望。docs/design/data-audit.md「点検だけの回」) ----
// FORCE_AUDIT=1(管理画面「データ点検」の「点検し直す」= 手動実行の force_audit、毎朝 7:47 の定時起動): データ点検だけを数えて終わる。
// 以前(12/14〜12/16)は 2a の読み取りに乗せていたため、比率の計算待ち・推奨馬比較・ランキング等も一緒に計算し、数分〜10分以上かかっていた。
// 点検に要る列だけを読む: races 全件(約2万行)+ race_results 全件(約20万行)+ tickets 全件(数千行)+ 払戻が未確定の購入のレース(90件ずつ)。
// 途中経過(段・読み進めた量)を POST /api/cron/data-audit の part "progress" で数秒おきに知らせる(画面の「点検し直す」が出す)
// AUDIT_SCOPE(2026-12-17。docs/design/data-audit.md「点検だけの回」):
//   "full"(毎朝 7:47 の定時起動): 全件を読む(約22万行)。新しく不足が出たレースもここで見つける
//   "flagged"(管理画面の「点検し直す」): 前回の点検で不足のあったレース(races の部分の race_ids)だけを id で読み直す(数千〜数万行)。
//   12/16 は「点検し直す」を約11回押し、全件読みで約220万行を使って D1 の読み取り上限を超えたため。保存済みの一覧が無ければ全件
// 2026-12-21〜 写し(getNightlyData)を使えるときは、どちらも写しで全件を数える(D1 は変わったレースだけ読む)。
//   写しが使えない回の "flagged" だけ、以前どおり不足のあったレースを id で読む(全件を読んで写しを作るより軽い)
const FORCE_AUDIT = process.env.FORCE_AUDIT === "1";
if (FORCE_AUDIT) {
  let failed = null;
  let scope = process.env.AUDIT_SCOPE === "flagged" ? "flagged" : "full";
  const runId = String(process.env.GITHUB_RUN_ID || "");
  const startedAt = new Date().toISOString();
  const STAGES = 3;
  let lastSent = 0, lastStage = 0;
  // 途中経過を知らせる(失敗しても点検は続ける。段が変わったときと終わったときは必ず、それ以外は5秒に1回まで)
  const progress = async (stage, label, done = null, total = null, finished = false) => {
    if (DRY_RUN || !SECRET) return;
    if (!finished && stage === lastStage && Date.now() - lastSent < 5000) return;
    lastSent = Date.now(); lastStage = stage;
    try {
      await fetch(`${BASE}/api/cron/data-audit`, {
        method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ part: "progress", data: { run_id: runId, stage, stages: STAGES, label, done, total, started_at: startedAt, finished, scope } }),
      });
    } catch (e) {
      console.error(`途中経過の送信に失敗(続ける) ${e.message}`);
    }
  };
  // 主キーの順に読む。読み進めた id と最大の id で進み具合を出す
  const readAll = async (table, cols, page, stage, label) => {
    const max = Number((await d1.prepare(`SELECT MAX(id) AS m FROM ${table}`).first())?.m) || 0;
    return readAllById(`SELECT ${cols} FROM ${table}`, page, (last) => progress(stage, label, Math.min(last, max), max));
  };
  // 使用量による見送りはしない(2026-12-16 ユーザー要望「その日の使用量を元に勝手に中断するのはやめてほしい」。約22万行で上限の約5%)
  try {
    if (!d1) throw new Error("CF_D1_TOKEN が要ります");
    const { computeRaceAudit, computeTicketAudit, loadDataAudit } = await import("../functions/api/_lib/data-audit.js");
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); // 日本時間
    const t0 = Date.now();
    const RACE_COLS = "id, race_date, race_number, track, course_type, distance, track_condition, weather, finish_order, payouts";
    const RESULT_COLS = "id, race_id, status, jockey, time_text, corner_positions, final_furlong_time, win_popularity, body_weight, body_weight_change, win_odds";
    let flaggedIds = null;
    let saved = null;
    const useSnapshot = scope === "full" || snapshotUsable();
    if (useSnapshot) scope = "full";
    if (scope === "flagged") {
      saved = await loadDataAudit(d1).catch(() => null);
      if (Array.isArray(saved?.races?.race_ids)) flaggedIds = saved.races.race_ids.map(Number).filter(Number.isInteger);
      else { scope = "full"; console.log("データ点検: 不足のあるレースの一覧がまだ無いので全件を読む"); }
    }
    let races, results;
    if (flaggedIds) {
      // 不足のあったレースだけを id で読む
      const label1 = `不足のあった${flaggedIds.length}レースを読んでいます`;
      await progress(1, label1);
      races = new Map((await readByIds(`SELECT ${RACE_COLS} FROM races WHERE id IN (?IDS)`, flaggedIds, (d, t) => progress(1, label1, d, t))).map((r) => [r.id, r]));
      await progress(2, "その全着順を読んでいます");
      results = await readByIds(`SELECT ${RESULT_COLS} FROM race_results WHERE race_id IN (?IDS)`, flaggedIds, (d, t) => progress(2, "その全着順を読んでいます", d, t));
    } else {
      // 写し(前回から変わったレースだけ D1 から読む。写しが無ければ全件を読み、途中経過を出す)。列は写しのほうが多い(点検の列を含む)
      await progress(1, "レースを読んでいます");
      ({ races, results } = await getNightlyData((table, cols, page) =>
        table === "races" ? readAll("races", cols, page, 1, "レースを読んでいます") : progress(2, "全着順を読んでいます").then(() => readAll("race_results", cols, page, 2, "全着順を読んでいます"))));
    }
    const audit = computeRaceAudit(races, results, today);
    if (flaggedIds) {
      // 単勝オッズの不足は調べ直していない(race_ids に入れていない)ので、前回の全件の点検の数をそのまま残す(2026-12-17)
      delete audit.counts.missing_odds;
      delete audit.lists.missing_odds;
      const so = saved?.races;
      if (so?.counts?.missing_odds) { audit.counts.missing_odds = so.counts.missing_odds; audit.lists.missing_odds = so.lists?.missing_odds || []; }
    }
    if (!DRY_RUN) await api("/api/cron/data-audit", { method: "POST", body: JSON.stringify({ part: "races", data: audit }) });
    console.log(`データ点検(レース${scope === "flagged" ? "・不足のあったレースだけ" : "・全件"}): ${races.size}レース・全着順${results.length}行 → ${Object.entries(audit.counts).map(([k, c]) => `${k} ${c.races}`).join("・") || "不足なし"}(${((Date.now() - t0) / 1000).toFixed(1)}秒)`);
    await progress(3, "購入を読んでいます");
    const tickets = await readAll("tickets", "id, race_id, payout", 5000, 3, "購入を読んでいます");
    const pendingIds = [...new Set(tickets.filter((t) => t.payout == null && t.race_id != null).map((t) => Number(t.race_id)))];
    const raceRows = [];
    // IN 句の ? は 1文につき最大90個(D1 の上限 100)
    for (let i = 0; i < pendingIds.length; i += 90) {
      const ids = pendingIds.slice(i, i + 90);
      const { results: rows } = await d1.prepare(`SELECT id, race_date, track, race_number, finish_order, payouts FROM races WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
      raceRows.push(...rows);
    }
    const ta = computeTicketAudit(tickets, raceRows);
    if (!DRY_RUN) await api("/api/cron/data-audit", { method: "POST", body: JSON.stringify({ part: "tickets", data: ta }) });
    console.log(`データ点検(購入): 払戻が未確定のまま ${ta.counts.pending_payout?.races || 0}レース`);
  } catch (e) {
    failed = e.message;
    console.error(`データ点検: 失敗 ${failed}`);
  }
  await progress(STAGES, failed ? `失敗: ${failed}` : "終わりました", null, null, true);
  if (d1) console.log(`D1 の読み取り: ${d1.stats().rowsRead}行(${d1.stats().queries}回)`);
  process.exit(failed ? 1 : 0);
}

// ---- 2a で何を作り直すか(2026-12-23 リファクタリングで 2a から関数に切り出し。読みは各設定の主キー1行ずつ) ----
async function nightly2aNeeds() {
  const { distanceRatiosState } = await import("../functions/api/_lib/distance-ratios.js");
  const { loadHorseRanking } = await import("../functions/api/_lib/horse-ranking.js");
  const st = await distanceRatiosState(d1);
  // 馬情報検索タブの出走回数・勝利回数のトップ10(2026-11-05)は、同じ読み取りのついでに数える。
  // 換算の比を計算する晩に一緒に出し、まだ一度も保存していなければ換算の比を計算しない晩でも出す(主キーで1行読む)
  const rankingMissing = !(await loadHorseRanking(d1).catch(() => null));
  // 総合推奨馬の展開・同コースの物差し(2026-11-07)も同じ読み取りのついでに数える(換算の比を計算する晩と、まだ保存していない晩)
  const { getCourseHistory } = await import("../functions/api/_lib/course-history.js");
  const historyMissing = !(await getCourseHistory(d1, { fresh: true }).catch(() => null));
  // 推奨馬比較タブの印ごとの的中・回収(2026-11-10)も同じ読み取りのついでに数える(同じ条件)
  const { loadPickStats, PICK_STATS_VERSION } = await import("../functions/api/_lib/pick-stats.js");
  // 印の組み合わせ(combo_cells。2026-12-01)がまだ無い形も作り直す
  const savedPickStats = await loadPickStats(d1).catch(() => null);
  // 自信度の式(race_confidence。2026-12-01)がまだ無い晩も作り直す
  const { loadRaceConfidence } = await import("../functions/api/_lib/race-confidence.js");
  const confidenceMissing = !(await loadRaceConfidence(d1).catch(() => null));
  // 予想人気の式(popularity_model。2026-12-07)がまだ無い・形が古い晩も作り直す
  const { loadPopularityModel, POPULARITY_VERSION } = await import("../functions/api/_lib/popularity.js");
  const savedPopularity = await loadPopularityModel(d1).catch(() => null);
  // 仮想着順の式(fin。2026-12-07)がまだ無い晩も作り直す
  // オッズの目安の β(ob。2026-12-07)が無い晩も作り直す
  const popularityMissing = savedPopularity?.v !== POPULARITY_VERSION || !savedPopularity?.fin || !savedPopularity?.ob || savedPopularity.fin.gb == null || !savedPopularity.fin.gm; // gb: 着差を強さの差から(2026-12-07)。gm: 着順ごとの実際の着差(2026-12-11)
  // BACKFILL_SIGNALS=true(手動実行の backfill_signals。2026-12-01)は過去のレースの目印を書くため、同じ採点をする
  const backfillSignals = process.env.BACKFILL_SIGNALS === "true";
  // FORCE_PICK_STATS=1(2026-12-23。管理画面の「今すぐ計算」): 推奨馬比較の採点とおすすめの買い目の表を毎回作り直す(ユーザー要望)
  const forcePickStats = process.env.FORCE_PICK_STATS === "1";
  // おすすめの買い目の表(2026-12-23)がまだ無い晩も作り直す
  const { loadBetAdviceTable } = await import("../functions/api/_lib/bet-advice-table.js");
  const betAdviceMissing = !(await loadBetAdviceTable(d1, { fresh: true }).catch(() => null));
  // コースの傾向(2026-12-25。_lib/course-bias.js)がまだ無い・形が古い晩も作り直す(推奨馬比較の採点がこれを使うため同じ段で)
  const { loadCourseBias } = await import("../functions/api/_lib/course-bias.js");
  const courseBiasMissing = !(await loadCourseBias(d1, { fresh: true }).catch(() => null));
  // 前走中央の加点(2026-12-30。_lib/jra-transfer.js)がまだ無い晩も作る(推奨馬比較の採点から出すため同じ段で)
  const { loadTransfer } = await import("../functions/api/_lib/jra-transfer.js");
  const transferMissing = !(await loadTransfer(d1, { fresh: true }).catch(() => null));
  const pickStatsMissing = savedPickStats?.v !== PICK_STATS_VERSION || !savedPickStats?.combo_cells || confidenceMissing || popularityMissing || backfillSignals || forcePickStats || betAdviceMissing || courseBiasMissing || transferMissing;
  // データ点検(2026-12-12。_lib/data-audit.js)も同じ読み取りのついでに数える(換算の比を計算する晩と、まだ保存していない晩)
  const { loadDataAudit } = await import("../functions/api/_lib/data-audit.js");
  const auditMissing = !(await loadDataAudit(d1).catch(() => null))?.races;
  return { st, rankingMissing, historyMissing, savedPopularity, backfillSignals, pickStatsMissing, auditMissing };
}

// 2a の段を1つ動かす。失敗しても次の段へ進み、失敗の説明を返す(成功なら null)
async function tryStep(label, fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    const failed = `失敗(次の晩にやり直す) ${e.message}`;
    console.error(`${label}: ${failed}`);
    return failed;
  }
}

// ---- 2a の段: 推奨馬比較・自信度の式・予想人気と仮想着順の式・おすすめの買い目・過去の目印(2026-12-23 リファクタリングで 2a から関数に切り出し) ----
// races・results は写し、history はこの回に作った展開・同コースの物差し(無ければ保存済み)。戻り値: 失敗の説明(成功なら null)
async function runPickStats({ races, results, marker, history, savedPopularity, backfillSignals }) {
  const { computePickStats, finishPickStats, loadPickRecords } = await import("../functions/api/_lib/pick-stats.js");
  const { loadRaceConfidence } = await import("../functions/api/_lib/race-confidence.js");
  const { buildPopularityModel, buildFinishModel, analyzePopularity } = await import("../functions/api/_lib/popularity.js");
  const { getCourseHistory } = await import("../functions/api/_lib/course-history.js");
  const readAll = readAllById;
  try {
    const t0 = Date.now();
    const ps = await import("../functions/api/_lib/pace-score.js");
    const { createFactorContext } = await import("../functions/api/_lib/race-factors.js");
    const { getRaceLineups } = await import("../functions/api/_lib/race-lineup-cache.js");
    const { getRaceTimes } = await import("../functions/api/_lib/race-time-cache.js");
    const { loadJockeyAliasMap } = await import("../functions/api/_lib/jockey-alias.js");
    const { getPaceScoreSettings: settingsOf } = await import("../functions/api/_lib/pace-settings.js");
    const { getDistanceRatios } = await import("../functions/api/_lib/distance-ratios.js");
    const { loadGradedRaceMap } = await import("../functions/api/_lib/race-classification.js");
    const { toCourseHistory } = await import("../functions/api/_lib/course-history.js");
    const [records, lineups, raceTimes, aliasMap, scoreSettings, distanceRatios, gradedMap, weightsOf, masters, courseHistory, horseRows] = await Promise.all([
      loadPickRecords(d1),
      getRaceLineups(d1), getRaceTimes(d1), loadJockeyAliasMap(d1), settingsOf(d1, { fresh: true }), getDistanceRatios(d1), loadGradedRaceMap(d1),
      ps.loadPaceWeightsResolver(d1), d1.prepare("SELECT id, name, name_key FROM graded_races").all().then((r) => r.results || []),
      history ? toCourseHistory(history) : getCourseHistory(d1, { fresh: true }).catch(() => null),
      // 予想人気の式の調教師・父(2026-12-07。馬情報 horses の全件。約7千行)
      readAll("SELECT id, horse_key, sire, trainer FROM horses", 5000).catch(() => []),
    ]);
    // Rt(レーティング。2026-12-24。重賞の予想人気の補正の材料)は写しに入れず、中央の重賞(G3 以上)の結果からだけ読んで足す。
    // 読む行は重賞の数×頭数(年に約130レース×約16頭)。IN のレースIDは90件ずつ。
    // 中央の重賞の判定は bet-advice-table.js の isJraGradedRace(おすすめの買い目の重賞の表〈2026-12-25〉と共用。jraGradedIds)
    const { isJraGradedRace } = await import("../functions/api/_lib/bet-advice-table.js");
    const jraGradedIds = new Set([...races.values()].filter((r) => isJraGradedRace(r, gradedMap)).map((r) => Number(r.id)));
    {
      const gradedIds = [...jraGradedIds];
      const ratingOf = new Map();
      for (let i = 0; i < gradedIds.length; i += 90) {
        const ids = gradedIds.slice(i, i + 90);
        const { results: rows } = await d1.prepare(`SELECT race_id, horse_key, rating FROM race_results WHERE race_id IN (${ids.map(() => "?").join(",")}) AND rating IS NOT NULL`).bind(...ids).all();
        for (const x of rows || []) ratingOf.set(`${x.race_id}|${x.horse_key}`, Number(x.rating));
      }
      let n = 0;
      for (const x of results) { const v = ratingOf.get(`${x.race_id}|${x.horse_key}`); if (v > 0) { x.rating = v; n++; } }
      console.log(`Rt: 中央の重賞 ${gradedIds.length}レースから ${n}頭分`);
    }
    // 海外のレースの勝ちタイム(2026-12-28。races.win_time_text。予想人気の材料の時計差)は写しに入れず、海外のレースだけ読んで足す
    // (部分インデックス idx_races_overseas。数十行)。列が無い(マイグレーション前)なら足さない
    try {
      const { results: ov } = await d1.prepare("SELECT id, win_time_text FROM races WHERE race_date >= '1990-01-01' AND field_size IS NOT NULL AND win_time_text IS NOT NULL").all();
      for (const x of ov || []) { const r = races.get(Number(x.id)); if (r) r.win_time_text = x.win_time_text; }
      console.log(`海外のレースの勝ちタイム: ${(ov || []).length}レース`);
    } catch (e) {
      console.error(`海外のレースの勝ちタイム: 読めなかった ${e.message}`);
    }
    // コースの傾向(2026-12-25。_lib/course-bias.js): 同じ結果の表から直近2年を数えて保存し、採点にも使う(手動の上書きは管理画面の1行を読む)。
    // 作れなければ保存済みのもの(無ければ傾向なし)で採点する。読みは手動の1行だけ
    let courseBiasFor = null;
    try {
      const cb = await import("../functions/api/_lib/course-bias.js");
      const tb = Date.now();
      const bias = cb.computeCourseBias(results, races);
      await api("/api/cron/course-bias", { method: "POST", body: JSON.stringify({ bias }) });
      const manual = await cb.loadCourseBiasManual(d1, { fresh: true }).catch(() => ({}));
      courseBiasFor = (race) => cb.courseBiasOf(bias, manual, race);
      const n = (f) => Object.values(bias.courses).filter(f).length;
      console.log(`コースの傾向: ${bias.from}〜${bias.to} ${Object.keys(bias.courses).length}コース(脚質の傾向 ${n((c) => c.style)}・馬番の傾向 ${n((c) => c.num)}・手動 ${Object.keys(manual).length})を保存(${((Date.now() - tb) / 1000).toFixed(1)}秒)`);
    } catch (e) {
      console.error(`コースの傾向: 作れなかった(保存済みのもので採点する) ${e.message}`);
      try {
        const cb = await import("../functions/api/_lib/course-bias.js");
        const [bias, manual] = await Promise.all([cb.loadCourseBias(d1, { fresh: true }), cb.loadCourseBiasManual(d1, { fresh: true })]);
        courseBiasFor = (race) => cb.courseBiasOf(bias, manual, race);
      } catch { courseBiasFor = null; }
    }
    // 重賞の格の段(2026-12-28 地方・2026-12-29〜 中央・地方・海外。_lib/nar-grades.js): 同じ結果の表から推し量って保存し、採点(予想人気の材料のクラス)にも使う。
    // 一覧と手動の段は管理画面の app_settings を読む。作れなければ保存済みのもの(無ければ既定の段)。毎晩は小さな揺れを止める(stickyGradeLevels)
    let nar = null;
    try {
      const r = await computeAndSaveGradeLevels(races, results, gradedMap, { sticky: true });
      nar = r.nar;
    } catch (e) {
      console.error(`重賞の格: 読めなかった(格なしで採点する) ${e.message}`);
    }
    // 前走中央の加点(2026-12-30。_lib/jra-transfer.js): 採点には保存済みの点(前の晩まで。無ければ段の差から)を使い、
    // 同じ採点の「加点を抜いた指数」から今夜の点を出して保存する(次の採点から使う)。追加の読みは app_settings の2行だけ
    const jt = await import("../functions/api/_lib/jra-transfer.js");
    const [transferAuto, transferManual] = await Promise.all([jt.loadTransfer(d1, { fresh: true }).catch(() => null), jt.loadTransferManual(d1, { fresh: true }).catch(() => null)]);
    const transferRows = [];
    const scored = computePickStats({
      transferFor: (race) => jt.transferOf(race, transferAuto, transferManual, nar),
      onScored: (race, horses) => {
        const target = jt.transferTargetOf(race, nar);
        if (target) transferRows.push({ date: String(race.race_date), target, horses });
      },
      races, results, records, horseInfo: new Map(horseRows.map((h) => [h.horse_key, h])), ctx: createFactorContext(lineups, raceTimes, aliasMap, nar), scoreSettings, distanceRatios, courseHistory, weightsOf, gradedMap,
      gradedPastOf: ps.gradedPastResolver([...races.values()], masters), courseBiasFor,
    });
    try {
      const tt = Date.now();
      const transfer = jt.computeTransfer(transferRows, { cond: nar?.cond, jra: nar?.jra, prevAuto: transferAuto });
      await api("/api/cron/jra-transfer", { method: "POST", body: JSON.stringify({ transfer }) });
      const big = Object.entries(transfer.groups).filter(([, g]) => g.n >= jt.MIN_GROUP).map(([k, g]) => `${k} ${g.axis}/${g.partner}(${g.n}頭・3着内 ${g.act}・見込み ${g.exp})`);
      console.log(`前走中央の加点: 地方${transfer.races}レース・前走中央${transfer.horses}頭${transfer.ok ? ` 1段につき 軸${transfer.per_step.axis}・相手${transfer.per_step.partner}点 ${big.join(" / ")}` : "(足りないので段の差から)"}を保存(${((Date.now() - tt) / 1000).toFixed(1)}秒)`);
    } catch (e) {
      console.error(`前走中央の加点: 作れなかった(前の点のまま) ${e.message}`);
    }
    // 自信度の式(2026-12-01)も同じ採点から作り、一緒に送る(_lib/race-confidence.js)。作れなければ送らない(前の式のまま)
    const { buildRaceConfidence } = await import("../functions/api/_lib/race-confidence.js");
    const confidence = buildRaceConfidence(scored.confidence_rows);
    const confidenceRowsAll = scored.confidence_rows || [];
    const confidenceRows = confidenceRowsAll.length;
    // 予想人気の式(2026-12-07)も同じ採点から作り、一緒に送る(_lib/popularity.js)。作れなければ送らない(前の式のまま)
    const tp = Date.now();
    const popularityRows = scored.popularity_rows || [];
    let popularity = null;
    try {
      popularity = buildPopularityModel(popularityRows);
    } catch (e) {
      console.error(`予想人気: 式を作れなかった ${e.message}`);
    }
    if (popularity?.rt) console.log(`重賞の Rt の補正: 学べる重賞 ${popularity.rt.races}レース(${Array.isArray(popularity.rt.w) ? `使う。今の点 ×${popularity.rt.w[0]}・Rt 5 ごとに ${popularity.rt.w[1]}・Rt 無し ${popularity.rt.w[2]}` : `${popularity.rt.min}レースまでは使わない`})`);
    console.log(popularity ? `予想人気: ${popularity.races}レースで式を作った(${((Date.now() - tp) / 1000).toFixed(1)}秒・オッズの目安 ${Object.keys(popularity.odds).length}組)` : `予想人気: 式を作れなかった(${popularityRows.length}レース)`);
    // 仮想着順・ゴールタイム(2026-12-07。_lib/popularity.js の buildFinishModel)も同じ採点から作り、予想人気の式の fin に入れる。
    // 結果の表の時計はここで読んだもの(読みは増えない)
    if (popularity) {
      const tf = Date.now();
      try {
        const { timeTextToSeconds } = await import("../functions/api/_lib/graded-race-search.js");
        const rowIds = new Set(popularityRows.map((r) => r.id));
        const timesByRace = new Map();
        for (const x of results) {
          if (!rowIds.has(x.race_id) || !x.horse_number) continue;
          const t = timeTextToSeconds(x.time_text);
          if (!(t > 0)) continue;
          if (!timesByRace.has(x.race_id)) timesByRace.set(x.race_id, new Map());
          timesByRace.get(x.race_id).set(Number(x.horse_number), t);
        }
        const fin = buildFinishModel(popularityRows, popularity, { raceOf: (id) => races.get(id) || null, timesOf: (id) => timesByRace.get(id) || null });
        if (fin) popularity.fin = fin;
        console.log(fin ? `仮想着順: ${fin.races}レースで式を作った(${((Date.now() - tf) / 1000).toFixed(1)}秒・勝ちタイムの物差し ${Object.keys(fin.base).length}組・着差 ${Object.keys(fin.gap).length}組)` : "仮想着順: 式を作れなかった");
      } catch (e) {
        console.error(`仮想着順: 式を作れなかった ${e.message}`);
      }
    }
    // 推奨馬比較(2026-12-31〜 4つの役割。予想人気と仮想着順が要るので式の後に数える。式を作れなければ保存済みの式)
    const stats = finishPickStats(scored, popularity?.fin ? popularity : savedPopularity);
    // 予想人気の検証(2026-12-07。管理画面): 直近90日の結果の出たレースで、予想と実際の人気・確定オッズの差を数える(式が無ければ前の式で)
    let popularityReview = null;
    try {
      popularityReview = analyzePopularity(popularity || savedPopularity, popularityRows);
      if (popularityReview) console.log(`予想人気の検証: ${popularityReview.from}〜${popularityReview.to} ${popularityReview.races}レース・${popularityReview.horses}頭(確定オッズのあるレース ${popularityReview.summary.odds_races})・大きくずれた馬 ${popularityReview.misses.length}頭`);
    } catch (e) {
      console.error(`予想人気の検証: 数えられなかった ${e.message}`);
    }
    // おすすめの買い目の表(2026-12-23。public/bet-advice.js の buildAdviceTable): 同じ採点の印・ここで作った仮想着順の式と自信度の式で、
    // 払戻のあるレースごとに 硬・荒 × 自信度 と買い目ごとの払戻を数える(2026-12-31〜 中央・地方は ADVICE_MAIN〈◎を軸にした買い目〉に固定。選ぶのは中央の重賞の表だけ)。読みは増えない
    let betAdvice = null;
    let pushModel = null;
    const { pushFeaturesOf, buildPushModel, pushProbOf } = await import("../functions/api/_lib/push-pick.js");
    try {
      const ba = await import("../public/bet-advice.js");
      const actualNow = await (await import("../functions/api/_lib/bet-advice-actual.js")).readAdviceActual(d1).catch(() => null); // 非推奨の組(設定の1行)
      const { predictFinish, predictPopularity } = await import("../functions/api/_lib/popularity.js");
      const { rolesOfInputs } = await import("../functions/api/_lib/pick-stats.js");
      const { raceConfidenceOf } = await import("../functions/api/_lib/race-confidence.js");
      const finModel = popularity?.fin ? popularity : savedPopularity;
      const confModel = confidence || (await loadRaceConfidence(d1).catch(() => null));
      if (finModel?.fin && confModel) {
        const confById = new Map(confidenceRowsAll.map((c) => [c.id, raceConfidenceOf(confModel, c)?.level ?? null]));
        const rows = [];
        const pushRows = []; // 中央の「推」の式の材料(2027-01-01。_lib/push-pick.js)
        for (const row of popularityRows) {
          const conf = confById.get(row.id);
          if (conf == null) continue;
          const race = races.get(row.id);
          let pay = null;
          try { pay = JSON.parse(race?.payouts || "null"); } catch { pay = null; }
          if (!pay) continue;
          const fin = predictFinish(finModel, row.horses.map((h) => h.input), race);
          const fh = fin?.horses;
          const rough = ba.roughnessOf(row.pick_idx, fh);
          const numbers = row.horses.map((h) => h.hn), inputs = row.horses.map((h) => h.input);
          // 画面の印(◎〇▲☆)は地方の馬単の相手だけに使う(2027-01-01)
          const roles = rough && row.local ? rolesOfInputs(row.pick_idx[0], inputs, numbers, predictPopularity(finModel, inputs, { local: true }), fh) : null;
          const r = rough && ba.adviceRaceOf(row.pick_idx, fh, numbers, { roles });
          if (!r) continue;
          // 重賞は相手を仮想2〜6位にした払戻も数える(2026-12-25。重賞の表で使う)
          const graded = !row.local && jraGradedIds.has(Number(row.id));
          const returns = ba.adviceReturnsOf(r, pay);
          if (!row.local && race?.course_type !== "障害" && returns.wideBox && returns[ba.ADVICE_PUSH_KIND]) {
            const bet = returns[ba.ADVICE_PUSH_KIND]; // 推の買い目。選ぶ物差し(hit)はワイド 仮想1〜4位BOX
            pushRows.push({ id: Number(row.id), date: String(race.race_date), day: `${race.race_date}|${race.track}`, f: pushFeaturesOf(fin.calc?.s), hit: returns.wideBox.ret > 0, ret: bet.ret / (bet.pts * 100), ng: ba.adviceActualOf(actualNow, "jra", rough.level, conf)?.status === "ng" });
          }
          rows.push({ local: row.local, graded, sig: rough.level, conf, date: race?.race_date || "", returns, returns_wide: graded ? ba.adviceReturnsOf(r, pay, ba.ADVICE_GRADED_WIDE) : null });
        }
        betAdvice = rows.length ? ba.buildAdviceTable(rows) : null;
        if (betAdvice) {
          betAdvice.push = buildPushModel(pushRows);
          const c = betAdvice.push?.check;
          if (c) c.kind = ba.ADVICE_PUSH_KIND; // どの買い目で数えた成績か
          console.log(c ? `中央の推: ${pushRows.length}レースで式を作った。月ごとにその月より前の式で選ぶと ${c.races}レース(1日1競馬場 ${(c.races / c.days).toFixed(2)})・的中 ${c.hit}%・回収率 ${c.ret}%(前半 ${c.a}%・後半 ${c.b}%)` : `中央の推: 式を作れなかった(${pushRows.length}レース)`);
        }
        pushModel = betAdvice?.push || null;
      }
      console.log(betAdvice ? `おすすめの買い目: ${betAdvice.races}レースで表を作った(うち中央の重賞 ${betAdvice.graded_races}レース)` : "おすすめの買い目: 表を作れなかった(前の表のまま)");
      // 確かめ: 日付の後半で買ったときの、前の選び方(仮想1位を軸に前半で組ごとに選ぶ)と「単勝 ◎」(2026-12-31〜)
      if (betAdvice?.check) { const c = betAdvice.check; console.log(`おすすめの買い目の確かめ(日付の後半 ${c.races}レース): 前の選び方 回収率 ${c.old.ret}%・的中率 ${c.old.hit}% / 今の買い目(◎が軸) 回収率 ${c.new.ret}%・的中率 ${c.new.hit}% / 軸だけの比べ 単勝 仮想1位 ${c.axis.v}%・単勝 ◎ ${c.axis.pick}%(${c.axis.races}レース)`); }
    } catch (e) {
      console.error(`おすすめの買い目: 表を作れなかった ${e.message}`);
    }
    const saved = await api("/api/cron/pick-stats", { method: "POST", body: JSON.stringify({ marker, stats, confidence, popularity, popularity_review: popularityReview, bet_advice: betAdvice }) });
    console.log(`推奨馬比較: ${stats.races}レース(うち記録した印 ${stats.recorded})・${Object.keys(stats.cells).length}組を保存 ${saved.computed_at}(${((Date.now() - t0) / 1000).toFixed(1)}秒)`);
    if (confidence) {
      const r = (g, lv) => { const x = confidence.groups[g]?.rates?.[lv]; return x?.n ? `${(x.hit / x.n * 100).toFixed(1)}%(${x.n})` : "-"; };
      console.log(`自信度: ${confidenceRows}レースで式を作った。◎複勝 中央 高 ${r("jra", "高")}・低 ${r("jra", "低")} / 地方 高 ${r("nar", "高")}・低 ${r("nar", "低")}`);
    } else console.log(`自信度: 式を作れなかった(${confidenceRows}レース)`);
    // 過去のレースの目印をまとめて書く(BACKFILL_SIGNALS=true のときだけ。2026-12-01)。今日より前で「硬」「荒」のレースだけ
    // (2026-12-22〜 推奨馬の印と仮想着順の重なり。_lib/race-signals.js の roughnessOf。以前は自信度「高」「低」)。
    // 材料は予想人気の式の材料と同じ行(全頭の実際の人気があるレースだけ)。仮想着順はここで作った式(無ければ保存済みの式)
    // POST /api/cron/race-signals へ450件ずつ(書き込みは件数分+索引)
    // 2026-12-25〜 自信度(馬券購入画面の「推」の組)も一緒に書き、自信度があれば無印のレースも書く。
    // BACKFILL_FROM(YYYY-MM-DD。手動実行の backfill_from)があればその日以降のレースだけ(書き込みを抑えるため)
    if (backfillSignals) {
      const { roughnessOf } = await import("../functions/api/_lib/race-signals.js");
      const { predictFinish } = await import("../functions/api/_lib/popularity.js");
      const { raceConfidenceOf } = await import("../functions/api/_lib/race-confidence.js");
      const { storedConfOf } = await import("../functions/api/_lib/bet-advice-marks.js");
      const model = popularity?.fin ? popularity : savedPopularity;
      const confModel = confidence || (await loadRaceConfidence(d1).catch(() => null));
      const confRowById = new Map(confidenceRowsAll.map((c) => [c.id, c]));
      const from = /^\d{4}-\d{2}-\d{2}$/.test(process.env.BACKFILL_FROM || "") ? process.env.BACKFILL_FROM : "";
      if (!model?.fin) {
        console.log("過去の目印: 仮想着順の式が無いので書かない");
      } else {
        const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
        const items = [];
        for (const row of popularityRows) {
          if (!(row.date < today) || (from && row.date < from)) continue;
          const finish = predictFinish(model, row.horses.map((h) => h.input), races.get(row.id));
          const level = roughnessOf(row.pick_idx, finish?.horses)?.level || "";
          const c = confModel && confRowById.has(row.id) ? raceConfidenceOf(confModel, confRowById.get(row.id)) : null;
          const conf = storedConfOf(c);
          const isPush = conf && pushModel && !row.local && races.get(row.id)?.course_type !== "障害";
          if (isPush) items.push([row.id, level, conf, pushProbOf(pushModel, finish?.calc?.s)]); // 中央の「推」の見込み(2027-01-01)
          else if (conf) items.push([row.id, level, conf]);
          else if (level === "硬" || level === "荒") items.push([row.id, level]);
        }
        let written = 0;
        for (let i = 0; i < items.length; i += 450) {
          const r = await api("/api/cron/race-signals", { method: "POST", body: JSON.stringify({ items: items.slice(i, i + 450) }) });
          written += Number(r.written) || 0;
        }
        console.log(`過去の目印: ${from ? `${from}以降 ` : ""}${items.length}レース(自信度つき ${items.filter((x) => x.length >= 3).length})のうち ${written}件を書いた`);
      }
    }
  } catch (e) {
    const failed = `失敗(次の晩にやり直す) ${e.message}`;
    console.error(`推奨馬比較: ${failed}`);
    return failed;
  }
  return null;
}

// ---- 2a の段: 距離の換算の比と、換算の組み合わせごとの偏り(2026-12-23 リファクタリングで関数に切り出し)。失敗は throw ----
async function runConversion({ results, races, marker, started }) {
  const { computeConversionTables } = await import("../functions/api/_lib/distance-ratios.js");
  const { convertTime, makeCourseOf } = await import("../functions/api/_lib/race-factors.js");
  const { getRaceTimes } = await import("../functions/api/_lib/race-time-cache.js");
  const { timeTextToSeconds } = await import("../functions/api/_lib/graded-race-search.js");
  const runsByHorse = new Map();
  for (const x of results) {
    if (x.status !== "finished" || !x.horse_key) continue;
    const r = races.get(x.race_id);
    const sec = timeTextToSeconds(x.time_text);
    if (!r || sec == null || !r.track || !(r.course_type === "芝" || r.course_type === "ダート") || !(Number(r.distance) > 0)) continue;
    if (!runsByHorse.has(x.horse_key)) runsByHorse.set(x.horse_key, []);
    runsByHorse.get(x.horse_key).push({ t: r.track, ct: r.course_type, d: Number(r.distance), sec, date: String(r.race_date), rn: Number(r.race_number) || 0, cond: r.track_condition });
  }
  const ctx = { courseOf: makeCourseOf(await getRaceTimes(d1)) };
  // 偏りを測る換算は、新しく出した距離の比を使い、偏りは掛けない(ratios は pairBias を持たない Map)
  const { pairs, bias } = computeConversionTables(runsByHorse, (sec, run, dst, ratios) => convertTime(ctx, sec, run, dst, ratios));
  const saved = await api("/api/cron/conversion", { method: "POST", body: JSON.stringify({ marker, pairs, bias: Object.fromEntries(bias) }) });
  console.log(`換算の比と偏り: 結果${results.length}行・${runsByHorse.size}頭から 距離の比${saved.ratios}件・偏り${saved.bias_pairs}件(${saved.bias_tracks}場)を保存(${((Date.now() - started) / 1000).toFixed(1)}秒)`);
}

// ---- 2a. 距離の換算の比と、換算の組み合わせごとの偏り(2026-11-04。Node で計算。D1 を読めて秘密情報があるときだけ) ----
// 比率の計算(1)の採点が新しい換算を使うよう、1 より先に行う
// 新しい結果があり前回から20時間たっていれば(distanceRatiosState の stale)、結果の表を主キーの順に読み(約19.5万行)、races を1回読み(約1.5万行)、
// 距離の比(同じ競馬場の ±200m の組)と換算の組み合わせごとの偏り(_lib/distance-ratios.js の computeConversionTables)を出して
// POST /api/cron/conversion で保存する。Cloudflare 側の1歩ずつの計算(下の 2)は、保存した後は「やることが無い」になる。
// FORCE_CONVERSION=1 なら前回からの時間を問わず計算する(手で動かすとき)
// 2026-11-05〜 同じ読み取りで、馬情報検索タブの出走回数・勝利回数のトップ10も数えて POST /api/cron/horse-ranking で保存する
let conversionFailed = null;
let rankingFailed = null;
let historyFailed = null;
let racePaceFailed = null;
let pickStatsFailed = null;
let auditFailed = null;
// FORCE_AUDIT=1 は 2026-12-16〜 上の「点検だけの回」で終わる(12/14〜12/16 はここで 2a の読み取りをして点検と一緒に他も数え直していた)
// 読む行の見込み: 写しが使えれば変わったレースの分だけ(多くて数万行)、無ければ全件(約30万行)
// 2026-12-23〜 「今すぐ計算」(SKIP_DISTANCE=true)でも FORCE_PICK_STATS=1 なら入る(推奨馬比較とおすすめの買い目だけ作り直す。換算の比は doConversion で飛ばす)
if (d1 && SECRET && !DRY_RUN && (process.env.SKIP_DISTANCE !== "true" || process.env.FORCE_PICK_STATS === "1") && (await withinBudget("換算の比と偏り(2a)", snapshotUsable() ? 50000 : 400000))) {
  try {
    const { computeHorseRanking } = await import("../functions/api/_lib/horse-ranking.js");
    const { loadHorseAliasMap } = await import("../functions/api/_lib/horse-alias.js");
    const { computeCourseHistory } = await import("../functions/api/_lib/course-history.js");
    const { computeRaceAudit } = await import("../functions/api/_lib/data-audit.js");
    const { st, rankingMissing, historyMissing, savedPopularity, backfillSignals, pickStatsMissing, auditMissing } = await nightly2aNeeds();
    const doConversion = process.env.SKIP_DISTANCE !== "true" && !st.running && (st.stale || process.env.FORCE_CONVERSION === "1");
    if (st.running) {
      console.log("換算の比と偏り: Cloudflare 側の距離の比の計算の途中なので、今夜はそちらに任せる");
    } else if (!doConversion) {
      console.log(`換算の比と偏り: 計算しない(前回 ${st.computed_at}${st.newer ? "・新しい結果あり(20時間たっていない)" : "・新しい結果なし"})`);
    }
    const started = Date.now();
    let races = null, results = null, marker = 0;
    if (doConversion || rankingMissing || historyMissing || pickStatsMissing || auditMissing) {
      // races・race_results は写し(2026-12-21〜。getNightlyData。列は scripts/lib/d1-snapshot.mjs の SNAP_RACE_COLS・SNAP_RESULT_COLS)。
      // race_name・class_flags・payouts(2026-11-10)は推奨馬比較用、weather・finish_order(2026-12-12)はデータ点検用、
      // corner_positions・final_furlong_time(2026-11-07)は展開・同コースの物差し用、horse_number・jockey・sex_age・weight_carried・body_weight(2026-11-10)は
      // 推奨馬比較の採点用、win_popularity・win_odds(2026-12-07)は予想人気の式の材料と検証用
      ({ races, results } = await getNightlyData());
      marker = results.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
      // 出走回数・勝利回数のトップ10(失敗しても換算の比は続ける)
      rankingFailed = await tryStep("出走回数・勝利回数のトップ10", async () => {
        const ranking = computeHorseRanking(results, races, await loadHorseAliasMap(d1));
        await api("/api/cron/horse-ranking", { method: "POST", body: JSON.stringify({ marker, ranking }) });
        const n = (g) => `出走${g.starts.length}頭・勝利${g.wins.length}頭`;
        console.log(`出走回数・勝利回数のトップ10: 中央 ${n(ranking.jra)} / 地方 ${n(ranking.local)} を保存`);
      });
      // 展開・同コースの物差し(失敗しても換算の比は続ける)。比率の計算(1)の採点が使うので 1 より先に保存する
      let history = null;
      historyFailed = await tryStep("展開・同コースの物差し", async () => {
        history = computeCourseHistory(results, races);
        const saved = await api("/api/cron/course-history", { method: "POST", body: JSON.stringify({ marker, history }) });
        console.log(`展開・同コースの物差し: ${Object.keys(history.courses).length}コース(${(JSON.stringify(history).length / 1024).toFixed(0)}KB)を保存 ${saved.computed_at}`);
      });
      // 終わったレースのペースの境目(2027-01-02。失敗しても続ける。_lib/race-pace.js。馬情報検索タブの出走履歴の「ペース」)
      racePaceFailed = await tryStep("レースのペースの境目", async () => {
        const { computeRacePace } = await import("../functions/api/_lib/race-pace.js");
        const pace = computeRacePace(results, races);
        await api("/api/cron/race-pace", { method: "POST", body: JSON.stringify({ marker, pace }) });
        console.log(`レースのペースの境目: ${Object.keys(pace.courses).length}コース(${(JSON.stringify(pace).length / 1024).toFixed(0)}KB)を保存`);
      });
      // データ点検(2026-12-12。失敗しても続ける): 読んだ races・race_results で不足を数え、開催ごとの一覧と一緒に保存する
      auditFailed = await tryStep("データ点検", async () => {
        const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); // 日本時間
        const audit = computeRaceAudit(races, results, today);
        await api("/api/cron/data-audit", { method: "POST", body: JSON.stringify({ part: "races", data: audit }) });
        console.log(`データ点検: ${Object.entries(audit.counts).map(([k, c]) => `${k} ${c.races}`).join("・") || "不足なし"}(${(JSON.stringify(audit).length / 1024).toFixed(0)}KB)を保存`);
      });
      // 推奨馬比較タブ(2026-11-10。失敗しても換算の比は続ける): 結果を登録する直前に記録した印(race_pick_records)があるレースはその印、
      // 無いレースはそのレースより前のデータだけ・今の比率で採点し直した印で、◎〇▲☆ごとの単勝・複勝の的中と払戻を
      // 「年×競馬場×芝ダ×印の出どころ」で数えて保存する(_lib/pick-stats.js)。
      // D1 の読み取りは上の2表のほかに、記録した印(1年で約5万行)・キャッシュ・比率・重賞一覧・設定の約800行だけ(レースごとには読まない)。
      // 手元の写しで約1.5万レース・約45秒
      pickStatsFailed = await runPickStats({ races, results, marker, history, savedPopularity, backfillSignals });
    }
    if (doConversion) await runConversion({ results, races, marker, started });
  } catch (e) {
    conversionFailed = `失敗(次の晩にやり直す) ${e.message}`;
    console.error(`換算の比と偏り: ${conversionFailed}`);
  }
}

// ---- 0. 評価点の既定値と標準の比率(2026-11-05。管理画面の「自動で計算」から ADJUST_DEFAULT=true で頼まれたときだけ) ----
// 全コースの直近1年(最大600レース)を採点し(採点の kind="all")、public/pace-search.js で評価点と軸・相手の比率を選んで、
// 評価点の既定値(PUT /api/admin/pace-weights/settings)と標準の比率(PUT /api/admin/pace-weights/auto-result の kind="standard")を保存する。
// 以前は管理画面のブラウザが Cloudflare の採点の API を呼んでいたが、11/5 に CPU 時間の上限を続けて超えて止められた(15時台に43回)。
// 保存の内容は以前の admin.js の paceAdjustDefaultAuto と同じ(前年の同レースは今の既定値のまま、4つだけ置き換える)。
let adjustFailed = null;
if (process.env.ADJUST_DEFAULT === "true" && (await withinBudget("評価点の既定値の計算", 400000))) {
  try {
    if (!d1) throw new Error("CF_D1_TOKEN が要ります");
    const started = Date.now();
    const { result } = await collectAndChoose((offset) => fetchChunk("all", "all", offset));
    if (result.error || !result.adjust) throw new Error(result.error || "評価点を選べませんでした");
    const d = result.detail.adjust;
    const pick = { same_jockey: result.adjust.same_jockey, layoff: result.adjust.layoff, jra_jockey: result.adjust.jra_jockey, home_jockey: result.adjust.home_jockey };
    const s = await getPaceScoreSettings(d1, { fresh: true });
    if (!DRY_RUN) {
      await api("/api/admin/pace-weights/settings", {
        method: "PUT",
        body: JSON.stringify({
          adjust: { ...s.adjust, ...pick },
          adjust_auto: { computed_at: new Date().toISOString(), races: result.detail.races, values: pick, best: d.best, base: d.base },
        }),
      });
      await api("/api/admin/pace-weights/auto-result", { method: "PUT", body: JSON.stringify({ kind: "standard", result }) });
    }
    console.log(`評価点の既定値と標準の比率: ${result.detail.races}レースで計算${DRY_RUN ? "(DRY_RUN・保存しない)" : "・保存"}(${((Date.now() - started) / 1000).toFixed(1)}秒) ${JSON.stringify(pick)}`);
  } catch (e) {
    adjustFailed = e.message;
    console.error(`評価点の既定値と標準の比率: 失敗 ${e.message}`);
  }
}

// ---- 1. 比率 ----
const items = await loadQueue();
console.log(`比率の計算待ち ${items.length}件(採点: ${d1 ? "Node〈D1 を API で読む〉" : "採点の API"})`);
// 計算待ちがあれば写しを用意し、採点の出走馬・戦績を D1 に問い合わせない(2026-12-21。12/20 は 2a を読まなかった回が計算待ち14件を
// D1 の問い合わせで採点し約27万行)。写しが無い回は全件を読むことになる(約30万行)ので、計算待ちが多いときだけ(1件 約2万行)
if (d1 && !nightlyData && items.some((it) => !it.manual) && (snapshotUsable() || items.length >= 10) && (await withinBudget("写しの用意", snapshotUsable() ? 50000 : 400000))) {
  try {
    await getNightlyData();
  } catch (e) {
    console.error(`写し: 用意に失敗(D1 の問い合わせで採点する) ${e.message}`);
  }
}
let pending = items;
const failures = new Map();
const doneKeys = new Set(); // 計算し終えた条件(2026-11-18。打ち切りで始めなかった条件を「完了」に数えないため)
let maxItemRows = 30000; // 比率の計算1件で読む行数の見込み(この回で実際に読んだ最大。2026-12-18)
for (let round = 0; round < 2 && pending.length; round++) {
  if (round) {
    console.log(`失敗した ${pending.length}件を1分後にやり直す`);
    await sleep(60000);
  }
  const next = [];
  for (const it of pending) {
    if (!(await withinBudget(`比率の計算(${it.kind} ${it.key})`, maxItemRows))) break; // 残りは計算待ちに残る
    const rowsBefore = localRowsRead();
    try {
      console.log(await processItem(it));
      maxItemRows = Math.max(maxItemRows, localRowsRead() - rowsBefore);
      failures.delete(`${it.kind} ${it.key}`);
      doneKeys.add(`${it.kind} ${it.key}`);
    } catch (e) {
      failures.set(`${it.kind} ${it.key}`, e.message);
      console.error(`${it.kind} ${it.key}: 失敗(${round ? "計算待ちに残す" : "後でやり直す"}) ${e.message}`);
      next.push(it);
    }
  }
  pending = next;
}

// ---- 2. 距離の換算の比(秘密情報があるときだけ) ----
// 2026-11-04〜 上の 2a で保存した晩は「やることが無い」で終わる(D1 を読めないときの予備と、古い比率の作業の片付け)
let distanceFailed = null;
// SKIP_DISTANCE=true(2026-10-25): 管理画面の「今すぐ計算」から頼まれた手動実行。比率だけをすぐ計算し、距離の換算の比は夜間に任せる
// 2026-12-19〜 D1 を読める回(2a を計算できる回)は、Cloudflare 側の1歩ずつの計算を新しく始めない(途中のものだけ続ける)。
// 2a が打ち切り等で計算しなかった晩に、こちらが新しく始めて D1 を少しずつ読んでいた(7日で約100万行)。2a は 5:17 の回・次の晩に計算する。
// 途中のもの(pace_jobs の distance)が残っていると 2a が「そちらに任せる」で計算しないので、それは最後まで進める
let distanceSkip = null;
if (d1 && SECRET && !DRY_RUN && process.env.SKIP_DISTANCE !== "true") {
  try {
    const { distanceRatiosState } = await import("../functions/api/_lib/distance-ratios.js");
    const st2 = await distanceRatiosState(d1);
    if (!st2.running) distanceSkip = "Cloudflare 側の1歩ずつの計算は始めない(2a が計算する)";
  } catch (e) {
    console.error(`距離の換算の比: 状態の確認に失敗(以前どおり進める) ${e.message}`);
  }
}
if (distanceSkip) console.log(`距離の換算の比: ${distanceSkip}`);
if (SECRET && !DRY_RUN && process.env.SKIP_DISTANCE !== "true" && !distanceSkip) {
  let steps = 0;
  try {
    for (; steps < DISTANCE_STEPS_MAX; steps++) {
      if (steps % 10 === 0 && !(await withinBudget("距離の換算の比", 50000))) break; // 次の晩に続きから
      const r = await api("/api/cron/pace-step", { method: "POST" });
      if (r.idle) break;
      if (steps % 10 === 0 || /done|cleared/.test(r.did || "")) console.log(`pace-step: ${r.did}`);
    }
    console.log(`距離の換算の比: ${steps}歩`);
  } catch (e) {
    distanceFailed = `${steps}歩目で失敗(次の晩に続きから) ${e.message}`;
    console.error(`距離の換算の比: ${distanceFailed}`);
  }
}

// ---- 3. 集計画面「ランキング」タブの的中率・回収率の順位(2026-12-12。_lib/user-ranking.js) ----
// 登録者全員の購入(tickets・CSV 取込の明細)を主キーの順に読み、Node で数えて POST /api/cron/user-ranking で保存する。
// 1晩1回(前回の保存から12時間たっていれば。22:17 の回で数え、0:47・3:17 の回は何もしない)。まだ無ければ必ず数える。
// selections(2026-12-14)は騎手・馬のランキング用(読む行は同じ)
// D1 の読み取り: users(数件)+ tickets 全件 + CSV 取込のグループ・明細 全件 + 取りやめのレースを探す races 全件(約1.5万行)
//   + 払戻が未確定の購入のレースだけ races(90件ずつ)。1晩で数万〜十万行程度(上限 500万行/日)
let userRankingFailed = null;
if (d1 && SECRET && !DRY_RUN && (await withinBudget("ランキング", 300000))) {
  try {
    const { loadUserRanking } = await import("../functions/api/_lib/user-ranking.js");
    const saved = await loadUserRanking(d1).catch(() => null);
    const ageH = saved?.computed_at ? (Date.now() - Date.parse(saved.computed_at)) / 3600000 : Infinity;
    if (ageH < 12 && process.env.FORCE_USER_RANKING !== "1") {
      console.log(`ランキング: 計算しない(前回 ${saved.computed_at})`);
    } else {
      const r = await computeAndSaveUserRanking();
      if (r.auditError) auditFailed = r.auditError;
      if (r.summaryError) userRankingFailed = `総括 ${r.summaryError}`;
    }
  } catch (e) {
    userRankingFailed = `失敗(次の回にやり直す) ${e.message}`;
    console.error(`ランキング: ${userRankingFailed}`);
  }
}

// ランキングを数えて保存する本体(2026-12-25 ユーザー要望「すぐに再計算する導線」で 3. から関数に切り出し。ランキングだけの回〈RANKING_ONLY〉と 3. で共用)。
// 同じ読み取りでデータ点検の「払戻が未確定の購入」も数える。戻り値 { auditError }(購入の点検が失敗したときの文。ランキングは保存済み)
// おすすめの買い目の「実際の購入の回収率」(2026-12-29)。管理画面で選んだ利用者(既定 aitestuser)の購入を、レースの今の目印・自信度の組ごとに数えて保存する。
// D1 の読み取り: 設定1行+その利用者が買ったレースの race_signals(主キーで90件ずつ。今は約1,600行)
async function computeAndSaveAdviceActual(users, tickets, cancelled) {
  const { computeAdviceActual, ACTUAL_USERS_KEY, DEFAULT_ACTUAL_USERS } = await import("../functions/api/_lib/bet-advice-actual.js");
  const row = await d1.prepare("SELECT value FROM app_settings WHERE key = ?").bind(ACTUAL_USERS_KEY).first();
  let names = DEFAULT_ACTUAL_USERS;
  try { const v = JSON.parse(row?.value || "null"); if (Array.isArray(v?.usernames)) names = v.usernames; } catch { /* 既定のまま */ }
  const nameSet = new Set(names.map((s) => String(s).trim()));
  const userIds = new Set(users.filter((u) => nameSet.has(String(u.username).trim())).map((u) => Number(u.id)));
  const raceIds = [...new Set(tickets.filter((t) => userIds.has(Number(t.user_id)) && t.race_id != null && t.payout != null).map((t) => Number(t.race_id)))];
  const signals = new Map();
  for (let i = 0; i < raceIds.length; i += 90) {
    const ids = raceIds.slice(i, i + 90); // 90件ずつ(100バインド上限)
    const { results } = await d1.prepare(`SELECT race_id, signals, conf FROM race_signals WHERE race_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
    for (const r of results || []) signals.set(Number(r.race_id), r);
  }
  const { races, cells } = computeAdviceActual({ tickets, userIds, signalOf: (id) => signals.get(id), cancelled });
  await api("/api/cron/bet-advice-actual", { method: "POST", body: JSON.stringify({ actual: { users: [...nameSet], races, cells } }) });
  const top = Object.entries(cells).map(([k, c]) => [k, c.n, Math.round((c.p / c.a) * 1000) / 10]).sort((x, y) => y[2] - x[2]);
  console.log(`おすすめの買い目の実際の回収率: ${[...nameSet].join("・")}(${userIds.size}人)の ${races}レース・${Object.keys(cells).length}組を保存。90%以上 ${top.filter((x) => x[2] >= 90).map((x) => `${x[0]} ${x[2]}%(${x[1]}R)`).join("、") || "なし"}`);
}

async function computeAndSaveUserRanking() {
  const { computeUserRanking, raceInfoOf } = await import("../functions/api/_lib/user-ranking.js");
  let auditError = null;
  const pageAll = readAllById;
  const users = await pageAll("SELECT id, username FROM users");
  // 購入・CSV 取込(2026-12-29〜 暗号にした写し〈scripts/lib/ticket-snapshot.mjs〉から。「利用者×月」の版数が変わった月だけ D1 から読む。
  // 以前は毎回全件〈1晩 約6万行〉。写しが使えないときは全件を読む)
  const td = await loadTicketData({
    file: TICKET_SNAPSHOT_FILE,
    secret: SECRET,
    readVersions: async () => (await d1.prepare("SELECT user_id, ym, version FROM user_month_versions").all()).results || [],
    readAll: (sql) => pageAll(sql),
    query: async (sql, binds) => (await d1.prepare(sql).bind(...binds).all()).results || [],
  });
  let ticketSaved = "保存しない";
  if (td.save) { try { ticketSaved = `保存 ${(td.save() / 1024 / 1024).toFixed(1)}MB`; } catch (e) { ticketSaved = `保存に失敗 ${e.message}`; } }
  console.log(`購入の写し: ${td.mode === "delta" ? `変わった月 ${td.changed} だけ読んだ` : `全件を読んだ(${td.reason})`}・購入 ${td.tickets.length}・取込の明細 ${td.items.length}・${ticketSaved}`);
  const tickets = td.tickets;
  const groups = new Map(td.groups.map((g) => [g.id, g]));
  const imported = [];
  for (const it of td.items) {
    const g = groups.get(it.group_id);
    if (g) imported.push({ user_id: g.user_id, race_id: g.race_id, race_date: g.race_date, track: g.track, race_number: g.race_number, bet_type: it.bet_type, amount: it.amount, payout: it.payout, selections: it.selections });
  }
  // 取りやめのレース: 写しを用意した回はそこから(D1 を読まない)
  const cancelledOf = (payouts) => { try { return Number(JSON.parse(payouts || "null")?.race_cancelled) === 1; } catch { return false; } }; // json_extract と同じ(true は 1)
  const cancelled = nightlyData
    ? new Set([...nightlyData.races.values()].filter((r) => cancelledOf(r.payouts)).map((r) => Number(r.id)))
    : new Set((await pageAll("SELECT id, json_extract(payouts, '$.race_cancelled') AS c FROM races", 5000)).filter((r) => Number(r.c) === 1).map((r) => Number(r.id)));
  // 払戻が未確定の購入のレースだけ、結果(着順か払戻レート)が出ているかを見る(90件ずつ。100バインド上限)
  const pendingIds = [...new Set(tickets.filter((t) => t.payout == null && t.race_id != null).map((t) => Number(t.race_id)))];
  const raceRows = [];
  for (let i = 0; i < pendingIds.length; i += 90) {
    const ids = pendingIds.slice(i, i + 90);
    const { results } = await d1.prepare(`SELECT id, race_date, track, race_number, finish_order, payouts FROM races WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
    raceRows.push(...results);
  }
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); // 日本時間
  const ranking = computeUserRanking({ users, tickets, imported, raceInfo: raceInfoOf(raceRows), cancelled, today });
  await api("/api/cron/user-ranking", { method: "POST", body: JSON.stringify({ ranking }) });
  const n = (p) => ranking.periods[p].length;
  // データ点検の「払戻が未確定の購入」(2026-12-12)も同じ読み取りで数える(失敗してもランキングは保存済み)
  try {
    const { computeTicketAudit } = await import("../functions/api/_lib/data-audit.js");
    const ta = computeTicketAudit(tickets, raceRows);
    await api("/api/cron/data-audit", { method: "POST", body: JSON.stringify({ part: "tickets", data: ta }) });
    console.log(`データ点検(購入): 払戻が未確定のまま ${ta.counts.pending_payout?.races || 0}レース`);
  } catch (e) {
    auditError = `購入の点検 失敗 ${e.message}`;
    console.error(`データ点検: ${auditError}`);
  }
  console.log(`ランキング: 購入 ${tickets.length}件・CSV 取込 ${imported.length}件から 通算${n("all")}人・今年${n("year")}人・今月${n("month")}人 を保存`);
  // 集計画面「個人成績」の「総括」(2026-12-29。_lib/user-summary.js。docs/design/stats-rules.md「総括」)も同じ購入から数える(失敗してもランキングは保存済み)
  let summaryError = null;
  try {
    summaryError = await computeAndSaveUserSummaries(tickets, imported, cancelled, today);
  } catch (e) {
    summaryError = e.message;
  }
  if (summaryError) console.error(`総括: 失敗 ${summaryError}`);
  // おすすめの買い目の「実際の購入の回収率」(2026-12-29。_lib/bet-advice-actual.js。「推」「非推奨」を決める)も同じ購入から数える(失敗しても他は保存済み)
  try {
    await computeAndSaveAdviceActual(users, tickets, cancelled);
  } catch (e) {
    console.error(`おすすめの買い目の実際の回収率: 失敗 ${e.message}`);
  }
  return { auditError, summaryError };
}

// 総括の本体。買ったレースの結果(人気・着順・払戻レート)は写し(nightlyData)から。写しが無い回(ランキングだけの回)は、
// 買ったレースだけを id で読む(90件ずつ。100バインド上限。races と race_results を買ったレースの数だけ。数千〜数万行)。
// ◎との比較(2026-12-29)のため、結果登録の直前の推奨馬の印(race_pick_records。主キー)も買ったレースだけ 90件ずつ読む(買ったレースの数まで。数千行)
async function computeAndSaveUserSummaries(tickets, imported, cancelled, today) {
  const { computeUserSummaries, buildSummaryRaceInfo } = await import("../functions/api/_lib/user-summary.js");
  const { loadGradedRaceMap } = await import("../functions/api/_lib/race-classification.js");
  const ids = [...new Set([...tickets, ...imported].filter((t) => t.payout != null && t.race_id != null).map((t) => Number(t.race_id)))];
  const idSet = new Set(ids);
  let races, results;
  if (nightlyData) {
    races = new Map(ids.filter((id) => nightlyData.races.has(id)).map((id) => [id, nightlyData.races.get(id)]));
    results = nightlyData.results.filter((x) => idSet.has(Number(x.race_id)));
  } else {
    races = new Map();
    results = [];
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const q = part.map(() => "?").join(",");
      const r1 = await d1.prepare(`SELECT id, race_date, track, race_name, class_flags, course_type, distance, payouts FROM races WHERE id IN (${q})`).bind(...part).all();
      for (const r of r1.results || []) races.set(Number(r.id), r);
      const r2 = await d1.prepare(`SELECT race_id, horse_number, status, finish_position, win_popularity, win_odds FROM race_results WHERE race_id IN (${q})`).bind(...part).all();
      results.push(...(r2.results || []));
    }
  }
  const picks = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await d1.prepare(`SELECT race_id, marks FROM race_pick_records WHERE race_id IN (${part.map(() => "?").join(",")})`).bind(...part).all();
    for (const x of r.results || []) { try { picks.set(Number(x.race_id), JSON.parse(x.marks)); } catch { /* 壊れた行は使わない */ } }
  }
  const info = buildSummaryRaceInfo(races, results, await loadGradedRaceMap(d1), picks);
  const map = computeUserSummaries({ tickets, imported, info, cancelled, today });
  const summaries = [...map].map(([user_id, summary]) => ({ user_id, summary }));
  await api("/api/cron/user-summary", { method: "POST", body: JSON.stringify({ summaries }) });
  console.log(`総括: ${summaries.length}人を保存(買ったレース ${ids.length}・${nightlyData ? "写しから" : "D1 から読んだ"})`);
  return null;
}

// ---- まとめ ----
if (d1) console.log(`D1 の読み取り: ${d1.stats().rowsRead}行(${d1.stats().queries}回)`);
if (budgetStopped) console.log(`打ち切り: ${budgetStopped}`);
console.log(`まとめ: 比率 ${doneKeys.size}/${items.length}件 完了${failures.size ? ` / 失敗 ${failures.size}件` : ""}${items.length - doneKeys.size - failures.size > 0 ? ` / 次の回へ ${items.length - doneKeys.size - failures.size}件` : ""}${distanceFailed ? " / 距離の換算の比 失敗" : ""}${conversionFailed ? " / 換算の比と偏り 失敗" : ""}${rankingFailed ? " / 出走回数・勝利回数のトップ10 失敗" : ""}${historyFailed ? " / 展開・同コースの物差し 失敗" : ""}${pickStatsFailed ? " / 推奨馬比較 失敗" : ""}${adjustFailed ? " / 評価点の既定値 失敗" : ""}${userRankingFailed ? " / ランキング 失敗" : ""}${auditFailed ? " / データ点検 失敗" : ""}`);
for (const [k, msg] of failures) console.log(`  残り: ${k} … ${msg}`);
if (failures.size || distanceFailed || conversionFailed || rankingFailed || historyFailed || racePaceFailed || pickStatsFailed || adjustFailed || userRankingFailed || auditFailed) process.exit(1);
