import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readSetting, writeSetting, saveComputedSetting } from "../functions/api/_lib/app-settings.js";
import { parseJsonSafe } from "../functions/api/_lib/http.js";

// D1 の prepare().bind().first()/run() だけを node:sqlite でまねる
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)");
  return {
    prepare(sql) {
      const st = db.prepare(sql);
      return { bind: (...a) => ({ first: async () => st.get(...a) ?? null, run: async () => st.run(...a) }) };
    },
  };
}

test("app-settings: 保存して読む・上書き・無い・壊れた JSON(2026-12-23 リファクタリング)", async () => {
  const db = fakeD1();
  assert.equal(await readSetting(db, "x"), null);
  const { computed_at } = await saveComputedSetting(db, "x", { a: 1 });
  assert.deepEqual(await readSetting(db, "x"), { computed_at, a: 1 });
  await writeSetting(db, "x", { b: 2 });
  assert.deepEqual(await readSetting(db, "x"), { b: 2 });
  await db.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)").bind("bad", "{", "").run();
  assert.equal(await readSetting(db, "bad"), null);
});

test("parseJsonSafe: 空・壊れた・文字列でない", () => {
  assert.deepEqual(parseJsonSafe("[1]", []), [1]);
  assert.deepEqual(parseJsonSafe("", []), []);
  assert.deepEqual(parseJsonSafe(null, []), []);
  assert.deepEqual(parseJsonSafe("{", []), []);
  assert.equal(parseJsonSafe("{"), null);
  const o = { a: 1 };
  assert.equal(parseJsonSafe(o, null), o);
});
