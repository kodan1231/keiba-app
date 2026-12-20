// テスト用: schema.sql から作った手元の SQLite(node:sqlite)を、D1 と同じ呼び方(prepare/bind/all/first/run・batch)で使えるようにする(2026-12-19)。
// 本番の D1 と違い読み取り行数は数えない。問い合わせの形・結果の確かめ用
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

export function createSqliteD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(new URL("../../schema.sql", import.meta.url), "utf8"));
  const norm = (v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v);
  const stmt = (sql, binds = []) => ({
    sql,
    bind: (...b) => stmt(sql, b.map(norm)),
    all: async () => ({ results: db.prepare(sql).all(...binds).map((r) => ({ ...r })) }),
    first: async () => { const r = db.prepare(sql).get(...binds); return r ? { ...r } : null; },
    run: async () => { const r = db.prepare(sql).run(...binds); return { meta: { changes: Number(r.changes) } }; },
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      const out = [];
      for (const s of list) {
        const isRead = /^\s*(SELECT|WITH)\b/i.test(s.sql);
        out.push(isRead ? await s.all() : await s.run());
      }
      return out;
    },
  };
}
