import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { paceCourseKey, frontRatioOf, computeRacePace, racePaceOf, PACE_MIN_RACES } from "../functions/api/_lib/race-pace.js";
import { onRequestGet } from "../functions/api/data-search/horse-info.js";

const C = { track: "川崎", course_type: "ダート", distance: 900 };
const row = (p, t, f, more = {}) => ({ status: "finished", finish_position: p, time_text: t, final_furlong_time: f, ...more });

test("対象は芝・ダートの2000mまで。障害・海外・長距離は出さない", () => {
  assert.equal(paceCourseKey(C), "川崎|ダート|900");
  assert.equal(paceCourseKey({ ...C, distance: 2000 }), "川崎|ダート|2000");
  for (const x of [{ distance: 2100 }, { distance: null }, { course_type: "障害" }, { track: "メイダン（UAE）" }]) assert.equal(paceCourseKey({ ...C, ...x }), null);
});

test("前半は先頭の馬(勝ち馬でなくてもよい)で測る。中止・値の無い馬は使わない", () => {
  const rows = [row(1, "0:55.0", 37.0), row(2, "0:55.5", 38.7), { status: "stopped", time_text: "0:40.0", final_furlong_time: 30 }, row(3, "0:56.0", null)];
  assert.ok(Math.abs(frontRatioOf(rows) - 16.8 / 55) < 1e-9);
  assert.equal(frontRatioOf([row(2, "0:55.5", 38.7)]), null);
  assert.equal(frontRatioOf(undefined), null);
});

function sample(n) {
  const races = new Map(), results = [];
  for (let i = 1; i <= n; i++) {
    races.set(i, { ...C, race_date: "2026-12-01", finish_order: "[1]" });
    results.push({ race_id: i, ...row(1, "1:00.0", 30 + i * 0.1) }); // i が大きいほど前半が速い
  }
  return { races, results };
}

test("速いほうの3分の1がハイ、遅いほうの3分の1がスロー。30未満のコースと2年より前は使わない", () => {
  const { races, results } = sample(30);
  races.set(99, { ...C, race_date: "2024-11-30", finish_order: "[1]" });
  results.push({ race_id: 99, ...row(1, "1:00.0", 50) });
  const t = computeRacePace(results, races);
  assert.equal(t.courses["川崎|ダート|900"][2], 30);
  const label = (i) => racePaceOf(t, C, [results[i - 1]]);
  assert.deepEqual([label(30), label(15), label(1)], ["ハイ", "ミドル", "スロー"]);
  assert.equal(racePaceOf(null, C, [results[0]]), null);
  const few = sample(PACE_MIN_RACES - 1);
  assert.deepEqual(computeRacePace(few.results, few.races).courses, {});
});

test("馬情報検索の出走履歴に、頭数・通過・脚質・ペース・上がり3Fが入る", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE races (id INTEGER PRIMARY KEY, race_date, track, race_number, race_name, course_type, distance, track_condition, field_size);
    CREATE TABLE race_results (race_id, horse_key, horse_name, horse_number, status, finish_position, win_popularity, jockey, weight_carried, body_weight, body_weight_change, time_text, margin, final_furlong_time, corner_positions, sex_age);
    CREATE TABLE horse_aliases (alias_key, alias_name, canonical_name); CREATE TABLE horses (horse_key, sire, dam, dam_sire, trainer, owner, breeder, data_source, fetched_at, updated_at);
    CREATE TABLE app_settings (key PRIMARY KEY, value, updated_at);
    INSERT INTO races VALUES (1,'2027-01-01','川崎',9,'六座頭賞','ダート',900,'稍',NULL),(2,'2026-10-31','キーンランド（アメリカ）',1,'BC','ダート',2000,'良',14);
    INSERT INTO app_settings VALUES ('race_pace','{"v":1,"courses":{"川崎|ダート|900":[0.31,0.32,95]}}','x');
    INSERT INTO race_results (race_id,horse_key,horse_name,status,finish_position,time_text,final_furlong_time,corner_positions,sex_age) VALUES
      (1,'ア','ア','finished',1,'0:55.0',38.2,'1-1','牡5'),(1,'イ','イ','finished',2,'0:55.5',38.0,'2-2','牡4'),(1,'ウ','ウ','scratched',NULL,NULL,NULL,NULL,'牡4'),
      (2,'ア','ア','finished',5,NULL,NULL,'6-6','牡5')`);
  const db = { prepare: (q) => { const st = sql.prepare(q); let a = []; const o = { bind: (...v) => ((a = v), o), all: async () => ({ results: st.all(...a) }), first: async () => st.get(...a) ?? null }; return o; } };
  const res = await onRequestGet({ request: new Request("http://x/?name=" + encodeURIComponent("ア")), env: { DB: db } });
  const { history: [a, b] } = await res.json();
  assert.deepEqual([a.field_size, a.corner_positions, a.running_style, a.race_pace, a.final_furlong_time], [2, "1-1", "逃げ", "ハイ", 38.2]);
  assert.deepEqual([b.field_size, b.running_style, b.race_pace, b.final_furlong_time], [14, "差し", null, null]);
});
