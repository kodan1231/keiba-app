// 最終操作日時(2026-12-25。functions/api/_lib/auth.js の touchUserActivity)。10分に1回までしか書きに行かない
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { touchUserActivity } from "../functions/api/_lib/auth.js";

// node:sqlite を D1 の prepare().bind().run() の形に包む
function d1Of(db) {
  return { prepare: (sql) => ({ bind: (...a) => ({ run: async () => db.prepare(sql).run(...a) }) }) };
}

test("touchUserActivity: 最初は書き、同じ実行環境で10分以内は書きに行かない", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, last_active_at TEXT)");
  db.exec("INSERT INTO users (id) VALUES (901), (902)");
  const d1 = d1Of(db);
  const t0 = 1_000_000_000_000;
  assert.equal(await touchUserActivity(d1, 901, t0), true);
  assert.ok(db.prepare("SELECT last_active_at FROM users WHERE id = 901").get().last_active_at);
  assert.equal(await touchUserActivity(d1, 901, t0 + 5 * 60 * 1000), false);
  assert.equal(await touchUserActivity(d1, 902, t0 + 5 * 60 * 1000), true); // 別の人は別に数える
  assert.equal(await touchUserActivity(d1, 901, t0 + 11 * 60 * 1000), true);
  // SQL の条件: 前の記録から10分たっていなければ書き換えない
  db.exec("UPDATE users SET last_active_at = '2000-01-01 00:00:00' WHERE id = 902");
  assert.equal(await touchUserActivity(d1, 902, t0 + 20 * 60 * 1000), true);
  assert.notEqual(db.prepare("SELECT last_active_at FROM users WHERE id = 902").get().last_active_at, "2000-01-01 00:00:00");
});

test("touchUserActivity: 列が無くても例外を投げない。ユーザーが無ければ何もしない", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY)");
  assert.equal(await touchUserActivity(d1Of(db), 903, 2_000_000_000_000), false);
  assert.equal(await touchUserActivity(d1Of(db), null), false);
  assert.equal(await touchUserActivity(null, 904), false);
});
