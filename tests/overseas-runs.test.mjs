import { test } from "node:test";
import assert from "node:assert/strict";
import { createSqliteD1 } from "./helpers/sqlite-d1.mjs";
import { normalizeOverseasRun, saveOverseasRun, deleteOverseasRun, listOverseasRuns } from "../functions/api/_lib/overseas-runs.js";
import { raceClassInfo, classChange, openGradeStepOf, isOverseasTrack } from "../public/race-class.js";

// 海外の成績(2026-12-28。docs/design/overseas-runs.md)
const base = { horse_name: "フォーエバーヤング", race_date: "2025-03-29", track: "メイダン(UAE)", race_name: "ドバイワールドカップ", grade: "G1", course_type: "ダート", distance: 2000, field_size: 12, finish_position: 3 };

test("入力: 必須の欠け・括弧の無い競馬場・範囲外は断り、競馬場の括弧は全角にそろえる", () => {
  assert.equal(normalizeOverseasRun(base).value.track, "メイダン（UAE）");
  assert.match(normalizeOverseasRun({ ...base, track: "メイダン" }).error, /括弧/);
  assert.match(normalizeOverseasRun({ ...base, horse_name: "" }).error, /馬名/);
  assert.match(normalizeOverseasRun({ ...base, grade: "G4" }).error, /格/);
  assert.match(normalizeOverseasRun({ ...base, finish_position: 13 }).error, /着順/);
  assert.match(normalizeOverseasRun({ ...base, time_text: "2分01秒" }).error, /タイム/);
  assert.equal(normalizeOverseasRun({ ...base, time_text: "2:01.5", corner_positions: "3-3-2-1", win_popularity: "2" }).value.win_popularity, 2);
});

test("格: 海外の G1〜G3・L・OP を中央と同じ段で読み、中央の G1 との昇級・降級も比べる", () => {
  assert.equal(isOverseasTrack("シャティン（香港）"), true);
  assert.equal(isOverseasTrack("東京"), false);
  assert.equal(raceClassInfo({ track: "シャティン（香港）", class_flags: "リステッド" }).label, "L");
  assert.equal(openGradeStepOf({ track: "メイダン（UAE）", class_flags: "G1" }), 4);
  assert.equal(openGradeStepOf({ track: "メイダン（UAE）", class_flags: "オープン" }), 0);
  assert.equal(classChange({ track: "中山", class_flags: "G1" }, { track: "メイダン（UAE）", class_flags: "G1" }), null);
});

test("保存: レースと結果の行を作り、同じ日・競馬場・レース名の2頭目は同じレースにまとめ、直す・消すでレースを片付ける", async () => {
  const db = createSqliteD1();
  const a = await saveOverseasRun(db, { ...base, time_text: "2:03.1", jockey: "坂井瑠星" });
  assert.equal(a.ok, true);
  const b = await saveOverseasRun(db, { ...base, horse_name: "ウシュバテソーロ", finish_position: 5 });
  assert.equal(b.race_id, a.race_id);
  const race = db.raw.prepare("SELECT * FROM races WHERE id = ?").get(a.race_id);
  assert.equal(race.track, "メイダン（UAE）");
  assert.equal(race.field_size, 12);
  assert.equal(race.class_flags, "G1");
  assert.equal(race.race_number, 1);
  assert.equal(JSON.parse(race.entries).length, 2);
  // 同じ馬をもう一度入れると、新しい行を作らず直す
  await saveOverseasRun(db, { ...base, finish_position: 2 });
  let runs = await listOverseasRuns(db);
  assert.equal(runs.length, 2);
  assert.equal(runs.find((r) => r.horse_name === "フォーエバーヤング").finish_position, 2);
  assert.equal(runs[0].grade, "G1");
  // 馬で絞る
  assert.equal((await listOverseasRuns(db, { horse: "ウシュバ テソーロ" })).length, 1);
  // 別のレースへ直す(レース名を変える): 新しいレース(番号 2)へ移り、元のレースはもう1頭が残る
  const fy = runs.find((r) => r.horse_name === "フォーエバーヤング");
  const moved = await saveOverseasRun(db, { ...base, race_name: "サウジカップ", track: "キングアブドゥルアジーズ（サウジアラビア）", race_date: "2025-02-22", finish_position: 1 }, { resultId: fy.id });
  assert.notEqual(moved.race_id, a.race_id);
  assert.equal(JSON.parse(db.raw.prepare("SELECT entries FROM races WHERE id = ?").get(a.race_id).entries).length, 1);
  // 消す: 結果も購入も残らないレースは消える
  const ushba = (await listOverseasRuns(db, { horse: "ウシュバテソーロ" }))[0];
  assert.equal((await deleteOverseasRun(db, ushba.id)).ok, true);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM races WHERE id = ?").get(a.race_id).n, 0);
  runs = await listOverseasRuns(db);
  assert.equal(runs.length, 1);
  // 国内のレースの結果は消せない
  db.raw.prepare("INSERT INTO races (id, race_date, track, race_number, entries) VALUES (900, '2025-01-01', '中山', 1, '[]')").run();
  const rr = db.raw.prepare("INSERT INTO race_results (race_id, horse_name, horse_key, finish_position) VALUES (900, 'X', 'X', 1) RETURNING id").get();
  assert.equal((await deleteOverseasRun(db, rr.id)).status, 404);
});
