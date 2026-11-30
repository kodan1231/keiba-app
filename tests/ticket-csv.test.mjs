// CSV取り込み(購入履歴)の解析: 「馬／組番」列の買い目の展開・的中と払戻単価の分解・返還・着順と払戻のマージ。
// 本体は functions/api/_lib/ticket-csv.js、仕様は docs/design/csv-import.md。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  splitCombinations, nagashiAxisPositions, parseNumbers, parseAmount, normalizeDate, betType,
  buildHitRateMap, refundedItemsOf, mergeFinishOrder, mergePayouts, parseCsv,
} from "../functions/api/_lib/ticket-csv.js";

const sorted = (list) => list.map((c) => c.join("-")).sort();

test("馬番の区切り文字の表記ゆれ", () => {
  assert.deepEqual(parseNumbers("01―03"), [1, 3]);
  assert.deepEqual(parseNumbers("01－03"), [1, 3]);
  assert.deepEqual(parseNumbers("01-03"), [1, 3]);
  assert.deepEqual(parseNumbers("01→03→05"), [1, 3, 5]);
  assert.deepEqual(parseNumbers("(01、03)"), [1, 3]);
});

test("単勝・複勝は馬番1つ", () => {
  assert.deepEqual(splitCombinations("05", "tan"), [[5]]);
  assert.deepEqual(splitCombinations("12", "fuku"), [[12]]);
  assert.deepEqual(splitCombinations("", "tan"), []);
});

test("通常・複数点(セミコロン区切りで組み合わせを列挙)はそのまま", () => {
  assert.deepEqual(splitCombinations("01―03", "umaren"), [[1, 3]]);
  assert.deepEqual(splitCombinations("01―02;03―04", "wide"), [[1, 2], [3, 4]]);
  assert.deepEqual(splitCombinations("03―01―07", "sanrentan"), [[3, 1, 7]]);
});

test("BOX: 馬連 4頭は6点・3連単 3頭は6点", () => {
  const umaren = splitCombinations("01;03;05;07", "umaren");
  assert.equal(umaren.length, 6);
  assert.deepEqual(sorted(umaren), ["1-3", "1-5", "1-7", "3-5", "3-7", "5-7"]);
  const sanrentan = splitCombinations("01;02;03", "sanrentan");
  assert.equal(sanrentan.length, 6);
  const sanrenpuku = splitCombinations("01;02;03;04", "sanrenpuku");
  assert.equal(sanrenpuku.length, 4);
});

test("フォーメーション: 群ごとに1頭ずつ・同じ馬は重ならない", () => {
  // 3連単 1着 1・2 / 2着 1・2・3 / 3着 4・5 → 1着と2着が同じ馬の組は除く
  const combos = splitCombinations("01；02／01；02；03／04；05", "sanrentan");
  assert.deepEqual(sorted(combos), [
    "1-2-4", "1-2-5", "1-3-4", "1-3-5", "2-1-4", "2-1-5", "2-3-4", "2-3-5",
  ]);
  // 3連複のフォーメーションは並びを揃えて重複を除く
  const puku = splitCombinations("01；02／01；02／03", "sanrenpuku");
  assert.deepEqual(sorted(puku), ["1-2-3"]);
});

test("軸ながし(着順を問わない式別): 3連複 軸1頭 相手3頭は3点", () => {
  const combos = splitCombinations("05／01；02；03", "sanrenpuku");
  assert.deepEqual(sorted(combos), ["1-2-5", "1-3-5", "2-3-5"]);
});

test("マルチ: 3連単 軸1頭マルチ 相手2頭は全順列の6点", () => {
  const combos = splitCombinations("03／01；07", "sanrentan", "3連単軸1頭ながしマルチ");
  assert.equal(combos.length, 6);
});

test("着順指定のながし(2026-11-16 の不具合): 3連単1着ながし 03／01；07 は2点", () => {
  const combos = splitCombinations("03／01；07", "sanrentan", "3連単1着ながし");
  assert.deepEqual(sorted(combos), ["3-1-7", "3-7-1"]);
});

