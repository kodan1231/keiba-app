/* global window, requestAnimationFrame, cancelAnimationFrame */
// レースシミュレーション(2026-12-22 ユーザー要望)。予想登録画面の推奨馬タブ・仮想着順の下に、スタートからゴールまでの
// 位置取りの予測を上から見た2Dの動きで出す。仕様は docs/design/screens.md「レースシミュレーション」。
//
// 材料は画面に届いているものだけ(D1 の読み取りは増えない):
//   - 序盤の位置: 各馬の脚質(前走までの最初のコーナーの位置取り。race-factors の horses[].style)
//   - 隊列の長さ: 予想ペース(pace_type。ハイは縦長・スローは団子)と頭数
//   - ゴールの順番・着差: 仮想着順(その日の傾向で調整した並びとタイム)
//   - コース: 競馬場・芝ダ・距離・回り(右/左)。形は1周の長さと直線の長さだけ合わせた楕円(COURSE_SHAPES)
// 途中の位置は、序盤の隊列のまま進み、残り約600m(上がり3F)から仮想着順の着差へ寄せる推定。外を回る・前が詰まる等は表さない。
//
// 計算(buildRaceSim)は DOM を使わない(tests/race-sim.test.mjs)。描画(mountRaceSim)は canvas。

import { JRA_TRACKS as JRA_TRACK_LIST } from "./race-class.js";

// 楕円の形(1周の長さ・ゴール前の直線の長さ。m。おおよそ)。無い競馬場は芝ダの既定(中央/地方)
const COURSE_SHAPES = {
  "東京|芝": [2083, 525], "東京|ダート": [1899, 501],
  "中山|芝": [1840, 310], "中山|ダート": [1493, 308],
  "京都|芝": [1894, 404], "京都|ダート": [1608, 329],
  "阪神|芝": [2089, 474], "阪神|ダート": [1517, 352],
  "中京|芝": [1705, 412], "中京|ダート": [1530, 410],
  "新潟|芝": [2223, 659], "新潟|ダート": [1472, 354],
  "福島|芝": [1600, 292], "福島|ダート": [1444, 296],
  "小倉|芝": [1615, 293], "小倉|ダート": [1445, 291],
  "札幌|芝": [1641, 266], "札幌|ダート": [1487, 264],
  "函館|芝": [1627, 262], "函館|ダート": [1476, 260],
  "大井|ダート": [1600, 386], "船橋|ダート": [1400, 308], "川崎|ダート": [1200, 300], "浦和|ダート": [1200, 220],
  "門別|ダート": [1600, 330], "盛岡|ダート": [1600, 300], "盛岡|芝": [1400, 300], "水沢|ダート": [1200, 247],
  "金沢|ダート": [1200, 236], "笠松|ダート": [1100, 201], "名古屋|ダート": [1180, 240], "園田|ダート": [1051, 213],
  "姫路|ダート": [1200, 230], "高知|ダート": [1100, 200], "佐賀|ダート": [1100, 200],
};
// 芝スタートのダート戦(2026-12-24 ユーザー要望)。キー = 競馬場|距離、値 = スタートから芝を走るおよその長さ(m。目安)。
// ここに無いダート戦はダートスタート。数字は手で入れたおおよそなので、違っていたらここを直す
export const TURF_START_DIRT = {
  "東京|1600": 150, "中山|1200": 100, "京都|1400": 100, "阪神|1400": 100, "阪神|2000": 100,
  "中京|1400": 100, "新潟|1200": 100, "福島|1150": 100,
};
// コースの色(芝・ダート)。帯の色と、隊列の図の地面の色
const SURFACE_COLORS = { 芝: { band: "#9cc98a", ground: "#eef5e6" }, ダート: { band: "#cfae84", ground: "#f4ece0" } };
// 回りの既定(レースに回りが無いとき)。ここに無い競馬場は右回り
const LEFT_TRACKS = new Set(["東京", "中京", "新潟", "船橋", "川崎", "浦和", "盛岡"]);
const JRA_TRACKS = new Set(JRA_TRACK_LIST); // public/race-class.js の一覧(2026-12-23 に一本化)

