// おすすめの買い目の「実際の購入の回収率」(2026-12-29。functions/api/_lib/bet-advice-actual.js)
import test from "node:test";
import assert from "node:assert/strict";
import { computeAdviceActual } from "../functions/api/_lib/bet-advice-actual.js";

test("computeAdviceActual: 選んだ利用者の確定した購入を、レースの目印・自信度×中央地方の組ごとに数える", () => {
  const tickets = [
    { user_id: 5, race_id: 1, track: "阪神", amount: 1000, payout: 3000, refunded: 0 },
    { user_id: 5, race_id: 1, track: "阪神", amount: 1000, payout: 0, refunded: 0 },
    { user_id: 5, race_id: 2, track: "大井", amount: 500, payout: 0, refunded: 0 },
    { user_id: 5, race_id: 3, track: "大井", amount: 500, payout: null, refunded: 0 }, // 未確定のレースは除く
    { user_id: 5, race_id: 3, track: "大井", amount: 500, payout: 900, refunded: 0 },
    { user_id: 5, race_id: 4, track: "東京", amount: 300, payout: 300, refunded: 1 }, // 返還だけのレースは除く
    { user_id: 5, race_id: 5, track: "東京", amount: 300, payout: 0, refunded: 0 }, // 取りやめ
    { user_id: 5, race_id: 6, track: "東京", amount: 300, payout: 0, refunded: 0 }, // 自信度なし
    { user_id: 9, race_id: 1, track: "阪神", amount: 9999, payout: 0, refunded: 0 }, // 選んでいない利用者
  ];
  const sig = { 1: { signals: "荒", conf: "中" }, 2: { signals: "", conf: "低" }, 3: { signals: "", conf: "低" }, 4: { signals: "", conf: "中" }, 5: { signals: "", conf: "中" }, 6: { signals: "", conf: null } };
  const r = computeAdviceActual({ tickets, userIds: new Set([5]), signalOf: (id) => sig[id], cancelled: new Set([5]) });
  assert.equal(r.races, 2);
  assert.deepEqual(r.cells, { "jra|荒|": { n: 1, a: 2000, p: 3000, hit: 1 }, "nar||低": { n: 1, a: 500, p: 0, hit: 0 } });
});
