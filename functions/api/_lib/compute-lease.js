// 重い計算を1か所だけでする印(2026-12-29。@STEP: compute_leases。表 compute_leases)。
// 同じものを別の実行環境で同時に頼まれたとき、印を取れた1か所だけが計算し、ほかは結果が保存されるのを短く待って使う。
// 範囲キャッシュの作り直しの印(_lib/range-chunk-cache.js の rebuild_lease)と同じ考え方で、こちらはレースごとなど数の多いもの用
// (app_settings に1件ずつ行を残さないよう、終わったら行を消す)。
// 返り値: "ok"(取れた。終わったら releaseComputeLease)・"busy"(ほかが計算中)・"error"(表が無い・書けない。今までどおり自分で計算する)
export async function tryComputeLease(db, name, ms) {
  const now = Date.now();
  try {
    const res = await db
      .prepare(
        `INSERT INTO compute_leases (name, until) VALUES (?, ?)
         ON CONFLICT(name) DO UPDATE SET until = excluded.until WHERE compute_leases.until < ?`
      )
      .bind(name, now + ms, now)
      .run();
    return res?.meta?.changes ? "ok" : "busy";
  } catch {
    return "error";
  }
}
export async function releaseComputeLease(db, name) {
  try { await db.prepare("DELETE FROM compute_leases WHERE name = ?").bind(name).run(); } catch { /* 期限で切れる */ }
}
// ほかの計算の終わりを待つ。check() が値を返したらそれを、待ちきれなければ null を返す
export async function waitForComputed(check, { tries = 8, intervalMs = 500 } = {}) {
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const v = await check();
    if (v != null) return v;
  }
  return null;
}
