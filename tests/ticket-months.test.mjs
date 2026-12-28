import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { monthRange, monthCondition, isTicketMonth, ticketMonths, currentMonthKey, ticketViewEtag } from "../functions/api/_lib/ticket-view-version.js";
import { onRequestGet as ticketsGet } from "../functions/api/tickets/index.js";
import { onRequestGet as importsGet } from "../functions/api/ticket-imports/index.js";
import { onRequestGet as monthsGet } from "../functions/api/tickets/months.js";

// 購入履歴の月ごとの取得(2026-12-29。_lib/ticket-view-version.js「月ごとの取得」・schema.sql の trg_umv_*)
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const D1 = {
    prepare(sql) {
      const mk = (a) => ({ first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }), run: async () => db.prepare(sql).run(...a) });
      return { bind: (...a) => mk(a), ...mk([]) };
    },
    batch: async (sts) => Promise.all(sts.map((s) => s.run())),
  };
  return { db, D1 };
}
const versions = (db) => Object.fromEntries(db.prepare("SELECT user_id || ':' || ym AS k, version FROM user_month_versions").all().map((r) => [r.k, r.version]));
function seed(db) {
  const race = db.prepare("INSERT INTO races (id, race_date, track, race_number, race_name, entries) VALUES (?,?,?,?,?,'[]')");
  race.run(1, "2026-11-30", "中山", 1, "R1");
  race.run(2, "2026-12-01", "中山", 2, "R2");
  race.run(3, "2026-12-28", "大井", 11, "東京大賞典");
  const t = db.prepare("INSERT INTO tickets (user_id, group_id, race_id, race_date, track, race_number, bet_type, selections, amount) VALUES (?,?,?,?,?,?,'tan','[]',100)");
  t.run(5, "g1", 1, "2026-11-30", "中山", 1);
  t.run(5, "g2", 2, "2026-12-01", "中山", 2);
  t.run(5, "g3", 3, "2026-12-28", "大井", 11);
  t.run(7, "g4", 3, "2026-12-28", "大井", 11);
}

test("月の範囲と条件: 次の月の始まりまで。12月は翌年1月。none は日付の無い・1900より前", () => {
  assert.deepEqual(monthRange("2026-12"), { from: "2026-12", to: "2027-01" });
  assert.deepEqual(monthRange("2026-09"), { from: "2026-09", to: "2026-10" });
  assert.equal(monthRange("none"), null);
  assert.equal(isTicketMonth("2026-1"), false);
  assert.equal(isTicketMonth("none"), true);
  assert.equal(monthCondition("t.race_date", "none").sql, "(t.race_date IS NULL OR t.race_date < '1900')");
});

test("トリガー: 購入はその利用者のその月だけ、レースの着順の変更は買った利用者のそのレースの月だけ上げる", () => {
  const { db } = fakeD1();
  seed(db);
  assert.deepEqual(versions(db), { "5:2026-11": 1, "5:2026-12": 2, "7:2026-12": 1 });
  db.prepare("UPDATE races SET finish_order = '[1,2,3]' WHERE id = 3").run();
  assert.deepEqual(versions(db), { "5:2026-11": 1, "5:2026-12": 3, "7:2026-12": 2 });
  // 出走馬だけの更新では上げない
  db.prepare("UPDATE races SET entries = '[{}]' WHERE id = 1").run();
  assert.equal(versions(db)["5:2026-11"], 1);
  // 払戻の書き込み(tickets の更新)
  db.prepare("UPDATE tickets SET payout = 0 WHERE race_id = 1").run();
  assert.equal(versions(db)["5:2026-11"], 2);
  // 取込: グループ・明細・日付の無い取込
  db.prepare("INSERT INTO imported_ticket_groups (id, user_id, group_key, race_date, bet_type) VALUES (1, 5, 'k1', '2026-10-05', 'tan')").run();
  db.prepare("INSERT INTO imported_ticket_items (group_id, bet_type, selections) VALUES (1, 'tan', '[]')").run();
  db.prepare("INSERT INTO imported_tickets (user_id, race_date) VALUES (5, NULL)").run();
  const v = versions(db);
  assert.equal(v["5:2026-10"], 2);
  assert.equal(v["5:none"], 1);
  // 古いトリガーは無い
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_uv_%'").get().n, 0);
});

