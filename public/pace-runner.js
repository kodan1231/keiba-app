// 総合推奨馬の比率の計算待ちを、このブラウザで処理する(2026-10-14追加。管理者のみ。仕様は docs/design/screens.md「比率の計算」)。
// 使う場面: 管理画面「重賞・予想」タブの「計算待ちを今すぐ計算」・各行の「今すぐ計算」(admin.js)。
//          (以前は出馬表を取り込んだ直後にも裏で動かしていたが、2026-10-18 にやめた)
// 夜間の計算(2026-10-18〜 GitHub Actions の scripts/pace-nightly.mjs。以前は workers/pace-cron)と同じ規則: 手で保存した比率は計算せず(2026-10-18: 「前の自動計算から7日未満」で外すのはやめた)
// 計算待ちから外す。それ以外は採点を数レースずつ受け取り(/api/admin/pace-backtest)、public/pace-search.js で比率を選んで
// 保存し(/api/admin/pace-weights/auto-result)、外す。途中で画面を閉じた分は計算待ちに残り、夜間に続きを行う。2026-10-18 から使うのは管理画面の「今すぐ計算」だけ(取り込み直後の自動の計算はやめた)。
// 2026-10-25〜 「今すぐ計算」はまず GitHub Actions に頼み(runPaceViaGithub)、頼めない・動き出さないときだけこのブラウザで計算する。
// 普通の <script> として読み込む(関数をグローバルに置く)。計算部分だけ import() で ES モジュールを読む。

let paceRunnerBusy = false;

