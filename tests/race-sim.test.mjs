import test from "node:test";
import assert from "node:assert/strict";
import { buildRaceSim, coursePoint, courseShapeOf } from "../public/race-sim.js";

const horses = [
  { num: 1, waku: 1, style: "追込", rank: 1, time: 96.0 },
  { num: 2, waku: 2, style: "逃げ", rank: 3, time: 96.4 },
  { num: 3, waku: 3, style: "先行", rank: 2, time: 96.2 },
  { num: 4, waku: 4, style: null, rank: 4, time: 97.0 },
];
const base = { distance: 1600, track: "東京", courseType: "芝", direction: null, paceType: "middle", horses };

test("buildRaceSim: スタートは全頭0m、各馬のゴールタイムでちょうどゴール", () => {
  const sim = buildRaceSim(base);
  assert.equal(sim.duration, 96.0); // 1着のタイム(2026-12-25〜。以前は5着の 97.0)
  for (const h of sim.at(0)) assert.equal(h.x, 0);
  for (const h of horses) {
    const row = sim.at(h.time).find((r) => r.num === h.num);
    assert.ok(Math.abs(row.x - 1600) < 1e-6, `馬番${h.num}`);
    const before = sim.at(h.time - 0.5).find((r) => r.num === h.num);
    assert.ok(before.x < 1600);
  }
});

test("buildRaceSim: 序盤は逃げが先頭・追込が後ろ、ゴールは仮想着順の順", () => {
  const sim = buildRaceSim(base);
  const mid = sim.at(48).sort((a, b) => b.x - a.x).map((r) => r.num);
  assert.equal(mid[0], 2);
  assert.equal(mid.at(-1), 1);
  const end = sim.at(95.99).sort((a, b) => b.x - a.x).map((r) => r.num);
  assert.deepEqual(end, [1, 3, 2, 4]);
});

test("buildRaceSim: ハイペースはスローより隊列が長い。回りはレースの値、無ければ競馬場の既定", () => {
  const len = (p) => { const r = buildRaceSim({ ...base, paceType: p }).at(48); return Math.max(...r.map((x) => x.x)) - Math.min(...r.map((x) => x.x)); };
  assert.ok(len("high") > len("slow"));
  assert.equal(buildRaceSim(base).course.dir, "左");
  assert.equal(buildRaceSim({ ...base, track: "中山" }).course.dir, "右");
  assert.equal(buildRaceSim({ ...base, track: "東京", direction: "右" }).course.dir, "右");
});

test("buildRaceSim: 近走の位置取り(posRatio)があれば脚質より優先", () => {
  const hs = horses.map((h) => ({ ...h, posRatio: h.num === 1 ? 0 : 0.8 }));
  const mid = buildRaceSim({ ...base, horses: hs }).at(48).sort((a, b) => b.x - a.x);
  assert.equal(mid[0].num, 1); // 脚質は追込でも、近走で先頭なら前
});

test("buildRaceSim: ゲートから止まった状態で出て、出た直後はゲートの並びのまま", () => {
  const sim = buildRaceSim(base);
  const r1 = sim.at(1);
  assert.ok(Math.max(...r1.map((r) => r.x)) < 1600 / sim.winTime); // 加速中なので一定の速さより遅い
  assert.ok(Math.max(...r1.map((r) => r.x)) - Math.min(...r1.map((r) => r.x)) < 1.5);
  assert.ok(r1.every((r) => r.form > 0.9));
  assert.ok(sim.at(60).every((r) => r.form === 0));
});

test("buildRaceSim: 1着の馬がゴールしたところで終わる(2026-12-25〜)", () => {
  const six = [1, 2, 3, 4, 5, 6].map((i) => ({ num: i, waku: i, style: "差し", rank: i, time: 95 + i * 0.2 }));
  assert.equal(buildRaceSim({ ...base, horses: six }).duration, 95.2);
});