test("着順指定のながし: 3連単2着ながし・1・2着ながし", () => {
  assert.deepEqual(
    sorted(splitCombinations("03／01；07", "sanrentan", "3連単2着ながし")),
    ["1-3-7", "7-3-1"],
  );
  assert.deepEqual(
    sorted(splitCombinations("03；05／01；07", "sanrentan", "3連単1・2着ながし")),
    ["3-5-1", "3-5-7"],
  );
});

test("着順指定の読み取り", () => {
  assert.deepEqual(nagashiAxisPositions("3連単1着ながし"), [1]);
  assert.deepEqual(nagashiAxisPositions("３連単１・２着ながし"), [1, 2]);
  assert.equal(nagashiAxisPositions("3連単1着ながしマルチ"), null);
  assert.equal(nagashiAxisPositions("3連単ながし"), null);
});

test("購入金額: 「単価／合計」は合計", () => {
  assert.equal(parseAmount("200／3600"), 3600);
  assert.equal(parseAmount("1,200円"), 1200);
  assert.equal(parseAmount(""), 0);
});

test("日付の正規化", () => {
  assert.equal(normalizeDate("20261115"), "2026-11-15");
  assert.equal(normalizeDate("2026/1/5"), "2026-01-05");
  assert.equal(normalizeDate("2026年11月5日"), "2026-11-05");
});

test("式別の読み取り", () => {
  assert.equal(betType("3連単"), "sanrentan");
  assert.equal(betType("ワイド"), "wide");
  assert.equal(betType("3連単1着ながし"), "sanrentan");
});

test("的中と払戻単価の分解(1行に複数の的中)", () => {
  const { map, hitCombos } = buildHitRateMap("的中02―05／的中02―09／的中05―09", "800／680／650", "wide");
  assert.deepEqual(hitCombos, [[2, 5], [2, 9], [5, 9]]);
  assert.equal(map.get("2-9"), 680);
  // 数が合わないときは単価を使わない
  const bad = buildHitRateMap("的中02―05／的中02―09", "800", "wide");
  assert.equal(bad.map.size, 0);
  assert.equal(bad.hitCombos.length, 2);
});

test("返還: 一部返還は返還馬を含む買い目だけ・全部返還は全買い目", () => {
  const items = [[4, 11], [4, 12], [11, 12]];
  const part = refundedItemsOf("umaren", items, "返還11", 200, 300, 100);
  assert.deepEqual(items.map(part), [100, null, 100]);
  const all = refundedItemsOf("umaren", items, "返還11", 300, 300, 100);
  assert.deepEqual(items.map(all), [100, 100, 100]);
  const none = refundedItemsOf("umaren", items, "", 0, 300, 100);
  assert.deepEqual(items.map(none), [null, null, null]);
});

test("着順のマージ: 3連単は上書き・馬単は空きだけ埋める", () => {
  assert.deepEqual(mergeFinishOrder("[1,2]", "sanrentan", [[3, 1, 7]]), [3, 1, 7]);
  assert.deepEqual(mergeFinishOrder("[3]", "umatan", [[5, 1]]), [3, 1]);
  assert.equal(mergeFinishOrder("[3,1,7]", "sanrentan", [[3, 1, 7]]), null);
  assert.equal(mergeFinishOrder(null, "umatan", [[1, 2], [2, 1]]), null);
});

test("払戻のマージ: 同じ組は上書き・無ければ追加", () => {
  const merged = mergePayouts(
    JSON.stringify({ wide: [{ combo: [2, 5], rate: 700 }] }),
    "wide", [[2, 5], [2, 9]], new Map([["2-5", 800], ["2-9", 680]]),
  );
  assert.deepEqual(merged.wide, [{ combo: [2, 5], rate: 800 }, { combo: [2, 9], rate: 680 }]);
});

test("CSVの読み取り: 引用符・改行・空行", () => {
  assert.deepEqual(parseCsv('a,"b,c"\r\n"x""y",z\n\n'), [["a", "b,c"], ['x"y', "z"]]);
});
