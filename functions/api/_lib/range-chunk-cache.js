// races の id の範囲ごとに分けて持つ事前計算キャッシュの共通処理(2026-10-08追加)。
// レース一覧用の軽いキャッシュ(races_index_cache)・集計用の小さいキャッシュ(race_lineup_cache)・勝ちタイムの
// キャッシュ(race_time_cache)・馬名ごとのレース数のキャッシュ(horse_names_cache)で使う。
// 仕様・経緯は docs/design/data-model.md「キャッシュを範囲ごとに作り直す」「変わったレースだけ差し替える」。
//
// 背景: 以前はレースや結果を1件でも変えるとキャッシュが丸ごと消え、次に使われたときに全レース・
// 全結果(race_results 約5万行)を読み直していた。レースの編集・取込が多い日に作り直しが数十回起き、
// 2026-10-08 に D1 の1日の読み取り上限の92%に達した。
//
// 仕組み:
//   - 1行(chunk_index)= races.id が [chunk_index*RANGE_SIZE, (chunk_index+1)*RANGE_SIZE) のレース分。
//     1行に入るのは最大 RANGE_SIZE レース分なので、1行の大きさは数十〜数百KBに収まり、D1 の
//     1行2MBの上限には届かない(念のため CHUNK_MAX_BYTES を超える行は保存しない)。
//   - 読むときは全行を読み、足りない範囲(消えた行・まだ無い範囲)だけを DB から読み直して保存する(best-effort)。
//   - payload は {"v":2, ...}。v が無い行(以前の、バイト数で区切っていた形式)があれば全部作り直す。
//     中身の形を変えた表は、呼び出し側で version を上げる(2026-10-12〜。その表だけ全部作り直す)。
//
// 変わったレースだけ差し替える(2026-10-16。@STEP: cache_dirty):
//   以前は DB トリガーが「変わったレースの範囲の行」を消し、次に読んだときにその範囲(200レース分)を作り直していた。
//   開催日は取り込みのたびに一番新しい範囲が消え、4つのキャッシュの作り直しで1回あたり合わせて約2万行を読んでいた
//   (直近3日でレース一覧のキャッシュ約75万行・馬名のキャッシュ約80万行)。
//   今はトリガーが cache_dirty に「どのキャッシュの、どのレースが変わったか」を控えるだけにし、読むときに
//   そのレースだけを読み直して、範囲の行の中のそのレースの分を差し替える(patch。1レースで数十行の読み取り)。
//   - 控えの取り出し: 読む前に、その表の控えに「処理中(claimed=1)」の印を付けて番号を受け取る。
//     処理中に同じレースがまた変わると、トリガーが印を0に戻す(処理が終わっても消えず、次回もう一度差し替える)。
//     差し替えを保存するときに、印が1のままの控えだけを消す(同じ batch の中。保存が失敗すれば控えも残る)。
//   - 差し替えは「読んだときの行(updated_at)」が今も同じときだけ保存する(別の実行環境が先に差し替えていたら保存せず、
//     控えも残して次回やり直す)。
//   - 差し替えの仕組みが無い表と、変わったレースが MAX_PATCH_RACES を超えたときは、その範囲を作り直す。
//     ただし minRebuildMs を渡した表は、それより新しい行は作り直さず、少し古い内容のまま使う(作り直しを1回にまとめる)。
//     (2026-11-02〜 horse_names_cache もレースごとの形にして差し替える。以前は差し替えが無く、取り込みのたびに範囲を作り直していた)
//   - 控えの表が無い(マイグレーション前)ときは、以前と同じく「トリガーが消した範囲を作り直す」だけで正しく動く。

export const RANGE_SIZE = 200;
const CHUNK_MAX_BYTES = 1_500_000;
const PAYLOAD_VERSION = 2;
// 足りない範囲がこれより多いときは、範囲を指定せず全件を読む(IN/BETWEEN の条件が長くなりすぎないように)
const MAX_RANGES_PER_QUERY = 20;
// 1回の読み込みで差し替えるレースの数の上限。これより多い(一括補正の直後など)ときは、その範囲ごと作り直す
const MAX_PATCH_RACES = 300;
// 差し替えで1回の問い合わせに渡すレースIDの数(D1 の1クエリ100バインド上限の内側)
const PATCH_IDS_PER_QUERY = 90;