test("buildRaceSim: タイムが無ければ既定の速さ、材料が足りなければ null", () => {
  const sim = buildRaceSim({ ...base, horses: horses.map((h) => ({ ...h, time: null })) });
  assert.ok(sim.winTime > 90 && sim.winTime < 100);
  assert.equal(buildRaceSim({ ...base, distance: null }), null);
  assert.equal(buildRaceSim({ ...base, horses: horses.slice(0, 1) }), null);
});

test("buildRaceSim: 1角・3角・4角の時点(短い距離は1角が無い。直線のコースは無し)", () => {
  const sim = buildRaceSim({ ...base, distance: 2000, track: "中山" });
  assert.deepEqual(sim.corners.map((c) => c.label), ["1角", "3角", "4角"]);
  for (const c of sim.corners) {
    const lead = Math.max(...sim.at(c.t).map((r) => r.x));
    assert.ok(lead <= c.x + 1e-6 && c.x - lead < 10, c.label); // 道中は先頭の馬が基準の点より少し後ろのことがある
  }
  assert.ok(sim.corners[0].t < sim.corners[1].t && sim.corners[1].t < sim.corners[2].t);
  assert.deepEqual(buildRaceSim({ ...base, distance: 1200, track: "中山" }).corners.map((c) => c.label), ["3角", "4角"]);
  assert.deepEqual(buildRaceSim({ ...base, distance: 1000, track: "新潟" }).corners, []);
});

test("coursePoint・courseShapeOf: 1周で元の点に戻る。新潟芝1000は直線", () => {
  const c = { ...courseShapeOf("中山", "芝", 2000), dir: "右" };
  const a = coursePoint(c, 0), b = coursePoint(c, c.lap);
  assert.ok(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6);
  assert.equal(courseShapeOf("新潟", "芝", 1000).straightOnly, true);
  assert.equal(courseShapeOf("高知", "ダート", 1400).lap, 1100);
  // 芝・ダートと芝スタート(2026-12-24)
  assert.equal(courseShapeOf("東京", "芝", 1600).surface, "芝");
  assert.equal(courseShapeOf("東京", "芝", 1600).turfStart, 0);
  assert.equal(courseShapeOf("東京", "ダート", 1600).surface, "ダート");
  assert.equal(courseShapeOf("東京", "ダート", 1600).turfStart, 150);
  assert.equal(courseShapeOf("東京", "ダート", 1400).turfStart, 0);
  assert.equal(courseShapeOf("中山", "障害", 3200).surface, "芝");
  assert.equal(courseShapeOf("大井", "ダート", 1200).turfStart, 0);
});

test("buildRaceSim: 内外の位置が急に飛ばない(2026-12-25)。つまみで飛んでも同じ位置", () => {
  const styles = ["逃げ", "先行", "先行", "差し", "差し", "差し", "追込", "先行", "差し", "追込", "先行", "差し", "逃げ", "差し", "追込", "先行"];
  const horses = styles.map((s, i) => ({ num: i + 1, waku: Math.ceil((i + 1) / 2), style: s, rank: ((i * 7) % 16) + 1, time: null }));
  for (const [track, distance] of [["中山", 2500], ["東京", 1600], ["京都", 1200]]) {
    const sim = buildRaceSim({ distance, track, courseType: "芝", paceType: "M", horses });
    const dt = 4 / 60; // ×4 の速さの1コマ
    let prev = null, worst = 0;
    for (let t = 0; t <= sim.duration; t += dt) {
      const m = new Map(sim.at(t).map((r) => [r.num, r.lane]));
      if (prev) for (const [k, v] of m) worst = Math.max(worst, Math.abs(v - prev.get(k)));
      prev = m;
    }
    assert.ok(worst <= 0.3, `${track}${distance}: 1コマで ${worst.toFixed(2)} 頭分動いた`);
    const t = sim.duration * 0.6;
    assert.deepEqual(sim.at(t).map((r) => r.lane), sim.at(t).map((r) => r.lane));
  }
});
