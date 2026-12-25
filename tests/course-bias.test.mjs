// コースの傾向(2026-12-25。functions/api/_lib/course-bias.js)
import test from "node:test";
import assert from "node:assert/strict";
import { computeCourseBias, courseBiasOf, courseBiasBonusOf, normalizeManualEntry } from "../functions/api/_lib/course-bias.js";

// 同じ10頭が A・B の競馬場(芝1200)を交互に走る。馬 i はいつも i 番手で回る(1〜3 = 前・8〜10 = 後ろ)。
// A では前の3頭、B では後ろの3頭が3着内に来る(残りは毎回入れ替え)
function makeData(n = 400) {
  const races = new Map();
  const results = [];
  let id = 0, rid = 0;
  for (let i = 0; i < n; i++) {
    const track = i % 2 ? "A" : "B";
    const raceId = ++rid;
    const d = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    races.set(raceId, { id: raceId, race_date: d, race_number: 1, track, course_type: "芝", distance: 1200 });
    const top = track === "A" ? [1, 2, 3] : [8, 9, 10];
    const rest = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((h) => !top.includes(h));
    const order = [...top, ...rest.slice(i % rest.length), ...rest.slice(0, i % rest.length)];
    order.forEach((h, pos) => results.push({
      id: ++id, race_id: raceId, horse_key: `馬${h}`, status: "finished", finish_position: pos + 1,
      corner_positions: `${h}-${h}`, horse_number: ((h + i) % 10) + 1,
    }));
  }
  return { races, results };
}

test("computeCourseBias: 前が来る競馬場は前、後ろが来る競馬場は後ろ", () => {
  const { races, results } = makeData();
  const b = computeCourseBias(results, races, { to: "2027-03-01" });
  assert.equal(b.courses["A|芝|1200"].style.dir, "front");
  assert.equal(b.courses["B|芝|1200"].style.dir, "back");
  assert.ok(b.courses["A|芝|1200"].style.lv >= 1 && b.courses["A|芝|1200"].style.lv <= 5);
  assert.equal(b.courses["A|芝|1200"].src.style, "course");
  // 期間の外(to より後)のレースは数えない
  const early = computeCourseBias(results, races, { to: "2026-01-05" });
  assert.equal(early.courses["A|芝|1200"]?.style ?? null, null);
});

test("courseBiasOf: 手動があれば手動(null は無し)、無ければ自動", () => {
  const auto = { courses: { "中山|芝|1200": { style: { dir: "front", lv: 4 }, num: null } } };
  const race = { track: "中山", course_type: "芝", distance: 1200 };
  assert.deepEqual(courseBiasOf(auto, {}, race), { style: { dir: "front", lv: 4 }, num: null, manual: { style: false, num: false } });
  const m = { "中山|芝|1200": { num: { from: 1, to: 4, lv: 2 } } };
  assert.deepEqual(courseBiasOf(auto, m, race).num, { from: 1, to: 4, lv: 2 });
  assert.equal(courseBiasOf(auto, m, race).style.lv, 4); // 脚質は自動のまま
  assert.equal(courseBiasOf(auto, { "中山|芝|1200": { style: null } }, race), null);
  assert.equal(courseBiasOf(auto, {}, { track: "東京", course_type: "芝", distance: 1600 }), null);
});

test("courseBiasBonusOf: 当てはまる脚質・馬番に強さの点", () => {
  const bias = { style: { dir: "front", lv: 3 }, num: { from: 1, to: 4, lv: 2 } };
  assert.deepEqual(courseBiasBonusOf(bias, "先行", 2), { value: 5, note: "コースの傾向 先行+3・2番+2" });
  assert.equal(courseBiasBonusOf(bias, "差し", 2).value, 2);
  assert.equal(courseBiasBonusOf(bias, "逃げ", 9).value, 3);
  assert.equal(courseBiasBonusOf(bias, null, 9).value, 0);
  assert.equal(courseBiasBonusOf(null, "逃げ", 1).value, 0);
});

test("normalizeManualEntry: 形の悪い値は無し、強さは1〜5に丸める", () => {
  assert.deepEqual(normalizeManualEntry({ style: { dir: "front", lv: 9 } }), { style: { dir: "front", lv: 5 } });
  assert.deepEqual(normalizeManualEntry({ style: { dir: "x", lv: 2 } }), { style: null });
  assert.deepEqual(normalizeManualEntry({ num: { from: 5, to: 3, lv: 2 } }), { num: null });
  assert.deepEqual(normalizeManualEntry({ num: { from: 1, to: 6, lv: 2 } }), { num: { from: 1, to: 6, lv: 2 } });
  assert.deepEqual(normalizeManualEntry({}), {});
});
