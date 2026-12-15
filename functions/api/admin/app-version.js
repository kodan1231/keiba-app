import { requireAdmin, jsonError } from "../_shared.js";

// 管理者向け: 今の版(2026-12-16 ユーザー要望。docs/design/ops.md「今の版の確認」)。
//   GET /api/admin/app-version → { ok, commit: { sha, date, message, url }, runs: [{ name, status, conclusion, completed_at }] }
// GitHub の main の最新のコミットと、Cloudflare がそのコミットに付ける「Cloudflare Pages: <プロジェクト>」を返す。
// 最初はブラウザから GitHub を直接読んでいたが、iPhone で応答が返らず「読み込み中…」のままになったため、サーバー経由にした(2026-12-16)。
// 秘密情報 GITHUB_DISPATCH_TOKEN(夜間の計算の手動実行と同じ)があれば使う(無ければログインなし。IP ごとに1時間60回まで)。
// D1 は使わない。GitHub への問い合わせは2回。同じ実行環境で15秒使い回す(続けて押しても GitHub の回数を使わない)。
const REPO = "kodan1231/keiba-app";
const MEMO_MS = 15 * 1000;
const TIMEOUT_MS = 8000;
let memo = null; // { at, body }

async function gh(env, path) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
      signal: ctrl.signal,
      headers: {
        ...(env.GITHUB_DISPATCH_TOKEN ? { Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}` } : {}),
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "keiba-admin",
      },
    });
    if (res.status === 403 || res.status === 429) throw new Error("GitHub への問い合わせが多すぎます。しばらくしてからもう一度押してください");
    if (!res.ok) throw new Error(`GitHub から読めませんでした(HTTP ${res.status})`);
    return await res.json();
  } catch (e) {
    if (e?.name === "AbortError") throw new Error("GitHub から応答がありません");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;
  const fresh = new URL(context.request.url).searchParams.get("fresh") === "1";
  if (!fresh && memo && Date.now() - memo.at < MEMO_MS) return Response.json(memo.body);
  try {
    const commits = await gh(context.env, "/commits?sha=main&per_page=1");
    const c = Array.isArray(commits) ? commits[0] : null;
    if (!c?.sha) return jsonError("コミットが見つかりません", 502);
    const checks = await gh(context.env, `/commits/${c.sha}/check-runs?per_page=50`);
    const runs = (checks?.check_runs || [])
      .filter((r) => String(r.name || "").startsWith("Cloudflare Pages: "))
      .map((r) => ({ name: r.name, status: r.status, conclusion: r.conclusion, completed_at: r.completed_at }));
    const body = {
      ok: true,
      commit: { sha: c.sha, date: c.commit?.committer?.date || null, message: String(c.commit?.message || "").split("\n")[0], url: c.html_url || null },
      runs,
    };
    memo = { at: Date.now(), body };
    return Response.json(body);
  } catch (e) {
    return jsonError(e?.message || String(e), 502);
  }
}