test("月の一覧・鍵: 新しい月から、none は最後。鍵は月の版数で変わり、ほかの月の鍵は変わらない", async () => {
  const { db, D1 } = fakeD1();
  seed(db);
  db.prepare("INSERT INTO imported_tickets (user_id, race_date) VALUES (5, '')").run();
  const a = await ticketMonths(D1, 5);
  assert.deepEqual(a.months.map((m) => m.ym), ["2026-12", "2026-11", "none"]);
  const etag1 = await ticketViewEtag(D1, 5);
  db.prepare("UPDATE races SET finish_order = '[1]' WHERE id = 3").run();
  const b = await ticketMonths(D1, 5);
  assert.notEqual(b.months[0].k, a.months[0].k);
  assert.equal(b.months[1].k, a.months[1].k);
  assert.equal(await currentMonthKey(D1, 5, "2026-12"), b.months[0].k);
  assert.notEqual(await ticketViewEtag(D1, 5), etag1);
  const res = await monthsGet({ env: { DB: D1 }, data: { userId: 5 }, request: new Request("http://x/api/tickets/months") });
  assert.equal((await res.json()).months.length, 3);
});

test("GET /api/tickets?month=: その月の購入だけ。鍵が今のものなら長く保存させ、違えば ETag で確かめさせる", async () => {
  const { db, D1 } = fakeD1();
  seed(db);
  const key = await currentMonthKey(D1, 5, "2026-12");
  const call = (q) => ticketsGet({ env: { DB: D1 }, data: { userId: 5 }, request: new Request(`http://x/api/tickets?${q}`) });
  const r1 = await call(`month=2026-12&k=${encodeURIComponent(key)}`);
  const items = await r1.json();
  assert.deepEqual(items.map((t) => t.race_id), [3, 2]);
  assert.match(r1.headers.get("Cache-Control"), /immutable/);
  const r2 = await call("month=2026-12&k=old");
  assert.match(r2.headers.get("Cache-Control"), /no-cache/);
  assert.equal(r2.headers.get("ETag"), `W/"${key}"`);
  assert.equal((await call("month=2026-13x")).status, 400);
  // 取込: 月の条件がグループ・レガシー行にも効く
  db.prepare("INSERT INTO imported_ticket_groups (id, user_id, group_key, race_date, bet_type, race_id) VALUES (1, 5, 'k1', '2026-12-28', 'tan', 3)").run();
  db.prepare("INSERT INTO imported_ticket_items (group_id, bet_type, selections, amount) VALUES (1, 'tan', '[]', 100)").run();
  db.prepare("INSERT INTO imported_ticket_groups (id, user_id, group_key, race_date, bet_type) VALUES (2, 5, 'k2', '2026-11-01', 'tan')").run();
  db.prepare("INSERT INTO imported_ticket_items (group_id, bet_type, selections, amount) VALUES (2, 'tan', '[]', 100)").run();
  const ri = await importsGet({ env: { DB: D1 }, data: { userId: 5 }, request: new Request("http://x/api/ticket-imports?compact=1&month=2026-12") });
  const body = await ri.json();
  assert.deepEqual(body.groups.map((g) => g.import_group_id), [1]);
});

test("月の条件は (user_id, race_date) のインデックスで引く(全件を読まない)", () => {
  const { db } = fakeD1();
  const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(" | ");
  assert.match(plan("SELECT t.* FROM tickets t WHERE t.user_id = 5 AND t.race_date >= '2026-12' AND t.race_date < '2027-01'"), /idx_tickets_user_date/);
  assert.match(plan("SELECT * FROM imported_ticket_groups WHERE user_id = 5 AND race_date >= '2026-12' AND race_date < '2027-01'"), /idx_imported_groups_user_date/);
  assert.match(plan("SELECT * FROM imported_tickets WHERE user_id = 5 AND race_date >= '2026-12' AND race_date < '2027-01'"), /idx_imported_tickets_user_date/);
});
