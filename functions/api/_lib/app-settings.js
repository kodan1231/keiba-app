// 設定表 app_settings(key → JSON 1行)の読み書きの共通処理(2026-12-23 リファクタリング。以前は約10ファイルに同じ形の SQL があった)。
// 夜間の計算の結果(推奨馬比較・自信度・予想人気・買い目の表・ランキング・データ点検等)を1行で保存し、主キーで1行だけ読む。
// D1: 読みは主キーで1行、書きは1行(以前と同じ)。使い回し(memoized)は呼び出し側で行う

const UPSERT_SQL = `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;

// 1行読んで JSON を解く。無い・解けなければ null
export async function readSetting(db, key) {
  const row = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(key).first();
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

// value をそのまま JSON にして保存する。now: updated_at(省略時は今)
export async function writeSetting(db, key, value, now = new Date().toISOString()) {
  await db.prepare(UPSERT_SQL).bind(key, JSON.stringify(value), now).run();
  return { updated_at: now };
}

// 計算結果の保存: 先頭に computed_at(今)を付けて保存し、{ computed_at } を返す
export async function saveComputedSetting(db, key, payload) {
  const now = new Date().toISOString();
  await writeSetting(db, key, { computed_at: now, ...payload }, now);
  return { computed_at: now };
}
