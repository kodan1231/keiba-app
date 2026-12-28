import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { tryComputeLease, releaseComputeLease, waitForComputed } from "../functions/api/_lib/compute-lease.js";
import { memoizedKeyed } from "../functions/api/_lib/memo-cache.js";

// 重い計算を1か所だけでする印(2026-12-29。_lib/compute-lease.js)と、使い回しの計算中の共有(_lib/memo-cache.js)
function fakeD1(withTable = true) {
  const db = new DatabaseSync(":memory:");
  if (withTable) db.exec(fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const D1 = {
    prepare(sql) {
      const mk = (a) => ({
        first: async () => db.prepare(sql).get(...a) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...a) }),
        run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: Number(r.changes) } }; },
      });
      return { bind: (...a) => mk(a), ...mk([]) };
    },
  };
  return { db, D1 };
}

test("印: 1か所だけ取れ、ほかは busy。消せばまた取れる。期限切れは取り直せる", async () => {
  const { db, D1 } = fakeD1();
  assert.equal(await tryComputeLease(D1, "factors:1", 30000), "ok");
  assert.equal(await tryComputeLease(D1, "factors:1", 30000), "busy");
  assert.equal(await tryComputeLease(D1, "factors:2", 30000), "ok");
  await releaseComputeLease(D1, "factors:1");
  assert.equal(await tryComputeLease(D1, "factors:1", 30000), "ok");
  db.prepare("UPDATE compute_leases SET until = 0 WHERE name = 'factors:2'").run();
  assert.equal(await tryComputeLease(D1, "factors:2", 30000), "ok");
});

test("印: 表が無いときは error(呼び出し側は自分で計算する)", async () => {
  const { D1 } = fakeD1(false);
  assert.equal(await tryComputeLease(D1, "factors:1", 30000), "error");
});

test("待つ: 値が出たらそれを、出なければ null", async () => {
  let n = 0;
  assert.equal(await waitForComputed(async () => (++n >= 2 ? "body" : null), { tries: 3, intervalMs: 1 }), "body");
  assert.equal(await waitForComputed(async () => null, { tries: 2, intervalMs: 1 }), null);
});

test("使い回し: 同じ名前を同時に頼むと計算は1回。失敗したら次はまた計算する", async () => {
  let calls = 0;
  const loader = () => new Promise((r) => setTimeout(() => r(++calls), 5));
  const [a, b] = await Promise.all([memoizedKeyed("t:inflight", loader, 60000), memoizedKeyed("t:inflight", loader, 60000)]);
  assert.equal(calls, 1);
  assert.equal(a, 1);
  assert.equal(b, 1);
  await assert.rejects(memoizedKeyed("t:fail", async () => { throw new Error("x"); }, 60000));
  assert.equal(await memoizedKeyed("t:fail", async () => "ok", 60000), "ok");
});