// 序盤の位置(先頭からの差。m)。脚質不明は差しと先行の間
// 推定の値(過去のレースの通過順で合わせる。分析は params で差し替えて試す)
export const SIM_PARAMS = {
  // 2026-12-22 過去約2万レースの通過順で合わせた(近走3回の最初の角の位置の平均 posRatio を主に使う。脚質は posRatio が無いときだけ)。
  // 以前は 逃げ0・先行4・差し11・追込18m、不明8m、同じ脚質の中は1.2mずつ
  styleGap: { 逃げ: 0, 先行: 6, 差し: 18, 追込: 30 },
  unknownGap: 20,
  groupStep: 0.3,  // 同じ組の中で、仮想着順の1つ下ごとに後ろへ(m)
  paceSpread: { high: 1.4, middle: 1, slow: 0.7 },
  lastRunM: 600,   // 残りこの距離から仮想着順の着差へ寄せる
  midShift: 0.2,   // 道中で仮想着順の着差へ寄せておく割合
  lastPow: 1.2,    // 終盤の寄せ方(大きいほどゴール近くで寄せる)
  ratioGap: 36,    // posRatio が 1(最後方)のときの先頭からの差(m)
};
const STYLE_LANE = { 逃げ: 0, 先行: 1, 差し: 2.5, 追込: 3.5 };
const START_PHASE = 0.12;   // スタートから隊列ができるまで(レースの進みの割合)
const START_TAU = 1.2;      // ゲートを出てから速さに乗るまで(秒)
const DEFAULT_SPEED = 16.5; // 1着のタイムが無いときの速さ(m/秒)
const DEFAULT_GAP_SEC = 0.3; // タイムが無いときの1着順あたりの差(秒)
const MAX_LANE = 7;
const START_VIEW = 25; // 隊列の図で、スタート直後に映す長さ(m)
const END_RANK = 1; // この着順の馬がゴールしたら終わり(2026-12-25〜 1着。以前は5着)

const AVOID_STEP = 0.1;   // 重ならないようにずらす位置を計算する間隔(秒)
const AVOID_NEAR = 1.5;   // 前後の差がこれ以内(m)なら内外に1頭分(約1.5m)の間隔を取る
const AVOID_FAR = 4;      // これより離れていればよけない(m)
const AVOID_RETURN = 1;   // よけた馬が元の線へ戻る速さ(1秒に何頭分)
const AVOID_PUSH = 4;     // よけるときの横の速さの上限(1秒に何頭分)
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

export function courseShapeOf(track, courseType, distance) {
  const t = String(track || "").trim();
  const ct = String(courseType || "").includes("ダ") ? "ダート" : "芝"; // 障害は芝
  // surface = 芝/ダート(色分け)。turfStart = 芝スタートのダート戦で、スタートから芝を走る長さ(m。無ければ 0)
  const turfStart = ct === "ダート" ? TURF_START_DIRT[`${t}|${Number(distance)}`] || 0 : 0;
  if (t === "新潟" && ct === "芝" && Number(distance) === 1000) return { straightOnly: true, lap: 1000, straight: 1000, surface: ct, turfStart };
  const s = COURSE_SHAPES[`${t}|${ct}`] || COURSE_SHAPES[`${t}|ダート`] || (JRA_TRACKS.has(t) ? [1700, 350] : [1200, 230]);
  return { straightOnly: false, lap: s[0], straight: s[1], surface: ct, turfStart };
}