// 採点(GET /api/admin/pace-backtest)を1回受け取る。サーバーの1回の処理が無料枠のCPU時間を超えると 503 等になるため、
// 失敗したら1回で採点するレース数を減らして(6 → 3 → 1 → 1)少し待ってやり直す(2026-10-14)。入力の誤り(4xx)はやり直さない。
// 管理画面(admin.js)の「今すぐ計算」「評価点の既定値の自動で計算」からも使う。
const PACE_FETCH_LIMITS = [6, 3, 1, 1];
async function paceFetchBacktestChunk(kind, key, offset) {
  let lastError = null;
  for (let i = 0; i < PACE_FETCH_LIMITS.length; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1000 * i));
    try {
      const res = await authedFetch(`/api/admin/pace-backtest?kind=${encodeURIComponent(kind)}&key=${encodeURIComponent(key)}&offset=${offset}&limit=${PACE_FETCH_LIMITS[i]}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok) return data;
      lastError = new Error(data.error || `HTTP ${res.status}`);
      if (res.status < 500) throw lastError;
    } catch (e) {
      lastError = e;
      if (e && /^HTTP 4|が不正|見つかりません/.test(e.message)) throw e;
    }
  }
  throw new Error(`採点を受け取れませんでした(${PACE_FETCH_LIMITS.length}回やり直しました。${lastError?.message || ""})`);
}

// 計算待ち1件を計算して保存する。戻り値: { ok, message }(採点できる過去のレースが無いときも ok: true〈外してよい〉)
async function paceRunnerComputeOne(kind, key, onProgress = () => {}) {
  const { collectAndChoose } = await import("./pace-search.js");
  const { result, info } = await collectAndChoose((offset) => paceFetchBacktestChunk(kind, key, offset), onProgress);
  const label = info?.label || key;
  if (result.error) return { ok: true, message: `${label}: ${result.error}` };
  const res = await authedFetch("/api/admin/pace-weights/auto-result", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, key, result }),
  });
  const d = result.detail;
  return res.ok
    ? { ok: true, message: `${label}: 計算して保存しました(${d.races}レース: 軸の3着以内${d.best.show}・1着${d.best.win}回 / 軸+相手に1着馬${d.partner.best.win}回)` }
    : { ok: false, message: `${label}: 保存できませんでした` };
}

// 「今すぐ計算」を GitHub Actions で動かす(2026-10-25。docs/design/screens.md「今すぐ計算を GitHub Actions で」)。
// ブラウザで計算すると採点の API が Cloudflare の CPU 時間の上限を超えて止められるため(10/23 に140回)、夜間と同じ計算を GitHub に頼む。
// item: { kind, key }(その1件を計算待ちに入れてから頼む)か null(計算待ちをそのまま)。onStatus(text) で進み具合を知らせる。
// 戻り値: { via: "github", ok, conclusion, url, remaining } か、ブラウザでの計算に切り替えるとき { via: "fallback", reason }
// (トークンが無い・頼めない・1分たっても動き出さない・30分で終わらない)。頼めたが API が失敗したときは { via: "error", message }
const PACE_GITHUB_POLL_MS = 5000;
const PACE_GITHUB_START_WAIT_MS = 60 * 1000;
const PACE_GITHUB_MAX_MS = 30 * 60 * 1000;
// opts.progress(2026-12-16): "audit" ならデータ点検の途中経過も読み、onStatus の2つ目の引数(状況の応答)で渡す
async function runPaceViaGithub(item, onStatus = () => {}, opts = {}) {
  onStatus("GitHub に計算を頼んでいます…");
  const res = await authedFetch("/api/admin/pace-dispatch", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(item || {}),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) return { via: "error", message: d.error || `HTTP ${res.status}` };
  if (!d.dispatched) return { via: "fallback", reason: d.reason || "GitHub に頼めませんでした" };
  const t0 = Date.now();
  let started = false;
  let merged = false; // 自分の実行が順番待ちの間に次の実行に押し出されて取り消された(2026-11-27)
  let waitFrom = t0; // 「動き出さない」を数え始めた時刻(前の計算が動いている間は数えない)
  while (Date.now() - t0 < PACE_GITHUB_MAX_MS) {
    await new Promise((r) => setTimeout(r, PACE_GITHUB_POLL_MS));
    let s = null;
    try {
      const r = await authedFetch(`/api/admin/pace-dispatch?since=${encodeURIComponent(d.since)}${opts.progress ? `&progress=${encodeURIComponent(opts.progress)}` : ""}`);
      s = r.ok ? await r.json() : null;
    } catch { /* 次の回にまた見る */ }
    const run = s?.run;
    // 取り消された(cancelled)のは失敗ではない(2026-11-27): 同じ計算は同時に1つ+順番待ち1つまでで、続けて頼むと順番待ちの古い方が
    // GitHub に取り消される。計算待ちは残っている実行がまとめて計算するので、それが終わるまで待つ。
    // 以前はこれを失敗とみなしてブラウザで計算し(採点の API が出走馬の全戦績を何度も読む)、11/21 の夜に約90万行を余分に読んだ
    if (run?.status === "completed" && run.conclusion === "cancelled" && !started) merged = true;
    if (merged) {
      if (s && !s.active) return { via: "github", ok: !s.remaining, conclusion: s.remaining ? "merged_remaining" : "success", url: run?.html_url, remaining: s.remaining };
      onStatus(`GitHub の別の計算にまとめました。終わるのを待っています…(計算待ち 残り${s?.remaining ?? "?"}件・${Math.round((Date.now() - t0) / 1000)}秒)`);
      continue;
    }
    if (run?.status === "completed") {
      return { via: "github", ok: run.conclusion === "success", conclusion: run.conclusion, url: run.html_url, remaining: s.remaining };
    }
    if (run?.status === "in_progress") started = true;
    const secs = Math.round((Date.now() - t0) / 1000);
    // 前の計算(定時実行・前の手動実行)が動いている間は、自分の実行は順番待ち。ブラウザに切り替えずに待つ(2026-10-25)
    const waitingPrev = !started && s?.busy;
    if (waitingPrev) waitFrom = Date.now();
    onStatus(started ? `GitHub で計算中…(計算待ち 残り${s?.remaining ?? "?"}件・${secs}秒)`
      : waitingPrev ? `GitHub で前の計算が終わるのを待っています…(計算待ち 残り${s?.remaining ?? "?"}件・${secs}秒)`
      : `GitHub の準備中…(${secs}秒)`, { ...(s || {}), started, waitingPrev, secs });
    if (!started && Date.now() - waitFrom > PACE_GITHUB_START_WAIT_MS) {
      return { via: "fallback", reason: "GitHub が1分たっても動き出しませんでした" };
    }
  }
  return { via: "fallback", reason: "GitHub の計算が30分で終わりませんでした" };
}

// GitHub で計算できなかったとき、ブラウザで計算するかを聞く(2026-11-27)。ブラウザでの計算は採点の API(Cloudflare)が数レースごとに
// 出走馬の全戦績を読み直すため、D1 の読み取りが GitHub の何倍にもなる(11/21 の夜に約90万行)。以前は聞かずに切り替えていた
function paceConfirmBrowserFallback(why) {
  return confirm(`${why}。\nこのブラウザで計算しますか?\n(D1 の読み取りが多くなります。急がなければ「キャンセル」で、夜間の計算に任せられます)`);
}

// 計算待ちを全部処理する。onStatus(text) で進み具合を知らせる。戻り値: { done, skipped, failed, total }
async function runPaceQueueInBrowser(onStatus = () => {}) {
  if (paceRunnerBusy) return { done: 0, skipped: 0, failed: 0, total: 0, busy: true };
  paceRunnerBusy = true;
  let done = 0, skipped = 0, failed = 0, total = 0;
  try {
    const res = await authedFetch("/api/admin/pace-queue");
    if (!res.ok) return { done, skipped, failed, total };
    const items = (await res.json()).items || [];
    total = items.length;
    for (const [i, it] of items.entries()) {
      onStatus(`推奨馬の比率を計算中…(${i + 1}/${total})`);
      try {
        if (!it.manual) {
          const r = await paceRunnerComputeOne(it.kind, it.key);
          if (!r.ok) { failed++; continue; }
          done++;
        } else {
          skipped++;
        }
        await authedFetch(`/api/admin/pace-queue?kind=${encodeURIComponent(it.kind)}&key=${encodeURIComponent(it.key)}`, { method: "DELETE" });
      } catch {
        failed++;
      }
    }
  } finally {
    paceRunnerBusy = false;
  }
  return { done, skipped, failed, total };
}
