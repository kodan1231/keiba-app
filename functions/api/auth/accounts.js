import {
  readSavedAccounts, savedAccountsCookie, sessionCookieOf, verifySessionToken, isAdminUsername,
  readJsonBody, jsonError,
} from "../_shared.js";
import { appRoleOf } from "../_lib/app-role.js";

// ユーザーの切り替え(2026-12-23。docs/design/auth-multiuser.md「ユーザーの切り替え」)。
// その端末で覚えているユーザー(HttpOnly の Cookie kbacc)の一覧・切り替え・一覧から外す。D1 は読まない。
// ログインしていなくても使える(ログイン画面の一覧のため。_middleware.js の公開の API)。
// 管理者用アプリでは管理者のユーザーだけを扱う

async function accountsOf(context) {
  const { request, env } = context;
  const list = await readSavedAccounts(request.headers.get("Cookie"), env.APP_PASSWORD);
  if (appRoleOf(new URL(request.url), env) !== "admin") return list;
  return list.filter((a) => isAdminUsername(env, a.username));
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.APP_PASSWORD) return jsonError("サーバー側にAPP_PASSWORDが設定されていません", 500);
  const list = await accountsOf(context);
  const current = await verifySessionToken(request.headers.get("Cookie"), env.APP_PASSWORD);
  return Response.json({
    accounts: list.map((a) => ({ username: a.username, current: Boolean(current && current.userId === a.userId) })),
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.APP_PASSWORD) return jsonError("サーバー側にAPP_PASSWORDが設定されていません", 500);
  const { data, error } = await readJsonBody(request);
  if (error) return error;
  const username = String(data.username || "").trim();
  const action = data.action;
  if (!username || (action !== "switch" && action !== "forget")) return jsonError("指定が正しくありません", 400);

  const headers = new Headers({ "Content-Type": "application/json" });
  if (action === "switch") {
    const target = (await accountsOf(context)).find((a) => a.username === username);
    if (!target) return jsonError("このユーザーは覚えていないか、期限が切れています。パスワードで入り直してください", 404);
    headers.append("Set-Cookie", sessionCookieOf(target.token, target.exp));
    return new Response(JSON.stringify({ ok: true, username: target.username }), { headers });
  }
  // forget: 一覧から外す(今のセッションはそのまま。管理者用アプリでも、外すのは名前の合うものだけ)
  const all = await readSavedAccounts(request.headers.get("Cookie"), env.APP_PASSWORD);
  headers.append("Set-Cookie", savedAccountsCookie(all.filter((a) => a.username !== username)));
  return new Response(JSON.stringify({ ok: true }), { headers });
}
