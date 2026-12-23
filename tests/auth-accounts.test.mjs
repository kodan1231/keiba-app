import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createSessionToken, verifySessionToken, readSavedAccounts, addSavedAccountCookie, savedAccountsCookie, MAX_SAVED_ACCOUNTS,
} from "../functions/api/_lib/auth.js";

// ユーザーの切り替え(2026-12-23)。覚えたユーザーの Cookie kbacc の読み書き
const env = { APP_PASSWORD: "test-secret" };
const cookieValue = (setCookie) => setCookie.split(";")[0]; // "kbacc=..." の部分

test("ログインしたユーザーを新しい順に覚え、同じユーザーは1つにまとめる", async () => {
  const a = await createSessionToken(env, { userId: 1, username: "alice" });
  const b = await createSessionToken(env, { userId: 2, username: "bob" });
  let c = cookieValue(await addSavedAccountCookie("", env.APP_PASSWORD, a.token));
  c = cookieValue(await addSavedAccountCookie(c, env.APP_PASSWORD, b.token));
  c = cookieValue(await addSavedAccountCookie(`session=x; ${c}`, env.APP_PASSWORD, a.token));
  const list = await readSavedAccounts(`session=x; ${c}`, env.APP_PASSWORD);
  assert.deepEqual(list.map((x) => x.username), ["alice", "bob"]);
  assert.equal(list[0].token, a.token);
});

test("署名の違うもの・期限切れは読まない。覚えるのは最大5人", async () => {
  const good = await createSessionToken(env, { userId: 1, username: "alice" });
  const other = await createSessionToken({ APP_PASSWORD: "other" }, { userId: 9, username: "mallory" });
  const list = await readSavedAccounts(`kbacc=${other.token}~${good.token}~broken`, env.APP_PASSWORD);
  assert.deepEqual(list.map((x) => x.username), ["alice"]);

  let c = "";
  for (let i = 1; i <= MAX_SAVED_ACCOUNTS + 2; i++) {
    const t = await createSessionToken(env, { userId: i, username: `u${i}` });
    c = cookieValue(await addSavedAccountCookie(c, env.APP_PASSWORD, t.token));
  }
  const saved = await readSavedAccounts(c, env.APP_PASSWORD);
  assert.equal(saved.length, MAX_SAVED_ACCOUNTS);
  assert.equal(saved[0].username, `u${MAX_SAVED_ACCOUNTS + 2}`);
  assert.match(savedAccountsCookie([]), /Max-Age=0/);
});

test("セッションの読み取りは kbacc の中身を拾わない", async () => {
  const t = await createSessionToken(env, { userId: 3, username: "carol" });
  assert.equal(await verifySessionToken(`kbacc=${t.token}`, env.APP_PASSWORD), null);
  assert.deepEqual(await verifySessionToken(`kbacc=x; session=${t.token}`, env.APP_PASSWORD), { userId: 3, username: "carol" });
});