// horses: [{ num, waku, style, rank, time }](time は仮想着順のゴールタイム。秒。無ければ null)
// 返り値: { distance, duration, winTime, course, horses, at(t) } … at(t) は t 秒の各馬 { num, x(スタートからの距離 m), gap(先頭からの差 m), lane, done }
export function buildRaceSim({ distance, track, courseType, direction, paceType, horses, params = null }) {
  const P = params ? { ...SIM_PARAMS, ...params } : SIM_PARAMS;
  const D = Number(distance);
  const list = (horses || []).filter((h) => Number(h.rank) > 0);
  if (!(D > 0) || list.length < 2) return null;
  const n = list.length;
  const byRank = [...list].sort((a, b) => a.rank - b.rank);
  const winTime = Number(byRank[0].time) > 0 ? Number(byRank[0].time) : D / DEFAULT_SPEED;
  // 先頭の進んだ距離(2026-12-22〜 ゲートから止まった状態で出て、約 START_TAU 秒で速さに乗る。1着のタイムでちょうど D)。
  // 以前は最初から一定の速さ
  const lossAt = (t) => START_TAU * (1 - Math.exp(-t / START_TAU));
  const v = D / (winTime - lossAt(winTime));
  const leadAt = (t) => v * (t - lossAt(t));
  const timeOf = (h) => (Number(h.time) > 0 && Number(byRank[0].time) > 0 ? Number(h.time) : winTime + (h.rank - 1) * DEFAULT_GAP_SEC);
  const spread = (P.paceSpread[paceType] || 1) * Math.min(1.3, Math.max(0.6, n / 14));
  // 序盤の差: 脚質の位置+同じ脚質の中は仮想着順の上の馬ほど前(1.2m ずつ)
  const groupIdx = new Map();
  const early = new Map();
  for (const h of byRank) {
    // posRatio(近走の最初の角の位置 ÷ 頭数の平均。0〜1)があればそれで、無ければ脚質で
    const ratio = Number(h.posRatio);
    const hasRatio = h.posRatio != null && Number.isFinite(ratio);
    const known = h.style in P.styleGap;
    const base = hasRatio ? ratio * P.ratioGap : known ? P.styleGap[h.style] : P.unknownGap;
    const k = hasRatio ? "r" : known ? h.style : "?";
    const i = groupIdx.get(k) || 0;
    groupIdx.set(k, i + 1);
    early.set(h, (base + i * P.groupStep) * spread);
  }
  const minEarly = Math.min(...early.values());
  const sims = list.map((h) => ({
    num: h.num,
    waku: h.waku,
    style: h.style || null,
    rank: h.rank,
    time: timeOf(h),
    early: early.get(h) - minEarly,
    final: leadAt(timeOf(h)) - D, // ゴールタイムにちょうど D に着く差
    gate: n > 1 ? ((Number(h.num) || 1) - 1) / Math.max(1, Math.max(...list.map((x) => Number(x.num) || 1)) - 1) * MAX_LANE : 0,
    gateFrac: ((Number(h.num) || 1) - 1) / Math.max(1, Math.max(...list.map((x) => Number(x.num) || 1)) - 1), // ゲートの並び(0 = 内・1 = 外)
    // 内外: 近走の位置取りがあれば前の馬ほど内、無ければ脚質で
    lane: h.posRatio != null && Number.isFinite(Number(h.posRatio)) ? Number(h.posRatio) * 3.5 : h.style in STYLE_LANE ? STYLE_LANE[h.style] : 2,
  }));
  const lastFrom = Math.max(START_PHASE + 0.05, 1 - P.lastRunM / D);
  const gapAt = (s, h) => {
    if (s <= START_PHASE) return h.early * smooth(s / START_PHASE);
    if (s >= 1) return h.final;
    // 道中は少しずつ(midShift まで)、残り lastRunM から残りを寄せる
    const w = s < lastFrom
      ? P.midShift * smooth((s - START_PHASE) / (lastFrom - START_PHASE))
      : P.midShift + (1 - P.midShift) * Math.pow(smooth((s - lastFrom) / (1 - lastFrom)), P.lastPow);
    return h.early + (h.final - h.early) * w;
  };
  const laneAt = (s, h) => {
    if (s <= START_PHASE) return h.gate + (h.lane - h.gate) * smooth(s / START_PHASE);
    // 直線(残り約400m)で、仮想着順で前との差を詰める馬ほど外へ
    const straightFrom = 1 - Math.min(0.25, 400 / D);
    if (s > straightFrom && h.early > h.final + 2) return h.lane + 2 * smooth((s - straightFrom) / (1 - straightFrom) * 2);
    return h.lane;
  };
  // 1着の馬がゴールしたところで終える(2026-12-25 ユーザー要望。以前〈2026-12-22〜〉は5着の馬〈5頭未満は最後の馬〉まで)
  const duration = [...sims].sort((a, b) => a.rank - b.rank)[Math.min(END_RANK, sims.length) - 1].time;
  // ずらす前の並び(内外は脚質・位置取りの線)
  const baseRows = (t) => {
    const lead = leadAt(Math.max(0, t));
    const s = Math.min(1, Math.max(0, lead / D));
    // form: ゲートの並びの残り具合(1 = ゲートの中・0 = 隊列ができた。隊列の図の縦の位置に使う)
    const form = 1 - smooth(s / START_PHASE);
    const rows = sims.map((h) => {
      const gap = gapAt(s, h);
      const x = Math.min(D, Math.max(0, lead - gap));
      return { num: h.num, waku: h.waku, rank: h.rank, x, gap, lane: Math.min(MAX_LANE, laneAt(s, h)), gateFrac: h.gateFrac, form, done: x >= D };
    });
    return rows.sort((a, b) => b.x - a.x);
  };
  // 重ならないようにする(2026-12-25 ユーザー要望で作り直し)。レース全体を AVOID_STEP 秒ごとに前から順に置いていく:
  // ・近い馬との間に要る内外の間隔は、前後の差が AVOID_NEAR m 以内で1頭分、AVOID_FAR m まで離れるにつれて 0 へ(近づくほど少しずつよける)
  // ・内にいる馬は内へ、外にいる馬は外へよける(内の柵より内へは行かない)
  // ・よけた馬は、元の線(脚質・位置取りの線。ゲートから位置取りへ移る間も含む)からのずれを1秒に AVOID_RETURN 頭分の速さで戻す。
  //   ゲートを出た直後から効かせる(列ができてから始めると、始まった瞬間にまとめて横へ飛んだ)。求める間隔は列ができるにつれて増やす。ゴールした馬はそのまま
  // 以前はその場で「2.5m 以内で同じ線なら1頭分外」と決めていたため、近づいた瞬間・離れた瞬間に横へ飛んでいた。
  // 先に計算するので、つまみ・角のボタンで飛んでも同じ位置になる
  const needOf = (dx) => (dx <= AVOID_NEAR ? 1 : dx >= AVOID_FAR ? 0 : 1 - (dx - AVOID_NEAR) / (AVOID_FAR - AVOID_NEAR));
  const offSteps = [];
  {
    let cur = new Map();
    for (let i = 0; i * AVOID_STEP <= duration + AVOID_STEP; i++) {
      const rows = baseRows(i * AVOID_STEP);
      const next = new Map();
      const placed = [];
      for (const r of rows) {
        const prevOff = cur.get(r.num) || 0;
        if (r.done) { next.set(r.num, prevOff); continue; }
        let lane = r.lane + prevOff - Math.sign(prevOff) * Math.min(Math.abs(prevOff), AVOID_RETURN * AVOID_STEP);
        for (let pass = 0; pass < 6; pass++) {
          let moved = false;
          for (const p of placed) {
            const need = needOf(Math.abs(p.x - r.x)) * (1 - r.form); // ゲートの中(並びが1頭分より狭い)は求めず、列ができるにつれて
            if (need <= 0 || Math.abs(lane - p.lane) >= need - 1e-9) continue;
            lane = lane < p.lane && p.lane - need >= 0 ? p.lane - need : p.lane + need;
            moved = true;
          }
          if (!moved) break;
        }
        lane = Math.min(MAX_LANE + 2, Math.max(0, lane));
        // よけるときも横へは1秒に AVOID_PUSH 頭分まで(押し合いで一度に動きすぎないように)
        const lim = AVOID_PUSH * AVOID_STEP;
        lane = r.lane + prevOff + Math.max(-lim, Math.min(lim, lane - r.lane - prevOff));
        next.set(r.num, lane - r.lane);
        placed.push({ x: r.x, lane });
      }
      offSteps.push(next);
      cur = next;
    }
  }
  const at = (t) => {
    const rows = baseRows(t);
    const f = Math.max(0, t) / AVOID_STEP, i = Math.min(offSteps.length - 1, Math.floor(f)), j = Math.min(offSteps.length - 1, i + 1), w = f - Math.floor(f);
    for (const r of rows) {
      const o = (offSteps[i].get(r.num) || 0) * (1 - w) + (offSteps[j].get(r.num) || 0) * w;
      r.lane = Math.min(MAX_LANE + 2, Math.max(0, r.lane + o));
    }
    return rows;
  };
  const dir = direction === "左" || direction === "右" ? direction : LEFT_TRACKS.has(String(track || "").trim()) ? "左" : "右";
  const course = { ...courseShapeOf(track, courseType, D), dir };
  // 先頭がその地点に着く時刻(二分法)
  const timeAtLead = (x) => {
    let lo = 0, hi = winTime;
    for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (leadAt(mid) < x) lo = mid; else hi = mid; }
    return hi;
  };
  const corners = cornerPointsOf(course, D).map((c) => ({ ...c, t: timeAtLead(c.x) }));
  return { distance: D, duration, winTime, course, horses: sims, at, corners };
}

