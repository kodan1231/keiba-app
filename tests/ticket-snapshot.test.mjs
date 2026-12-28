import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTicketData, encryptSnapshot, decryptSnapshot, monthOf } from "../scripts/lib/ticket-snapshot.mjs";

// 夜間のランキングの購入の写し(2026-12-29。scripts/lib/ticket-snapshot.mjs): 変わった月だけ読んだ結果が、全件を読んだ結果と同じになること
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  db.exec("INSERT INTO races (id, race_date, track, race_number, entries) VALUES (1,'2026-11-30','中山',1,'[]'),(2,'2026-12-01','中山',2,'[]'),(3,'2026-12-28','大井',11,'[]')");
  const t = db.prepare("INSERT INTO tickets (user_id, group_id, race_id, race_date, track, race_number, bet_type, selections, amount) VALUES (?,?,?,?,?,?,'tan','[]',100)");
  t.run(5, "a", 1, "2026-11-30", "中山", 1);
  t.run(5, "b", 2, "2026-12-01", "中山", 2);
  t.run(7, "c", 3, "2026-12-28", "大井", 11);
  db.exec("INSERT INTO imported_ticket_groups (id, user_id, group_key, race_date, bet_type, race_id) VALUES (1, 5, 'k1', '2026-11-30', 'tan', 1), (2, 7, 'k2', NULL, 'tan', NULL)");
  db.exec("INSERT INTO imported_ticket_items (group_id, bet_type, selections, amount) VALUES (1,'tan','[]',100),(1,'tan','[]',200),(2,'tan','[]',300)");
  let reads = 0;
  const all = (sql, binds = []) => { const r = db.prepare(sql).all(...binds); reads += r.length; return r; };
  const deps = {
    readVersions: async () => all("SELECT user_id, ym, version FROM user_month_versions"),
    readAll: async (sql) => all(`${sql} ORDER BY id`),
    query: async (sql, binds) => all(sql, binds),
  };
  return { db, deps, reads: () => reads, resetReads: () => { reads = 0; } };
}
const plain = (rows) => rows.map((r) => ({ ...r }));
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tsnap-")), "tickets.bin");

test("暗号: 同じ鍵なら戻り、違う鍵では読めない", () => {
  const buf = encryptSnapshot({ a: 1 }, "s1");
  assert.deepEqual(decryptSnapshot(buf, "s1"), { a: 1 });
  assert.throws(() => decryptSnapshot(buf, "s2"));
  assert.equal(buf.includes(Buffer.from('"a"')), false);
});

test("月: トリガーと同じ規則", () => {
  assert.equal(monthOf("2026-12-28"), "2026-12");
  assert.equal(monthOf(null), "none");
  assert.equal(monthOf(""), "none");
});

test("写し: 初回は全件、変更の後は変わった月だけ読み、全件と同じ中身になる", async () => {
  const { db, deps, reads, resetReads } = setup();
  const file = tmpFile();
  const first = await loadTicketData({ file, secret: "s", ...deps, log: () => {} });
  assert.equal(first.mode, "full");
  first.save();
  // 変更: 12月に購入を足す・11月の払戻・取込の明細を消す・日付の無い取込の明細を足す・ユーザー7の購入を消す
  db.prepare("INSERT INTO tickets (user_id, group_id, race_id, race_date, track, race_number, bet_type, selections, amount) VALUES (5,'d',3,'2026-12-28','大井',11,'tan','[]',500)").run();
  db.prepare("UPDATE tickets SET payout = 0 WHERE race_id = 1").run();
  db.prepare("DELETE FROM imported_ticket_items WHERE amount = 200").run();
  db.prepare("INSERT INTO imported_ticket_items (group_id, bet_type, selections, amount) VALUES (2,'tan','[]',400)").run();
  db.prepare("DELETE FROM tickets WHERE user_id = 7").run();
  resetReads();
  const second = await loadTicketData({ file, secret: "s", ...deps, log: () => {} });
  assert.equal(second.mode, "delta");
  const deltaReads = reads();
  const full = await loadTicketData({ file: tmpFile(), secret: "s", ...deps, log: () => {} });
  assert.equal(full.mode, "full");
  assert.deepEqual(plain(second.tickets), plain(full.tickets));
  assert.deepEqual(plain(second.groups), plain(full.groups));
  assert.deepEqual(plain(second.items), plain(full.items));
  assert.ok(second.changed >= 3 && second.changed <= 4, `変わった月 ${second.changed}`);
  assert.ok(deltaReads > 0);
  // 何も変わらなければ D1 は版数だけ
  second.save();
  resetReads();
  const third = await loadTicketData({ file, secret: "s", ...deps, log: () => {} });
  assert.equal(third.mode, "delta");
  assert.equal(third.changed, 0);
  assert.equal(reads(), db.prepare("SELECT COUNT(*) n FROM user_month_versions").get().n);
});

test("写し: 鍵が違う・版数の表が無いときは全件。版数の表が無ければ保存しない", async () => {
  const { db, deps } = setup();
  const file = tmpFile();
  (await loadTicketData({ file, secret: "s", ...deps, log: () => {} })).save();
  const other = await loadTicketData({ file, secret: "x", ...deps, log: () => {} });
  assert.equal(other.mode, "full");
  db.exec("DROP TABLE user_month_versions");
  const noVer = await loadTicketData({ file, secret: "s", ...deps, log: () => {} });
  assert.equal(noVer.mode, "full");
  assert.equal(noVer.save, null);
});
