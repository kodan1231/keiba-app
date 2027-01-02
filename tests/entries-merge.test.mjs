import test from "node:test";
import assert from "node:assert/strict";
import { mergeEntriesByHorseName } from "../functions/api/_lib/entries-merge.js";

const h = (horse_number, horse_name, extra = {}) => ({ horse_number, horse_name, waku_number: null, jockey: null, ...extra });
const names = (r) => r.entries.map((e) => e.horse_number + e.horse_name);

test("結果の取り込み: 結果にいない馬で馬番が重なるものを外す(別のレースの馬・馬名の誤字)", () => {
  const incoming = [h(1, "正しい一"), h(2, "ブライトビギニング")];
  const r = mergeEntriesByHorseName([h(1, "隣のレースの馬"), h(2, "ブライドビギニング")], incoming, [], { resultNames: ["正しい一", "ブライトビギニング"] });
  assert.deepEqual(names(r), ["1正しい一", "2ブライトビギニング"]);
  assert.deepEqual(r.removed, ["隣のレースの馬", "ブライドビギニング"]);
  assert.deepEqual(r.entries.map((e) => e.waku_number), [1, 2]);
});

test("結果の取り込み: 馬番が重ならない馬(取消など)と、馬名が同じ馬は残す", () => {
  const r = mergeEntriesByHorseName([h(1, "一"), h(2, "二"), h(3, "取消の馬", { scratched: true })], [h(1, "一"), h(2, "二")], [], { resultNames: ["一", "二"] });
  assert.deepEqual(names(r), ["1一", "2二", "3取消の馬"]);
  assert.deepEqual(r.removed, []);
});

test("結果の取り込み: 全着順にいる馬は、馬番が重なっても外さない(馬番の誤りかもしれない)", () => {
  const r = mergeEntriesByHorseName([h(1, "一"), h(1, "二")], [h(1, "一")], [], { resultNames: ["一", "二"] });
  assert.equal(r.entries.length, 2);
});

test("全着順を渡さない取り込み(出走馬一覧)は今までどおり外さない", () => {
  const r = mergeEntriesByHorseName([h(1, "古い馬")], [h(1, "新しい馬")]);
  assert.equal(r.entries.length, 2);
});