// 保存に失敗したときの予備(2026-10-08)。D1 の書き込み上限・一時的な不調等でキャッシュを保存できないと、
// 画面を開くたびに同じ範囲を作り直し、読み取りが膨らんで読み取り上限まで超える(2026-09-12 の races_cache 障害と
// 同じ構図)。保存できなかった範囲は、作り直した内容をこの実行環境のメモリに FALLBACK_TTL_MS だけ持ち、
// その間は作り直さずに使う(その間にデータが変わっても反映が最大この時間遅れる)。
const FALLBACK_TTL_MS = 5 * 60 * 1000;
const fallback = new Map(); // table -> Map<chunk_index, { at, payload }>

function fallbackGet(table, i) {
  const f = fallback.get(table)?.get(i);
  return f && Date.now() - f.at < FALLBACK_TTL_MS ? f.payload : null;
}
function fallbackPut(table, entries) {
  if (!fallback.has(table)) fallback.set(table, new Map());
  const m = fallback.get(table);
  const at = Date.now();
  for (const [i, payload] of entries) m.set(i, { at, payload });
}

export function rangeIndexOf(id) {
  return Math.floor(Number(id) / RANGE_SIZE);
}

// 足りない範囲 → SQL の条件。null は「全件」。
// 戻り値: { sql: "(col BETWEEN ? AND ?) OR ...", binds: [...] }(連続する範囲はまとめる。バインド数は最大 2×20=40)
// { ids: [...] } を渡すと、そのレースだけの条件(col IN (...))。ids は PATCH_IDS_PER_QUERY(90)件以下で渡すこと(2026-10-16)
export function rangeCondition(column, indices) {
  if (!indices) return null;
  if (!Array.isArray(indices) && Array.isArray(indices.ids)) {
    return { sql: `${column} IN (${indices.ids.map(() => "?").join(",")})`, binds: indices.ids };
  }
  const sorted = [...indices].sort((a, b) => a - b);
  const spans = [];
  for (const i of sorted) {
    const last = spans[spans.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else spans.push([i, i]);
  }
  return {
    sql: spans.map(() => `(${column} BETWEEN ? AND ?)`).join(" OR "),
    binds: spans.flatMap(([a, b]) => [a * RANGE_SIZE, (b + 1) * RANGE_SIZE - 1]),
  };
}

// 範囲の行の版(updated_at)。保存した時刻+乱数(差し替えの保存で「読んだときと同じ行か」を比べるため)
function newToken() {
  return `${new Date().toISOString()}#${Math.random().toString(36).slice(2, 10)}`;
}
function tokenTime(token) {
  const t = Date.parse(String(token || "").split("#")[0]);
  return Number.isFinite(t) ? t : 0;
}

// 控えに処理中の印を付けて、変わったレースの番号を受け取る。控えの表が無ければ null。
// 印を付けるのはまだ印の無い控えだけ(書き込みを増やさないため)。前回の処理が途中で終わった控え(印が1のまま)も一緒に受け取る。
// 同じ batch(1つのトランザクション)で印付けと読み取りをするので、その間に増えた控えも取りこぼさない
async function claimDirty(db, table) {
  try {
    const res = await db.batch([
      db.prepare("UPDATE cache_dirty SET claimed = 1 WHERE tbl = ? AND claimed = 0").bind(table),
      db.prepare("SELECT race_id FROM cache_dirty WHERE tbl = ?").bind(table),
    ]);
    return (res?.[1]?.results || []).map((r) => Number(r.race_id)).filter((n) => Number.isInteger(n));
  } catch {
    // 書き込めない(読み取り専用のトークンで読む夜間の計算〈scripts/pace-nightly.mjs。2026-10-18〉等)ときは、印を付けずに控えだけ読み、
    // 差し替えはメモリの中だけで行う(保存・控えの削除は失敗して握りつぶされる)。表が無いときは null
    try {
      const { results } = await db.prepare("SELECT race_id FROM cache_dirty WHERE tbl = ?").bind(table).all();
      return (results || []).map((r) => Number(r.race_id)).filter((n) => Number.isInteger(n));
    } catch {
      return null;
    }
  }
}

// 処理し終えた控え(印が1のまま=処理中に変わっていないもの)を消す文。ids は90件ずつ。
// guard を渡すと「その範囲の行が今保存した版のときだけ」消す(差し替えの保存が別の実行環境に負けたら控えを残す)
function clearDirtyStatements(db, table, ids, guard = null) {
  const stmts = [];
  for (let k = 0; k < ids.length; k += PATCH_IDS_PER_QUERY) {
    const part = ids.slice(k, k + PATCH_IDS_PER_QUERY);
    const ph = part.map(() => "?").join(",");
    if (guard) {
      stmts.push(db.prepare(
        `DELETE FROM cache_dirty WHERE tbl = ? AND claimed = 1 AND race_id IN (${ph})
           AND EXISTS (SELECT 1 FROM ${table} WHERE chunk_index = ? AND updated_at = ?)`
      ).bind(table, ...part, guard.chunk, guard.token));
    } else {
      stmts.push(db.prepare(`DELETE FROM cache_dirty WHERE tbl = ? AND claimed = 1 AND race_id IN (${ph})`).bind(table, ...part));
    }
  }
  return stmts;
}

// table: キャッシュの表名。build(db, indices|null|{ids}) → Map<chunk_index, payloadオブジェクト(v は付けなくてよい)>。
// indices が null のときは全範囲を作る(build は存在するレースの範囲だけ返せばよい。空の範囲はここで補う)。
// { ids } のときはそのレースだけを読んで、レースのある範囲だけ返す(patch を使う表だけ)。
// version: payload の版数(省略時 PAYLOAD_VERSION)。中身の形を変えたら上げると、その表だけ全部作り直す。
// patch(payload, idSet, partial): 範囲の payload から idSet のレースを除き、partial(build(db,{ids}) のその範囲の分。
//   無ければ null = レースが消えた)を足した新しい payload を返す(payload は書き換えず新しく作る)。無い表はその範囲を作り直す。
// minRebuildMs: 控えのある範囲を差し替えずに作り直すとき(patch が無い・変わったレースが多すぎる)、作り直すのは行の保存から
//   この時間が過ぎてから(既定0=すぐ)。
// 戻り値: 範囲の番号順の payload オブジェクトの配列。
// 読み込んで解析した範囲の行の使い回し(2026-11-18)。table -> Map<chunk_index, { token, version, payload }>。
// 以前は読むたびに全範囲の行の中身(レース一覧で約150万文字・集計用で約440万文字)を D1 から受け取って JSON を解析しており、
// 1回あたり30〜40ミリ秒かかっていた(7日でレース一覧3,510回・107秒、集計用1,030回・43秒)。
// 今は先に各行の版(updated_at)だけを読み、前回と同じ版の行はこの実行環境で解析済みのものを使い、版が変わった行の中身だけを読む。
// 行の中身は版(updated_at)が同じなら同じ(保存のたびに新しい版を付ける)ので、古い中身を使うことはない。読み取りの行数は変わらない。
// payload は書き換えないこと(差し替えの関数は新しいオブジェクトを返す)
const parsedChunks = new Map();
function parsedOf(table) {
  if (!parsedChunks.has(table)) parsedChunks.set(table, new Map());
  return parsedChunks.get(table);
}
function rememberParsed(table, entries, token, version) {
  const m = parsedOf(table);
  for (const [i, payload] of entries) m.set(i, { token, version, payload });
}

// 範囲の行を読む。版が前回と同じ行は解析済みのものを使い、違う行だけ中身を読む。表が読めなければ null
async function readChunkRows(db, table, version) {
  let heads;
  try {
    heads = (await db.prepare(`SELECT chunk_index, updated_at FROM ${table}`).all()).results || [];
  } catch (e) {
    console.error(`${table}: read failed (ignored)`, e); // 表が無い等。作り直した結果をそのまま使う
    return null;
  }
  const memo = parsedOf(table);
  const rows = [];
  const need = [];
  for (const h of heads) {
    const m = memo.get(h.chunk_index);
    if (m && m.token != null && m.token === h.updated_at && m.version === version) rows.push({ chunk_index: h.chunk_index, updated_at: h.updated_at, parsed: m.payload });
    else need.push(h.chunk_index);
  }
  // 中身を読む行の番号は IN に渡す(範囲の数は races 1.5万件で約80。90件ずつ)
  for (let k = 0; k < need.length; k += PATCH_IDS_PER_QUERY) {
    const part = need.slice(k, k + PATCH_IDS_PER_QUERY);
    const { results } = await db
      .prepare(`SELECT chunk_index, payload, updated_at FROM ${table} WHERE chunk_index IN (${part.map(() => "?").join(",")})`)
      .bind(...part)
      .all();
    for (const r of results || []) {
      let p = null;
      try { p = JSON.parse(r.payload); } catch { /* 壊れた行は作り直す */ }
      rows.push({ chunk_index: r.chunk_index, updated_at: r.updated_at, parsed: p });
      if (p && p.v === version && r.updated_at != null) memo.set(r.chunk_index, { token: r.updated_at, version, payload: p });
    }
  }
  return { results: rows };
}

// incremental(2026-12-17): 変わったレースが MAX_PATCH_RACES を超えても範囲・全件を作り直さず、1回に MAX_PATCH_RACES 件までの範囲を
// 差し替え、残りは少し古い内容のまま使って次の読み込みで続きを差し替える(控えは残るので取りこぼさない)。patch を持つ表だけ。
// 12/16 は過去の取り込み直しが多く、馬名ごとのレース数(horse_names_cache)の全件の作り直しが7回・約180万行で、D1 の読み取り上限を超えた
// 同じ実行環境で、読み込んだ結果を RECENT_TTL_MS だけ使い回す(2026-12-21)。同時に来たリクエスト(1つの画面が API を続けて呼ぶ等)は
// 1回の読み込みを待ち合わせる。以前は呼ぶたびに控えの印付け・各行の版(レース一覧で約106行)・MAX(id) を読んでいた(1日 約4万行)。
// 保存の直後でも、別のリクエストが3秒以内に読んだ結果を返すことがある(3秒たてば読み直す)。失敗した読み込みは使い回さない
const RECENT_TTL_MS = 3000;
const recentLoadsByDb = new WeakMap(); // db -> Map<`${table}|${version}`, { at, promise }>(テストのように DB が違えば分ける)
export function loadRangeChunks(db, table, build, opts = {}) {
  if (!recentLoadsByDb.has(db)) recentLoadsByDb.set(db, new Map());
  const recentLoads = recentLoadsByDb.get(db);
  const key = `${table}|${opts.version ?? PAYLOAD_VERSION}`;
  const hit = recentLoads.get(key);
  if (hit && Date.now() - hit.at < RECENT_TTL_MS) return hit.promise.then((out) => out.slice());
  const promise = loadRangeChunksFresh(db, table, build, opts);
  recentLoads.set(key, { at: Date.now(), promise });
  promise.catch(() => { if (recentLoads.get(key)?.promise === promise) recentLoads.delete(key); });
  return promise.then((out) => out.slice());
}

// ---- 大きな作り直し(2026-12-28 障害の対策。docs/design/ops.md「範囲キャッシュの作り直し」) ----
// 2026-12-28 に集計用キャッシュの版を上げた後、全範囲(123行)を1回の問い合わせで作り直そうとして途中で失敗し(処理時間・D1 の時間切れ)、
// 何も保存されないまま次の読み込みでまたやり直すことを1時間に36回繰り返し(同時に来たリクエストもそれぞれ始めた)、
// D1 の1日の読み取り上限(500万行)を超えた。そのため:
// - 作り直しは REBUILD_GROUP 範囲ずつ読み、読んだ分をすぐ保存する(途中で止まっても保存した範囲から続く。合計は1回分の作り直しを超えない)
// - 足りない範囲が多い作り直しは、DB の印(app_settings の rebuild_lease:<表>。期限 REBUILD_LEASE_MS)を取れた1か所だけが行う。
//   取れなかったリクエスト(ほかが作り直し中・保存できない夜間の計算と手元の診断)は、staleOk の表なら古い版の中身をそのまま使う
//   (集計用キャッシュは組の後ろに項目を足すだけなので古い版でも読める)。staleOk でない表・古い中身の無い範囲は今までどおり作る
const REBUILD_GROUP = 20; // 1回に読む範囲(200レースずつ。20範囲で4,000レース)
const REBUILD_LEASE_MS = 90 * 1000;
const LEASE_MIN_RANGES = MAX_RANGES_PER_QUERY; // これより多く足りないときだけ印を取る
const STALE_REBUILD_MAX = REBUILD_GROUP * 2; // staleOk の表で1回のリクエストが作り直す範囲の上限(残りは古い版を使い、次のリクエストが続ける)
async function acquireRebuildLease(db, table) {
  const now = Date.now();
  try {
    const res = await db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE CAST(app_settings.value AS INTEGER) < ?`
      )
      .bind(`rebuild_lease:${table}`, String(now + REBUILD_LEASE_MS), new Date(now).toISOString(), now)
      .run();
    return Boolean(res?.meta?.changes);
  } catch {
    return false; // 書けない(読み取り専用の鍵・上限)
  }
}
async function releaseRebuildLease(db, table) {
  try { await db.prepare("UPDATE app_settings SET value = '0' WHERE key = ?").bind(`rebuild_lease:${table}`).run(); } catch { /* 期限で切れる */ }
}

async function loadRangeChunksFresh(db, table, build, { version = PAYLOAD_VERSION, patch = null, minRebuildMs = 0, incremental = false, staleOk = false } = {}) {
  const dirtyIds = await claimDirty(db, table);
  const [cacheRes, maxRes] = await Promise.all([
    readChunkRows(db, table, version),
    db.prepare("SELECT MAX(id) AS m FROM races").first(),
  ]);
  const maxIndex = maxRes && maxRes.m !== null && maxRes.m !== undefined ? rangeIndexOf(maxRes.m) : -1;

  const have = new Map();
  const tokens = new Map(); // chunk_index -> updated_at(読んだときの版)
  const stale = new Map(); // 版の違う行(staleOk の表で、作り直せないときに代わりに使う)
  for (const r of cacheRes?.results || []) {
    const p = r.parsed;
    if (r.chunk_index > maxIndex) continue;
    // 版の違う行は足りない範囲として作り直す(2026-12-28〜 範囲ごと。以前は1行でも違えば表を丸ごと消して全範囲を1回で作り直した)
    if (!p || p.v !== version) { if (p) stale.set(r.chunk_index, p); continue; }
    have.set(r.chunk_index, p);
    tokens.set(r.chunk_index, r.updated_at);
  }

  // 変わったレースを範囲ごとに分ける(行が無い範囲のレースは、下の作り直しで一緒に新しくなる)
  const dirtyByChunk = new Map(); // chunk_index -> [race_id]
  for (const id of dirtyIds || []) {
    const ci = rangeIndexOf(id);
    if (!dirtyByChunk.has(ci)) dirtyByChunk.set(ci, []);
    dirtyByChunk.get(ci).push(id);
  }
  const patchChunks = []; // 差し替える範囲
  const rebuildChunks = new Set(); // 行はあるが作り直す範囲
  const dirtyInHave = [...dirtyByChunk.keys()].filter((ci) => have.has(ci));
  const dirtyRaceCount = dirtyInHave.reduce((s, ci) => s + dirtyByChunk.get(ci).length, 0);
  let patchBudget = MAX_PATCH_RACES;
  for (const ci of dirtyInHave) {
    if (patch && dirtyRaceCount <= MAX_PATCH_RACES) patchChunks.push(ci);
    else if (patch && incremental) {
      // 予算に収まる範囲だけ差し替える(1つの範囲は最大200レースなので、最初の範囲は必ず収まる)。残りは次の読み込みへ
      const n = dirtyByChunk.get(ci).length;
      if (n <= patchBudget) { patchChunks.push(ci); patchBudget -= n; }
    } else if (minRebuildMs > 0 && Date.now() - tokenTime(tokens.get(ci)) < minRebuildMs) continue; // 少し古いまま使う
    else rebuildChunks.add(ci);
  }

  // 保存できずにメモリに持っている範囲があれば、作り直さずにそれを使う
  for (let i = 0; i <= maxIndex; i++) {
    if (have.has(i)) continue;
    const f = fallbackGet(table, i);
    if (f) have.set(i, f);
  }
  const missing = [];
  for (let i = 0; i <= maxIndex; i++) if (!have.has(i) || rebuildChunks.has(i)) missing.push(i);

  // 足りない範囲が多いときは、印を取れた1か所だけが作り直す。取れなければ(staleOk の表で)古い版の中身を使う
  let toBuild = missing;
  let leased = false;
  if (missing.length > LEASE_MIN_RANGES) {
    leased = await acquireRebuildLease(db, table);
    if (staleOk) {
      // 印が取れなければ古い中身の無い範囲だけ、取れても STALE_REBUILD_MAX 範囲まで作り、残りは古い版を使う
      const noStale = missing.filter((i) => !stale.has(i));
      const withStale = missing.filter((i) => stale.has(i));
      const take = leased ? withStale.slice(0, Math.max(0, STALE_REBUILD_MAX - noStale.length)) : [];
      toBuild = [...noStale, ...take].sort((a, b) => a - b);
      const rest = withStale.slice(take.length);
      for (const i of rest) have.set(i, stale.get(i));
      if (rest.length) console.warn(`${table}: using ${rest.length} stale ranges (${leased ? "rebuilding in steps" : "rebuild by another worker or read-only"})`);
    }
  }
  try {
    // 末尾のレースが消えて範囲が減った場合の残りを消す(作り直しのたびに。失敗しても次回また消す)
    if (toBuild.length) {
      try { await db.prepare(`DELETE FROM ${table} WHERE chunk_index > ?`).bind(maxIndex).run(); } catch { /* 読み取り専用など */ }
    }
    for (let g = 0; g < toBuild.length; g += REBUILD_GROUP) {
      const group = toBuild.slice(g, g + REBUILD_GROUP);
      const built = await build(db, group);
      const token = newToken();
      const stmts = [];
      const builtEntries = [];
      const clearedIds = [];
      const savedEntries = [];
      for (const i of group) {
        const p = { v: version, ...(built.get(i) || {}) };
        have.set(i, p);
        builtEntries.push([i, p]);
        const text = JSON.stringify(p);
        if (text.length * 3 > CHUNK_MAX_BYTES) {
          console.error(`${table}: chunk ${i} too large, not saved`);
          continue;
        }
        stmts.push(db.prepare(`INSERT OR REPLACE INTO ${table} (chunk_index, payload, updated_at) VALUES (?, ?, ?)`).bind(i, text, token));
        savedEntries.push([i, p]);
        clearedIds.push(...(dirtyByChunk.get(i) || []));
      }
      // 作り直した範囲の控えは、作り直しの読み取りより前に処理中の印を付けているので、印が1のままなら消してよい
      if (dirtyIds) stmts.push(...clearDirtyStatements(db, table, clearedIds));
      // 読んだ分をすぐ保存する(1回に積む文は「範囲の数(最大 REBUILD_GROUP)+控えの文」。100件ずつ送る)
      try {
        for (let k = 0; k < stmts.length; k += 100) await db.batch(stmts.slice(k, k + 100));
        rememberParsed(table, savedEntries, token, version); // 保存できた行は次回その版のまま使い回す(2026-11-18)
        if (!cacheRes) fallbackPut(table, builtEntries); // 表が読めなかった(無い等)ときも次回の作り直しを避ける
      } catch (e) {
        console.error(`${table}: failed to persist (ignored)`, e);
        fallbackPut(table, builtEntries);
      }
    }
  } finally {
    if (leased) await releaseRebuildLease(db, table);
  }

  // 末尾のレースが消えて範囲ごと無くなったレースの控えは、差し替える先が無いので消す
  const orphanIds = (dirtyIds || []).filter((id) => rangeIndexOf(id) > maxIndex);
  if (orphanIds.length) {
    try { await db.batch(clearDirtyStatements(db, table, orphanIds)); } catch { /* 次回また消す */ }
  }

  if (patchChunks.length) {
    try {
      await applyPatches(db, table, build, patch, version, have, tokens, patchChunks, dirtyByChunk);
    } catch (e) {
      // 差し替えに失敗しても控えは残る(次回やり直す)。今回は読んだときの内容を返す
      console.error(`${table}: patch failed (ignored)`, e);
    }
  }

  const out = [];
  for (let i = 0; i <= maxIndex; i++) if (have.has(i)) out.push(have.get(i));
  return out;
}

// loadRangeChunks の戻り値の「中身の署名」(2026-11-18)。同じ実行環境で、範囲の行がどれも前回と同じオブジェクト
// (=同じ版を使い回した)なら同じ文字列になる。中身が変わった範囲は新しいオブジェクトになるので署名も変わる。
// 呼び出し側で、並べ替え・JSON 化などの後処理の結果を使い回すために使う
const chunkIds = new WeakMap();
let nextChunkId = 1;
export function chunksSignature(chunks) {
  return chunks.map((c) => {
    if (!chunkIds.has(c)) chunkIds.set(c, nextChunkId++);
    return chunkIds.get(c);
  }).join(".");
}

// 変わったレースだけを読み直して、範囲の行の中のそのレースの分を差し替える(2026-10-16)
async function applyPatches(db, table, build, patch, version, have, tokens, patchChunks, dirtyByChunk) {
  const ids = patchChunks.flatMap((ci) => dirtyByChunk.get(ci));
  const partial = new Map(); // chunk_index -> payload(そのレースたちの分)
  for (let k = 0; k < ids.length; k += PATCH_IDS_PER_QUERY) {
    const built = await build(db, { ids: ids.slice(k, k + PATCH_IDS_PER_QUERY) });
    for (const [ci, p] of built) {
      // 同じ範囲が2回に分かれたときは、後の分を前の分へ足す(差し替えの関数で足し合わせる)
      partial.set(ci, partial.has(ci) ? patch(partial.get(ci), new Set(), p) : p);
    }
  }
  for (const ci of patchChunks) {
    const raceIds = dirtyByChunk.get(ci);
    const next = { ...patch(have.get(ci), new Set(raceIds), partial.get(ci) || null), v: version };
    const text = JSON.stringify(next);
    if (text.length * 3 > CHUNK_MAX_BYTES) {
      console.error(`${table}: chunk ${ci} too large after patch, not saved`);
      continue;
    }
    const token = newToken();
    const stmts = [
      db.prepare(`UPDATE ${table} SET payload = ?, updated_at = ? WHERE chunk_index = ? AND updated_at IS ?`)
        .bind(text, token, ci, tokens.get(ci) ?? null),
      ...clearDirtyStatements(db, table, raceIds, { chunk: ci, token }),
    ];
    // 別の実行環境が先に差し替えていた(保存されなかった)ときも、保存に失敗した(読み取り専用。2026-10-18)ときも、
    // 今回の結果には差し替えた内容を返す(控えは残り次回やり直す)
    have.set(ci, next);
    try {
      const res = await db.batch(stmts);
      if (!res?.[0]?.meta?.changes) console.warn(`${table}: chunk ${ci} changed concurrently; will retry`);
      else rememberParsed(table, [[ci, next]], token, version); // 保存できた版を使い回す(2026-11-18)
    } catch (e) {
      // 読み取り専用のトークン(夜間の計算 scripts/lib/d1-rest.mjs。D1 7500 権限なし)では毎回失敗するが、結果は正しく控えも残るので出さない(2026-12-18)
      if (!/\b7500\b|permission/i.test(String(e?.message || e))) console.warn(`${table}: chunk ${ci} patched in memory only (${e?.message || e})`);
    }
  }
}

// patch の共通版: payload.r が [id, ...] の行の配列の表(races_index_cache・race_time_cache)
export function patchRowsById(payload, idSet, partial) {
  const rows = (payload?.r || []).filter((row) => !idSet.has(row[0]));
  for (const row of partial?.r || []) rows.push(row);
  rows.sort((a, b) => a[0] - b[0]);
  return { ...payload, r: rows };
}
