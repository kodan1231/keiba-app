// 夜間の計算(scripts/pace-nightly.mjs)が使う races・race_results の写し(2026-12-21。docs/design/ops.md「夜間の計算の写し」)。
// 以前は回ごとに D1 から全件(race_results 約28万行+races 約2万行)を読み直していた(点検・2a・採点の3か所。1日 約60万〜90万行)。
// 今は前の回の写しを GitHub Actions のキャッシュ(.github/workflows/pace-nightly.yml)から持ち帰り、前回から変わったレースだけ D1 から読んで差し替える。
//
// 変わったレース: 表 cache_dirty の tbl='nightly_snapshot' の行(DB トリガー trg_nsnap_*。@STEP: nightly_snapshot_dirty)。
// 夜間の D1 のトークンは読み取り専用なので、印の付け替えはアプリの POST /api/cron/snapshot-dirty で行う:
//   { release: 前の写しの token, claim: 今回の token } → 前の写しに入れた行(claimed = 前の token)を消し、残りの行に今回の token を付けて返す。
//   読んでいる間に変わったレースはトリガーが claimed を 0 に戻すので、次の回にもう一度読む。
//   この回の写しを保存できなかったときは、次の回が前の写しを持ち帰り、今回の token の行もまとめて読み直す(取りこぼさない)。
// 全件を読むとき: 写しが無い・形が違う・全件を読んでから7日を超えた・変わったレースが多い・控えの API が使えない(マイグレーション前を含む)。
// 控えの API が使えないときは写しを保存しない(変わったレースが分からないため)。
// 写しにはレースと全着順(公開されている競走の情報)だけを入れる。購入・ユーザーの情報は入れない(公開リポジトリのキャッシュのため)。
// 購入は別の写し(scripts/lib/ticket-snapshot.mjs。2026-12-29〜)に暗号にして入れる。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const SNAPSHOT_VERSION = 1;
export const SNAP_RACE_COLS = ["id", "race_date", "race_number", "track", "course_type", "distance", "track_condition", "weather", "finish_order", "race_name", "class_flags", "payouts"];
export const SNAP_RESULT_COLS = ["id", "horse_key", "horse_name", "race_id", "status", "finish_position", "time_text", "corner_positions", "final_furlong_time", "horse_number", "jockey", "sex_age", "weight_carried", "body_weight", "body_weight_change", "win_popularity", "win_odds"];
export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
// 変わったレースがこれより多ければ全件を読む(1レース約14行。5000レースで約7万行。一括補正の後など)
export const DELTA_MAX_RACES = 5000;
const SIG = `${SNAPSHOT_VERSION}|${SNAP_RACE_COLS.join(",")}|${SNAP_RESULT_COLS.join(",")}`;

const toRow = (cols, o) => cols.map((c) => o[c] ?? null);
const fromRow = (cols, a) => Object.fromEntries(cols.map((c, i) => [c, a[i]]));
const byId = (a, b) => Number(a.id) - Number(b.id);

// 写しのファイルを読む。使えなければ { snap: null, reason }
export function readSnapshotFile(file, now = Date.now()) {
  let j;
  try {
    j = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  } catch (e) {
    return { snap: null, reason: e.code === "ENOENT" ? "写しが無い" : `写しを読めない(${e.message})` };
  }
  if (j?.sig !== SIG || !Array.isArray(j.races) || !Array.isArray(j.results) || !Number.isFinite(j.token)) return { snap: null, reason: "写しの形が違う" };
  if (!(now - Date.parse(j.full_at) < SNAPSHOT_MAX_AGE_MS)) return { snap: null, reason: "全件を読んでから7日を超えた" };
  return { snap: j, reason: null };
}

export function buildSnapshot({ races, results, token, fullAt, now = Date.now() }) {
  return {
    sig: SIG, token, full_at: fullAt, saved_at: new Date(now).toISOString(),
    races: [...races.values()].map((r) => toRow(SNAP_RACE_COLS, r)),
    results: results.map((x) => toRow(SNAP_RESULT_COLS, x)),
  };
}

export function writeSnapshotFile(file, snap) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const buf = zlib.gzipSync(JSON.stringify(snap));
  fs.writeFileSync(file, buf);
  return buf.length;
}

// 写しに、変わったレース(changedIds)を D1 から読み直した行で差し替える。消えたレース(読み直して無かった)は写しからも消える。
// 戻り値は全件を読んだときと同じ形(races: id → 行 の Map〈id の順〉、results: 行の配列〈id の順〉)
export function applyDelta(snap, changedIds, fetchedRaces, fetchedResults) {
  const ids = new Set(changedIds.map(Number));
  const raceRows = snap.races.map((a) => fromRow(SNAP_RACE_COLS, a)).filter((r) => !ids.has(Number(r.id)));
  raceRows.push(...fetchedRaces);
  raceRows.sort(byId);
  const results = snap.results.map((a) => fromRow(SNAP_RESULT_COLS, a)).filter((x) => !ids.has(Number(x.race_id)));
  results.push(...fetchedResults);
  results.sort(byId);
  return { races: new Map(raceRows.map((r) => [Number(r.id), r])), results };
}

// 夜間の計算の races・race_results を用意する。
//   claimDirty(body) → { ready, race_ids }(POST /api/cron/snapshot-dirty。失敗は throw)
//   readTable(table, cols, page) → 全行(主キーの順。全件を読むとき)
//   readByIds(sql〈?IDS を含む〉, ids) → 行(IN の ? は90個ずつに分けて読む)
// 戻り値: { races, results, mode: "full" | "delta", changed, reason, save() | null }
export async function loadNightlyData({ file, claimDirty, readTable, readByIds, now = Date.now(), log = console.log }) {
  const { snap, reason } = readSnapshotFile(file, now);
  const token = now;
  let claim = null;
  try {
    claim = await claimDirty({ release: snap ? snap.token : null, claim: token });
  } catch (e) {
    log(`写し: 変わったレースの控えを取れない(全件を読み、写しは保存しない) ${e.message}`);
  }
  const ready = claim?.ready === true && Array.isArray(claim.race_ids);
  if (claim && !ready) log("写し: 変わったレースの控えがまだ使えない(マイグレーション前。全件を読み、写しは保存しない)");
  const ids = ready ? claim.race_ids.map(Number).filter(Number.isInteger) : [];
  let races, results, mode, why = null;
  if (snap && ready && ids.length <= DELTA_MAX_RACES) {
    const fr = ids.length ? await readByIds(`SELECT ${SNAP_RACE_COLS.join(", ")} FROM races WHERE id IN (?IDS)`, ids) : [];
    const fx = ids.length ? await readByIds(`SELECT ${SNAP_RESULT_COLS.join(", ")} FROM race_results WHERE race_id IN (?IDS)`, ids) : [];
    ({ races, results } = applyDelta(snap, ids, fr, fx));
    mode = "delta";
  } else {
    why = !snap ? reason : !ready ? "控えが使えない" : `変わったレースが ${ids.length} 件と多い`;
    const raceRows = await readTable("races", SNAP_RACE_COLS.join(", "), 1000);
    races = new Map(raceRows.map((r) => [Number(r.id), r]));
    results = await readTable("race_results", SNAP_RESULT_COLS.join(", "), 5000);
    mode = "full";
  }
  const fullAt = mode === "full" ? new Date(now).toISOString() : snap.full_at;
  const save = ready ? () => writeSnapshotFile(file, buildSnapshot({ races, results, token, fullAt, now })) : null;
  return { races, results, mode, changed: ids.length, reason: why, save };
}