// 1角・3角・4角の地点(スタートからの距離。2026-12-22 ユーザー要望。ボタンでその時点へ飛ぶ)。最後の周の角を、ゴール前の直線の手前の
// 曲がり(3角・4角)と、その前の曲がり(1角・2角)の中で近似する(角の通過順と同じ考え方)。スタートより前(距離の5%未満)の角は出さない。直線のコースは無し
export function cornerPointsOf(course, D) {
  if (course.straightOnly) return [];
  const S = course.straight, turn = Math.PI * ((course.lap - 2 * S) / (2 * Math.PI));
  const pts = [
    { label: "1角", x: D - S - turn - S - 0.75 * turn },
    { label: "3角", x: D - S - 0.75 * turn },
    { label: "4角", x: D - S - 0.25 * turn },
  ];
  return pts.filter((p) => p.x >= 0.05 * D);
}

// コース上の点(m)。u はゴールから進む向きに測った長さ(0 = ゴール)。lane は内からの位置(1 = 約1.5m)
// 返り値は楕円の中心を原点、y が上の座標(m)
export function coursePoint(course, u, lane = 0) {
  const off = lane * 1.5 + 2;
  if (course.straightOnly) return { x: u - course.lap / 2, y: -off };
  const S = course.straight;
  const r = (course.lap - 2 * S) / (2 * Math.PI);
  const L = course.lap;
  u = ((u % L) + L) % L;
  let x, y, nx, ny;
  if (u < Math.PI * r) {
    const a = -Math.PI / 2 + u / r;
    nx = Math.cos(a); ny = Math.sin(a);
    x = S / 2 + r * nx; y = r * ny;
  } else if (u < Math.PI * r + S) {
    x = S / 2 - (u - Math.PI * r); y = r; nx = 0; ny = 1;
  } else if (u < 2 * Math.PI * r + S) {
    const a = Math.PI / 2 + (u - Math.PI * r - S) / r;
    nx = Math.cos(a); ny = Math.sin(a);
    x = -S / 2 + r * nx; y = r * ny;
  } else {
    x = -S / 2 + (u - 2 * Math.PI * r - S); y = -r; nx = 0; ny = -1;
  }
  return { x: x + nx * off, y: y + ny * off };
}

