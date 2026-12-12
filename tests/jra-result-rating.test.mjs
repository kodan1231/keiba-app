import { test } from "node:test";
import assert from "node:assert/strict";
import { loadClassic } from "./helpers/load-classic.mjs";

// JRA公式PC版の結果のレーティング(Rt。2026-12-12)。DOM の代わりに必要な所だけの見立て
const { jraResultHtmlParseRating } = loadClassic(["public/jra-result-html.js"], ["jraResultHtmlParseRating"]);
const cell = (tag, text, colspan = null) => ({ tagName: tag, textContent: text, getAttribute: (k) => (k === "colspan" ? colspan : null) });
function rowIn(table, vals, spans = {}) {
  return { querySelector: () => null, closest: () => table, children: vals.map((v, i) => cell("TD", v, spans[i] ?? null)) };
}

test("Rt: 見出しが Rt の列を colspan を数えて読む", () => {
  const head = { children: [cell("TH", "着順"), cell("TH", "馬名", "2"), cell("TH", " Rt "), cell("TH", "タイム")] };
  const table = { querySelectorAll: () => [head] };
  assert.equal(jraResultHtmlParseRating(rowIn(table, ["1", "ウマ", "牡3", "112", "1:33.5"])), 112);
  assert.equal(jraResultHtmlParseRating(rowIn(table, ["2", "ウマ", "牡3", "", "1:33.6"])), null);
  assert.equal(jraResultHtmlParseRating(rowIn(table, ["3", "ウマ", "牡3", "-", "1:33.7"])), null);
});

test("Rt: 見出しに無ければ null。td.rating があればそれ(全角も可)", () => {
  const table = { querySelectorAll: () => [{ children: [cell("TH", "着順"), cell("TH", "馬名")] }] };
  assert.equal(jraResultHtmlParseRating(rowIn(table, ["1", "ウマ"])), null);
  assert.equal(jraResultHtmlParseRating({ querySelector: () => ({ textContent: "１０８" }), closest: () => null, children: [] }), 108);
});