// スタートから x m 進んだ馬の、コース上の u(ゴールから進む向き)
const uOf = (sim, x) => (sim.course.straightOnly ? x : sim.course.lap - (sim.distance - x));

const WAKU_COLORS = [null, ["#ffffff", "#1c1b18"], ["#1c1b18", "#ffffff"], ["#d0231c", "#ffffff"], ["#1c4e9c", "#ffffff"],
  ["#f2c40f", "#1c1b18"], ["#2e8b3a", "#ffffff"], ["#f08a1c", "#1c1b18"], ["#f2a0b8", "#1c1b18"]];

// 描画。root の中に canvas と操作の部品を作る。返り値は止める関数(作り直す前に呼ぶ)
export function mountRaceSim(root, sim) {
  if (!root || !sim) return () => {};
  root.innerHTML = `
    <div class="race-sim-controls">
      <button type="button" class="ghost-btn race-sim-play">▶ 再生</button>
      <button type="button" class="ghost-btn race-sim-reset">最初から</button>
      ${(sim.corners || []).map((c, i) => `<button type="button" class="ghost-btn race-sim-corner" data-corner="${i}">${c.label}</button>`).join("")}
      <label>速さ <select class="race-sim-speed"><option value="1">×1</option><option value="2">×2</option><option value="4" selected>×4</option><option value="8">×8</option></select></label>
      <input type="range" class="race-sim-seek" min="0" max="1000" value="0" aria-label="レースの進み">
      <span class="race-sim-info"></span>
    </div>
    <canvas class="race-sim-canvas"></canvas>
    <canvas class="race-sim-strip"></canvas>`;
  const canvas = root.querySelector(".race-sim-canvas");
  const strip = root.querySelector(".race-sim-strip");
  const playBtn = root.querySelector(".race-sim-play");
  const speedSel = root.querySelector(".race-sim-speed");
  const seek = root.querySelector(".race-sim-seek");
  const info = root.querySelector(".race-sim-info");
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(280, Math.min(760, root.clientWidth || 640));
  const c = sim.course;
  const r = c.straightOnly ? 0 : (c.lap - 2 * c.straight) / (2 * Math.PI);
  const spanX = c.straightOnly ? c.lap + 40 : c.straight + 2 * r + 60;
  const spanY = c.straightOnly ? 60 : 2 * r + 60;
  const scale = W / spanX;
  const H = Math.round(spanY * scale);
  // 隊列の図の高さ: ゲートの並び(1頭ずつ縦に)が収まるように頭数で伸ばす
  const SH = Math.max(120, 40 + sim.horses.length * 8);
  for (const [cv, h] of [[canvas, H], [strip, SH]]) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(h * dpr);
    cv.style.width = `${W}px`; cv.style.height = `${h}px`;
  }
  const ctx = canvas.getContext("2d");
  const sctx = strip.getContext("2d");
  ctx.scale(dpr, dpr); sctx.scale(dpr, dpr);
  // 向き(2026-12-22 ユーザー要望で2回変更): 回りに合わせる。左回りはゴール前の直線(下)を左から右へ、右回りは左右を反転して右から左へ走る。
  // 隊列の図も同じ向き(左回りは右が先頭、右回りは左が先頭)。途中は「どちらも左から右へ(右回りは上下反転)」だった
  const mirror = c.dir === "右";
  const toScreen = (p) => ({ x: W / 2 + (mirror ? -p.x : p.x) * scale, y: H / 2 - p.y * scale });

  const dot = (g, x, y, rad, h) => {
    const [bg, ink] = WAKU_COLORS[Number(h.waku)] || ["#888", "#fff"];
    g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2);
    g.fillStyle = bg; g.fill(); g.lineWidth = 1; g.strokeStyle = "#555"; g.stroke();
    g.fillStyle = ink; g.font = `bold ${Math.round(rad * 1.15)}px sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(String(h.num ?? ""), x, y + 0.5);
  };

  // 芝・ダートの色(2026-12-24 ユーザー要望)。芝スタートのダート戦は、スタートから芝の部分だけ芝の色
  const surfaceAt = (x) => (x < (c.turfStart || 0) ? "芝" : c.surface === "ダート" ? "ダート" : "芝");
  const drawTrack = () => {
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = "round";
    // u0 から len m ぶんの道(既定は1周)
    const pathOf = (lane, u0 = 0, len = c.lap) => {
      ctx.beginPath();
      const steps = Math.max(8, Math.round((240 * len) / c.lap));
      for (let i = 0; i <= steps; i++) {
        const p = toScreen(coursePoint(c, u0 + (len * i) / steps, lane));
        if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      }
    };
    const bandWidth = Math.max(12, 18 * scale);
    pathOf(4.5);
    ctx.strokeStyle = SURFACE_COLORS[surfaceAt(Infinity)].band;
    ctx.lineWidth = bandWidth;
    ctx.stroke();
    if (c.turfStart > 0) {
      ctx.lineCap = "butt";
      pathOf(4.5, uOf(sim, 0), Math.min(c.turfStart, sim.distance));
      ctx.strokeStyle = SURFACE_COLORS.芝.band; ctx.lineWidth = bandWidth; ctx.stroke();
      ctx.lineCap = "round";
    }
    pathOf(-1.3); ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.stroke();
    // ゴール(赤)とスタート(青)
    const mark = (u, color, label) => {
      const a = toScreen(coursePoint(c, u, -1.3)), b = toScreen(coursePoint(c, u, 10));
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = color; ctx.font = "11px sans-serif"; ctx.textAlign = "center"; ctx.fillText(label, b.x, b.y + (b.y > H / 2 ? 10 : -6));
    };
    mark(uOf(sim, 0), "#1c4e9c", "スタート");
    mark(0, "#d0231c", "ゴール");
  };

  // 隊列の図の向き(2026-12-22 ユーザー要望。中継のように): 先頭の馬が画面の上で右へ進んでいれば右が先頭、左へ進んでいれば左が先頭。
  // 曲がりで向きが変わると、約0.6秒かけて図を裏返す(途中は真ん中に寄って入れ替わる)。stripDir: 1 = 右が先頭・-1 = 左が先頭
  let stripDir = null;
  const travelDirAt = (x) => {
    const a = toScreen(coursePoint(c, uOf(sim, x), 0)), b = toScreen(coursePoint(c, uOf(sim, x) + 5, 0));
    const dx = b.x - a.x, len = Math.hypot(dx, b.y - a.y) || 1;
    return dx / len > 0.35 ? 1 : dx / len < -0.35 ? -1 : 0; // ほぼ縦に進む間(曲がりの途中)は前の向きのまま
  };
  const drawFrame = (t, dtReal = null) => {
    drawTrack();
    const rows = sim.at(t);
    for (const h of [...rows].reverse()) {
      const p = toScreen(coursePoint(c, uOf(sim, h.x), h.lane));
      dot(ctx, p.x, p.y, Math.max(6, Math.min(9, 7 * (W / 640))), h);
    }
    // 隊列(先頭からの差。横は m、縦は内外)
    sctx.clearRect(0, 0, W, SH);
    const leadX = Math.max(...rows.map((h) => h.x));
    // 見る位置: 先頭が START_VIEW m 進むまではスタートの地点を後ろの端に置き、ゲートから馬が出ていくように見せる(2026-12-22)。その後は先頭に付いていく
    const cam = Math.max(leadX, START_VIEW);
    const maxGap = Math.max(START_VIEW, ...rows.map((h) => cam - h.x));
    const pad = 22;
    const want = travelDirAt(Math.min(sim.distance - 1, leadX)) || (stripDir != null ? Math.sign(stripDir) || 1 : mirror ? -1 : 1);
    if (stripDir == null || dtReal == null) stripDir = want; // 最初・つまみで動かしたときはすぐ合わせる
    else stripDir += Math.max(-1, Math.min(1, want - stripDir)) * Math.min(1, dtReal / 0.3);
    const gx = (g) => W / 2 + stripDir * (W / 2 - pad - ((W - 2 * pad) * g) / maxGap);
    // 地面の色: 芝・ダート。芝スタートのダート戦は、芝の部分(スタートからの距離が turfStart 未満 = 先頭からの差が cam − turfStart より大きい所)だけ芝の色
    sctx.fillStyle = SURFACE_COLORS[surfaceAt(Infinity)].ground; sctx.fillRect(0, 0, W, SH);
    if (c.turfStart > 0 && cam - c.turfStart < maxGap) {
      const a = Math.max(0, Math.min(W, gx(cam - c.turfStart))), b = stripDir > 0 ? 0 : W; // 境目が先頭より前なら図の端まで芝
      sctx.fillStyle = SURFACE_COLORS.芝.ground; sctx.fillRect(Math.min(a, b), 0, Math.abs(a - b), SH);
    }
    sctx.strokeStyle = "#ddd"; sctx.lineWidth = 1; sctx.fillStyle = "#888"; sctx.font = "10px sans-serif"; sctx.textAlign = "center";
    const stepM = maxGap > 60 ? 20 : maxGap > 30 ? 10 : 5;
    for (let g = 0; g <= maxGap; g += stepM) {
      const x = gx(g);
      sctx.beginPath(); sctx.moveTo(x, 14); sctx.lineTo(x, SH - 4); sctx.stroke();
      sctx.fillText(g === 0 ? "先頭" : `${g}m`, x, 10);
    }
    // スタートの線(見える間だけ)
    if (cam <= maxGap) {
      const sx = gx(cam);
      sctx.strokeStyle = "#1c4e9c"; sctx.lineWidth = 2; sctx.beginPath(); sctx.moveTo(sx, 14); sctx.lineTo(sx, SH - 4); sctx.stroke();
      sctx.fillStyle = "#1c4e9c"; sctx.fillText("スタート", sx, SH - 6);
    }
    // 縦: ゲートの中はゲートの並び(内が上)、隊列ができるにつれて内外の位置へ
    const laneY = (h) => 24 + Math.min(MAX_LANE + 2, h.lane) * ((SH - 40) / (MAX_LANE + 2));
    const gateY = (h) => 22 + (h.gateFrac || 0) * (SH - 40);
    for (const h of rows) dot(sctx, gx(cam - h.x), gateY(h) * h.form + laneY(h) * (1 - h.form), 7, h);
    const rest = Math.max(0, sim.distance - leadX);
    info.textContent = t >= sim.duration ? "ゴール" : `残り ${Math.ceil(rest / 10) * 10}m・${t.toFixed(1)}秒`;
    seek.value = String(Math.round((t / sim.duration) * 1000));
  };

  let t = 0, playing = false, raf = 0, last = 0, stopped = false;
  const loop = (now) => {
    if (stopped || !root.isConnected) return;
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    t = Math.min(sim.duration, t + dt * Number(speedSel.value || 4));
    drawFrame(t, dt);
    if (t >= sim.duration) { playing = false; playBtn.textContent = "▶ 再生"; return; }
    raf = requestAnimationFrame(loop);
  };
  const play = () => {
    if (t >= sim.duration) t = 0;
    playing = true; last = 0; playBtn.textContent = "⏸ 一時停止";
    raf = requestAnimationFrame(loop);
  };
  const pause = () => { playing = false; cancelAnimationFrame(raf); playBtn.textContent = "▶ 再生"; };
  playBtn.addEventListener("click", () => (playing ? pause() : play()));
  root.querySelector(".race-sim-reset").addEventListener("click", () => { pause(); t = 0; drawFrame(0); });
  // 角のボタン: 先頭がその角に着いた時点の並びへ飛ぶ(一時停止する)
  root.querySelectorAll(".race-sim-corner").forEach((btn) => btn.addEventListener("click", () => {
    pause(); t = sim.corners[Number(btn.dataset.corner)].t; drawFrame(t);
    info.textContent = `${sim.corners[Number(btn.dataset.corner)].label}・${info.textContent}`;
  }));
  seek.addEventListener("input", () => { pause(); t = (Number(seek.value) / 1000) * sim.duration; drawFrame(t); });
  drawFrame(0); // 自動では再生しない(押したときだけ)
  return () => { stopped = true; cancelAnimationFrame(raf); };
}
