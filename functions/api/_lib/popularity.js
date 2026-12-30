// 予想人気・予想オッズの目安(2026-12-07 ユーザー要望・仕様確認済み)。仕様は docs/design/screens.md「予想人気・予想オッズ」。
// 過去のレースの「レース前の材料 → 実際の単勝人気の並び」から式を作り、出走馬の人気の順位を予想する。
//   式: 馬ごとの点 s = w・特徴。レースの中で 1番人気・2番人気・3番人気を順に選ぶ確率をソフトマックスで表し(Plackett-Luce)、
//       過去のレースの実際の並びが一番起きやすくなる w をニュートン法で求める。予想人気 = s の大きい順。
//   特徴(popularityFeatures): 総合推奨馬の8要素の点・軸指数・相手指数・騎手の格と腕・近3走の人気と着順(版1)。
//     版2(2026-12-07 同日。ユーザー要望「手持ちで作れる情報は全て」): 近走の勝ち馬との時計差・昇級/降級(前走のクラス→今回)・
//     前走からの日数(休み明け)・距離/芝ダ/競馬場の替わり・乗り替わり(と乗り替わり先の騎手の格)・調教師と父(過去の人気の付き方の平均)
//   オッズの目安: 「中央地方×頭数帯×人気」ごとの、過去にその人気で勝った馬の単勝の中央値を、予想人気に当てる
//     (各馬のオッズの記録が無いため。勝ち馬の単勝しか分からない)。
// 手元の試算(2026-12-07。2025年までで作り2026年の7,807レースで測る): 予想1位が実際の1番人気 49.2%(中央 53.3%・地方 46.4%)、
//   予想1位が3番人気以内 84.1%、人気の順位の誤差 平均1.88。勝ち馬のオッズの目安は実際の0.5〜2倍に63%(中央70%・地方59%)。
//   材料を指数だけ・前走の人気だけにすると 1番人気 42%・40% に落ちた。オッズを式の割合から直接出す方法(0.8÷割合)は外れが大きかった。
//   版2 の試算は docs/design/screens.md「予想人気・予想オッズ」
// 夜間の計算(scripts/pace-nightly.mjs の 2a。推奨馬比較と同じ採点のついで)が式を作り、POST /api/cron/pick-stats で
// app_settings の1行(key = popularity_model)に保存する。予想登録画面の race-factors が読んで当てはめる(主キーで1行。2分使い回し)。
import { readSetting, saveComputedSetting } from "./app-settings.js";
import { memoized } from "./memo-cache.js";
import { finishFromScores } from "../../../public/finish-calc.js";
import { FACTOR_KEYS } from "./race-factors.js";
import { RACE_CLASSES, raceClassOf } from "./race-classification.js";
import { JRA_TRACKS, isFillyOnlyRace, FILLY_LEVEL_DOWN, openGradeStepOf } from "../../../public/race-class.js";
import { timeTextToSeconds } from "./graded-race-search.js";
import { trainerAliasKeyOf } from "./trainer-alias.js";

export const POPULARITY_KEY = "popularity_model";
// 3(2026-12-24): クラスにオープンの中の格の段(OP〜G1)を足し、仮想着順で「前走で人気より着順が良かった」をプラスにしない。
// 上げると式を作り直すまで予想人気・仮想着順が出なくなる(今すぐ計算で作り直す)。2026-12-23 の牝馬限定の変更では上げなかった
// 4(2026-12-28): 近3走でいちばん高い格を足す(海外の「国内G1より上」は 10)。
// 5(2026-12-28 同日): 「前走の着順 ÷ 頭数 × 前走の格が今回より何段上か(2段で1)」を足す(格の高いレースでの負けを軽く見る。重みは学ぶ)
// 7(2026-12-30): 条件戦の段を対照表(_lib/class-levels.js)から。地方の A・B・C級も分かるようになり、中央 → 地方が「降級」として効く
export const POPULARITY_VERSION = 7;
// クラスの段が分からない印(2026-12-30 までは −1。地方の C級等の段がマイナスになりうるため変えた)
export const CLS_UNKNOWN = -99;
const clsKnownOf = (v) => Number.isFinite(v) && v > CLS_UNKNOWN + 1;
const PL_DEPTH = 3; // 何番人気まで並びを学ぶか(1〜6で試し、ほぼ同じ。3にした)
const PREV_RUNS = 3;
const MIN_RACES = 1000;
const ODDS_MIN_SAMPLES = 5;
const MAX_RANK = 18;
const ENC_MIN_RUNS = 5; // 調教師・父の平均を使う最低の出走数
const ENC_SHRINK = 20; // 調教師・父の平均を全体の平均へ寄せる強さ(出走数がこの数のとき半分寄せる)
const ENC_MAX_KEYS = 3000; // 保存する調教師・父の数の上限(多い順。1行の大きさを抑える)

// 新馬未勝利 0・1勝 1・2勝 2・3勝 3・オープンは OP 4・L 5・G3 6・G2 7・G1 8(2026-12-24 ユーザー要望「G1・G2・G3・L・OP にしっかり差を」。
// og = オープンの中の格の段 0〜4〈海外の「国内G1より上」は 6 → 段 10〉。public/race-class.js の openGradeStepOf)、分からなければ -1。
// 牝馬限定のオープン以上は FILLY_LEVEL_DOWN(0.5)下げる(2026-12-23 ユーザー要望。前走 牝馬限定の重賞 → 今回 混合の重賞は少し「昇級」。
// docs/design/race-class.md「牝馬限定の重賞」)
// lv(2026-12-30): 条件戦の段(ctx.condLevelOf・ctx.condLevelOfRun。_lib/class-levels.js の対照表)。あればそれを使う
const clsLevel = (c, filly = false, og = 0, lv = null) => {
  if (Number.isFinite(lv)) return lv;
  const i = RACE_CLASSES.indexOf(c);
  if (i < 0) return CLS_UNKNOWN;
  if (c !== "open") return i;
  return i + (Number(og) > 0 ? Number(og) : 0) - (filly ? FILLY_LEVEL_DOWN : 0);
};
// 仮想着順の勝ちタイムのクラスの物差しのキー(2026-12-24〜 クラスの段 hist.cls〈牝馬限定は .5〉。分からなければ ""。
// 以前は "open"・"open_f"(牝馬限定のオープン以上)などのクラス名だった)
// 地方の条件戦(OP より下)は中央と分けて "NL"(2026-12-30。物差しはその競馬場の平均との差なので、同じ段でも中央と地方では意味が違う)
const clsKeyOfLevel = (level, race) => (clsKnownOf(level) ? `${level < 4 && race && !JRA_TRACKS.includes(String(race.track || "").trim()) ? "N" : ""}L${level}` : "");
// 物差しの無い段は、牝馬限定 → 混合の同じ格 → (オープン以上なら)OP の順で代わりを使う
function clsSecOf(fin, race, level) {
  const tries = [level];
  if (clsKnownOf(level)) { tries.push(Math.ceil(level)); if (level >= 4) tries.push(4); }
  for (const l of tries) {
    const v = fin.cls?.[`${race.course_type}|${clsKeyOfLevel(l, race)}`];
    if (v != null) return v;
  }
  return 0;
}
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

// 近走の材料(2026-12-07)。runs: その馬の戦績 [{ race_id, race_date, race_number, status, finish_position, win_popularity, time_text,
//   distance, course_type, track, jockey }]、race: 今回のレース(race_date・distance・course_type・track・race_name・class_flags)、
//   jockey: 今回の騎手、ctx: createFactorContext の戻り値(頭数・勝ちタイム・クラス・騎手名のキー)。
// → { prev: [[人気, 着順, 頭数, 勝ち馬との時計差(秒。分からなければ -1), クラス(CLS_UNKNOWN は不明)], ...新しい順に3走], days: 前走からの日数(-1 は無し),
//     dd: 前走との距離の差(m), ctc: 芝ダが替わった, tc: 競馬場が替わった, sj: 前走と同じ騎手(1)・替わった(0)・前走無し(-1), cls: 今回のクラス }
// サーバー(_lib/race-signals.js)と夜間の計算(_lib/pick-stats.js)で共用
export function popularityHistoryOf(runs, race, jockey, ctx) {
  const date = String(race.race_date);
  const list = (runs || [])
    .filter((x) => String(x.race_date) < date && (x.status === "finished" || x.status === "stopped"))
    .sort((a, b) => String(b.race_date).localeCompare(String(a.race_date)) || Number(b.race_number) - Number(a.race_number))
    .slice(0, PREV_RUNS);
  const prev = list.map((x) => {
    const info = ctx.flatById.get(Number(x.race_id));
    const t = timeTextToSeconds(x.time_text);
    // 勝ちタイム: 結果の勝ち馬の時計、無ければ海外のレースの勝ちタイム(races.win_time_text。2026-12-28。勝ち馬が外国の馬で結果が無いため)
    const win = info?.win > 0 ? info.win : timeTextToSeconds(x.win_time_text);
    const diff = t > 0 && win > 0 ? Math.round(Math.min(Math.max(t - win, 0), 5) * 10) / 10 : -1;
    return [Number(x.win_popularity) || 0, Number(x.finish_position) || 0, Number(ctx.fieldSizeByRace.get(Number(x.race_id))) || 0, diff, clsLevel(info?.cls, Boolean(info?.fo), info?.og, ctx.condLevelOfRun ? ctx.condLevelOfRun(info) : null)];
  });
  const last = list[0];
  const jkNow = jockey ? ctx.keyOf(jockey) : "";
  // 近3走で一番高い Rt(レーティング。2026-12-24。JRA の重賞の結果にだけ載る。重賞の予想人気の補正 rtAdjustOf の材料)
  const rts = list.map((x) => Number(x.rating)).filter((v) => v > 0);
  const narStep = ctx.narStepOf ? ctx.narStepOf(race) : null;
  return {
    prev,
    days: last ? daysBetween(String(last.race_date), date) : -1,
    dd: last ? Math.abs(Number(race.distance) - Number(last.distance)) || 0 : 0,
    ctc: last && String(last.course_type || "").trim() !== String(race.course_type || "").trim() ? 1 : 0,
    tc: last && String(last.track || "").trim() !== String(race.track || "").trim() ? 1 : 0,
    sj: !last ? -1 : jkNow && last.jockey && ctx.keyOf(last.jockey) === jkNow ? 1 : 0,
    // 今回の格の段: 結果のあるレースは集計用キャッシュの値(重賞一覧で当てた格)、無ければ条件・レース名の文字と race.graded から
    // 地方の重賞(2026-12-28)は管理画面の一覧と段(ctx.narStepOf。_lib/nar-grades.js)が先。
    // 中央・海外の段は管理画面で直した段(2026-12-29。集計用キャッシュの値は ctx.flatById で直し済み、無ければ ctx.remapOg で直す)
    cls: narStep != null ? clsLevel("open", isFillyOnlyRace(race), narStep)
      : clsLevel(raceClassOf(race), isFillyOnlyRace(race), ctx.flatById.get(Number(race.id))?.og ?? (raceClassOf(race) === "open" ? (ctx.remapOg ? ctx.remapOg(race.track, openGradeStepOf(race)) : openGradeStepOf(race)) : 0),
        ctx.condLevelOf ? ctx.condLevelOf(race) : null),
    rt: rts.length ? Math.max(...rts) : null,
  };
}

// 調教師・父のキー(馬情報 horses の trainer・sire。無ければ null)
export function popularityPedigreeOf(horse) {
  const tr = horse?.trainer ? trainerAliasKeyOf(horse.trainer) : "";
  const sr = horse?.sire ? String(horse.sire).replace(/[\s　]+/g, "") : "";
  return { tr: tr || null, sr: sr || null };
}

// 式の材料(1頭分): { ax, pa, f: 8要素の点(データ無しは null。FACTOR_KEYS の順), jk: [格, 腕] | null, hist: popularityHistoryOf の戻り値,
//   tr・sr: 調教師・父のキー | null }
export function popularityInputOf(factors, axis, partner, hist, pedigree = null) {
  return {
    ax: Math.round(axis * 10) / 10,
    pa: Math.round(partner * 10) / 10,
    f: FACTOR_KEYS.map((k) => (factors[k] && !factors[k].missing ? factors[k].score : null)),
    jk: Array.isArray(factors.jockey?.parts) && !factors.jockey?.missing ? factors.jockey.parts : null,
    hist: hist || { prev: [], days: -1, dd: 0, ctc: 0, tc: 0, sj: -1, cls: CLS_UNKNOWN },
    tr: pedigree?.tr || null,
    sr: pedigree?.sr || null,
  };
}

const lg = (v) => Math.log(Math.max(1, v));
const z = (v) => (v == null ? 0 : (v - 50) / 10);

// 特徴の並びの中の「前走で人気より着順が良かった」(lg(前走の人気)−lg(前走の着順))の位置。仮想着順ではプラスにしない(2026-12-24)
export const BEAT_POP_INDEX = 31;

// 格を考えた着順(2026-12-29 ユーザー要望「G1+ の5着と Jpn1 の1着では G1+ の5着の方が意味がある、となるような係数に」)。
// 近走の着順の割合(着順 ÷ 頭数)を、その走の格が今回より1段上なら CLASS_FINISH_STEP だけよく、1段下なら同じだけ悪く扱い、
// 着順に戻す(1着〜頭数の間)。今回・その走の格のどちらかが分からなければそのまま。
// 0.3 の理由: 東京大賞典(段 8)で、前走 G1+(段 10)7頭の5着 → 0.71 − 0.6 = 0.11(1着相当)、前走 Jpn1(段 7.4)12頭の1着 → 0.08 + 0.18 = 0.26(約3着相当)。
//   この順になるのは 0.25 より大きいとき。国内では「G1 の16頭の5着は G3 では勝ち馬並み」「3勝クラスの1着は OP では16頭の6着相当」。
// 着順の材料(着順・着順の割合・人気より着順が良かったか)はすべてこの着順を使う。式の重みは国内のデータで学ぶが、材料の時点で順序が決まる
export const CLASS_FINISH_STEP = 0.3;
export function classAdjustedFinish(x, curCls) {
  if (!x || !(x[1] > 0) || !(x[2] > 0)) return x && x[1] > 0 ? x[1] : 0;
  const fin = Math.min(x[1], x[2]);
  if (!clsKnownOf(curCls) || !clsKnownOf(x[4])) return fin;
  const ratio = fin / x[2] - CLASS_FINISH_STEP * (x[4] - curCls);
  return Math.min(x[2], Math.max(1, ratio * x[2]));
}

// 材料 → 特徴の数の並び。enc: 調教師・父の平均({ tr: { キー: 値 }, sr: {...} }。値は人気の付き方〈1番人気=1・最下位=0〉の平均−0.5)。
// 順番を変えたら POPULARITY_VERSION を上げる
export function popularityFeatures(h, enc = null) {
  const hist = h.hist || {};
  const [p1, p2, p3] = hist.prev || [];
  const pv = (x) => (x && x[0] > 0 ? lg(x[0]) : 0);
  const pm = (x) => (x && x[0] > 0 ? 0 : 1);
  const af = (x) => classAdjustedFinish(x, hist.cls); // 格を考えた着順(0 = 着順なし)
  const fn = (x) => (x && x[1] > 0 ? lg(af(x)) : 0);
  const df = (x) => (x && x[3] >= 0 ? Math.min(x[3], 3) : 0);
  const dm = (x) => (x && x[3] >= 0 ? 0 : 1);
  const f = h.f || [];
  const jkClass = h.jk ? z(h.jk[0]) : 0;
  const clsKnown = clsKnownOf(hist.cls) && p1 && clsKnownOf(p1[4]);
  const clsUp = clsKnown ? hist.cls - p1[4] : 0; // 正 = 昇級、負 = 降級
  const days = hist.days >= 0 ? hist.days : null;
  const debut = !p1;
  const trV = h.tr && enc?.tr?.[h.tr] != null ? enc.tr[h.tr] : null;
  const srV = h.sr && enc?.sr?.[h.sr] != null ? enc.sr[h.sr] : null;
  const clsList = (hist.prev || []).map((x) => (x ? x[4] : CLS_UNKNOWN)).filter(clsKnownOf);
  const bestCls = clsList.length ? Math.max(...clsList) : null;
  return [
    // 版1
    z(h.ax), z(h.pa),
    ...FACTOR_KEYS.map((_, i) => z(f[i] ?? null)),
    ...FACTOR_KEYS.map((_, i) => (f[i] == null ? 1 : 0)),
    jkClass, h.jk ? z(h.jk[1]) : 0, h.jk ? 0 : 1,
    pv(p1), pm(p1), p1 && p1[0] > 0 && p1[2] > 0 ? p1[0] / p1[2] : 0, fn(p1), p1 && p1[1] > 0 && p1[2] > 0 ? af(p1) / p1[2] : 0,
    pv(p2), pm(p2), fn(p2), pv(p3), pm(p3),
    p1 && p1[0] > 0 && p1[1] > 0 ? lg(p1[0]) - lg(af(p1)) : 0, // 前走で人気より(格を考えた)着順が良かった
    // 版2: 勝ち馬との時計差(前走・2走前。秒、3秒まで)
    df(p1), dm(p1), df(p2), dm(p2),
    // 昇級・降級(前走のクラス→今回。どちらか分からなければ 0 と印)
    Math.max(clsUp, 0), Math.max(-clsUp, 0), clsKnown ? 0 : 1,
    // 前走からの日数(休み明け)
    days != null ? Math.log1p(days) / 3 : 0, days != null && days >= 180 ? 1 : 0, days != null && days <= 14 ? 1 : 0,
    // 距離・芝ダ・競馬場の替わり
    Math.min(Number(hist.dd) || 0, 1200) / 400, hist.ctc ? 1 : 0, hist.tc ? 1 : 0,
    // 乗り替わり(と乗り替わり先の騎手の格)
    hist.sj === 0 ? 1 : 0, hist.sj === 0 ? jkClass : 0,
    // 調教師・父(新馬は別に効かせる)
    trV ?? 0, trV == null ? 1 : 0, srV ?? 0, srV == null ? 1 : 0, debut ? srV ?? 0 : 0, debut ? trV ?? 0 : 0,
    // 版4: 近3走でいちばん高い格(OP 4 を 0 とし2段で1。今回の格が分からないレースでも前走の格の高さが効く)
    bestCls != null ? (bestCls - 4) / 2 : 0, bestCls == null ? 1 : 0,
    // 版5 の「格の高い前走での着順」(前走の着順 ÷ 頭数 × 何段上か ÷ 2)は版6で外した(学んだ重みがマイナスになり、格の高いレースでの負けを
    // 軽く見る働きをしなかった。今は着順そのものを格を考えた着順〈classAdjustedFinish〉にしている)
  ];
}

// 調教師・父ごとの人気の付き方の平均(全体の平均へ寄せる)。races: buildPopularityModel と同じ
function buildEncodings(races) {
  const sums = { tr: new Map(), sr: new Map() };
  for (const r of races) {
    const n = r.horses.length;
    for (const h of r.horses) {
      const v = n > 1 ? 1 - (h.pop - 1) / (n - 1) - 0.5 : 0;
      for (const k of ["tr", "sr"]) {
        const key = h.input[k];
        if (!key) continue;
        const cur = sums[k].get(key) || [0, 0];
        cur[0] += v;
        cur[1]++;
        sums[k].set(key, cur);
      }
    }
  }
  const enc = {};
  for (const k of ["tr", "sr"]) {
    const rows = [...sums[k]].filter(([, [, c]]) => c >= ENC_MIN_RUNS).sort((a, b) => b[1][1] - a[1][1]).slice(0, ENC_MAX_KEYS);
    enc[k] = Object.fromEntries(rows.map(([key, [s, c]]) => [key, Math.round((s / (c + ENC_SHRINK)) * 1000) / 1000]));
  }
  return enc;
}

// Plackett-Luce(上位 PL_DEPTH 頭)の重み。data: [{ X: [特徴の並び...], pop: [人気...] }]
function fitPlackettLuce(data, ridge = 1e-2, iterations = 30, depth = PL_DEPTH) {
  const dim = data[0].X[0].length;
  let w = new Array(dim).fill(0);
  for (let it = 0; it < iterations; it++) {
    const g = new Array(dim).fill(0);
    const H = Array.from({ length: dim }, (_, a) => Array.from({ length: dim }, (_, b) => (a === b ? ridge : 0)));
    for (const { X, pop } of data) {
      const order = pop.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      const s = X.map((x) => x.reduce((t, v, i) => t + v * w[i], 0));
      let rest = order.slice();
      for (let k = 0; k < Math.min(depth, order.length - 1); k++) {
        const m = Math.max(...rest.map((i) => s[i]));
        const e = rest.map((i) => Math.exp(s[i] - m));
        const Z = e.reduce((a, b) => a + b, 0);
        const mu = new Array(dim).fill(0);
        rest.forEach((i, j) => { const q = e[j] / Z; for (let a = 0; a < dim; a++) mu[a] += q * X[i][a]; });
        const c = order[k];
        for (let a = 0; a < dim; a++) g[a] += X[c][a] - mu[a];
        rest.forEach((i, j) => {
          const q = e[j] / Z;
          for (let a = 0; a < dim; a++) {
            const da = X[i][a] - mu[a];
            if (!da) continue;
            for (let b = a; b < dim; b++) H[a][b] += q * da * (X[i][b] - mu[b]);
          }
        });
        rest = rest.filter((i) => i !== c);
      }
    }
    for (let a = 0; a < dim; a++) { g[a] -= ridge * w[a]; for (let b = 0; b < a; b++) H[a][b] = H[b][a]; }
    const A = H.map((row, i) => [...row, g[i]]);
    for (let c = 0; c < dim; c++) {
      let p = c;
      for (let r = c + 1; r < dim; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      if (Math.abs(A[c][c]) < 1e-12) continue;
      for (let r = 0; r < dim; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let j = c; j <= dim; j++) A[r][j] -= f * A[c][j];
      }
    }
    const step = A.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[dim] / row[i]));
    w = w.map((v, i) => v + step[i]);
    if (step.every((s) => Math.abs(s) < 1e-6)) break;
  }
  return w;
}

const fieldBand = (n) => (n <= 8 ? 0 : n <= 12 ? 1 : n <= 15 ? 2 : 3);
const oddsKey = (local, n, rank) => `${local ? 1 : 0}|${fieldBand(n)}|${Math.min(rank, MAX_RANK)}`;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

// ---- オッズの目安(2026-12-07 ユーザー指摘で変更) ----
// 以前は「中央地方×頭数帯×予想人気の順位」ごとの過去の勝ち馬の単勝の中央値を当てていたため、どのレースでもほぼ同じ数字になり
// (人気が拮抗しそうなレースでも同じ)、順位ごとに別々の標本の中央値なので「11番人気 115倍・12番人気 90倍」のような逆転も起きた。
// 今は予想人気の点 s から各馬の勝つ見込み q = softmax(β・s) を出し、オッズ = 払戻率 0.8 ÷ q(1.0〜999.9倍)。
// β は中央・地方ごとに、過去のレースの勝ち馬の q が一番大きくなる値(最尤)を 0.02〜2 から選ぶ(式の1行の ob)。
// 点の差が小さいレースは近いオッズに、大きいレースは本命が低く穴が高くなり、順位とオッズが逆転しない。
// 試算(7/31までで作り 8/1〜12/6 の 3,455レース): 勝ち馬のオッズの目安が実際の 0.5〜2倍に入る 62.5%(中央 70.8%・地方 58.0%)。
//   以前の方法 63.3%(中央 70.4%・地方 59.5%)とほぼ同じ。予想1位のオッズは 1.8〜4.5倍(10〜90%)に散らばる(以前は頭数帯ごとにほぼ一定)。
//   β を勝ち馬の単勝に直接合わせると勝ち馬では 66.6% になったが、全頭の 1÷オッズ の合計が 2.15 になり(払戻率 47% 相当)全体に低すぎるため採らなかった
const ODDS_TAKE = 0.8;
function fitOddsBeta(scored) {
  let best = null;
  for (let beta = 0.02; beta <= 2.0001; beta += 0.02) {
    let ll = 0;
    for (const { s, wi } of scored) {
      const m = Math.max(...s);
      ll += beta * (s[wi] - m) - Math.log(s.reduce((t, v) => t + Math.exp(beta * (v - m)), 0));
    }
    if (!best || ll > best.ll) best = { beta: Math.round(beta * 100) / 100, ll };
  }
  return best?.beta ?? null;
}

// races: [{ local, n: 頭数, tan: 勝ち馬の単勝の払戻(100円あたり。無ければ 0), horses: [{ input: popularityInputOf の戻り値, pop: 実際の人気, fin: 着順 }] }]
// (全頭の人気があるレースだけ渡す)→ 保存する形 { v, w, odds: { "地方|頭数帯|人気": 単勝の中央値 }(ob が無い古い式の予備), ob: { 0: 中央のβ, 1: 地方のβ }, enc: { tr, sr }, races } | null
export function buildPopularityModel(races) {
  const usable = (races || []).filter((r) => r && r.horses?.length >= 5 && r.horses.every((h) => h.pop > 0));
  if (usable.length < MIN_RACES) return null;
  const enc = buildEncodings(usable);
  const w = fitPlackettLuce(usable.map((r) => ({ X: r.horses.map((h) => popularityFeatures(h.input, enc)), pop: r.horses.map((h) => h.pop) })));
  if (!w.every(Number.isFinite)) return null;
  const samples = new Map();
  for (const r of usable) {
    const winner = r.horses.find((h) => h.fin === 1);
    if (!winner || !(r.tan > 0)) continue;
    const k = oddsKey(r.local, r.n, winner.pop);
    if (!samples.has(k)) samples.set(k, []);
    samples.get(k).push(r.tan / 100);
  }
  const odds = {};
  for (const [k, v] of samples) if (v.length >= ODDS_MIN_SAMPLES) odds[k] = Math.round(median(v) * 10) / 10;
  const wr = w.map((x) => Math.round(x * 1e6) / 1e6);
  const ob = {};
  for (const local of [false, true]) {
    const scored = usable.filter((r) => !!r.local === local).map((r) => ({
      s: r.horses.map((h) => popularityFeatures(h.input, enc).reduce((t, v, i) => t + v * wr[i], 0)),
      wi: r.horses.findIndex((h) => h.fin === 1),
    })).filter((x) => x.wi >= 0);
    const beta = scored.length >= 100 ? fitOddsBeta(scored) : null;
    if (beta) ob[local ? 1 : 0] = beta;
  }
  return { v: POPULARITY_VERSION, w: wr, odds, ob, enc, races: usable.length, rt: buildRtAdjust(usable, wr, enc) };
}

// ---- 重賞の Rt の補正(2026-12-24 ユーザー要望「Rt が出るのは重賞だけなので、重賞の予想人気の精度が上がればいい」・仕様確認済み) ----
// 重賞(G3 以上。クラスの段 hist.cls が 5.5 以上 = G3牝 以上)で、出走馬の3頭以上に近3走の Rt があるレースだけ、
// 点 s' = c × s + a × (Rt − 出走馬の Rt の平均)÷ 5 + b × (Rt が無い) にする。c・a・b は過去のそういう重賞の実際の人気の並びから学ぶ。
// そういう重賞が RT_MIN_RACES に届くまでは学ばず使わない(w: null。races に今の数)。Rt は 2026-12-12 から取り込み始めたため少ない
const RT_MIN_RACES = 100;
const RT_MIN_HORSES = 3;
const RT_MIN_CLS = 5.5;
const isRtRace = (inputs) => (inputs[0]?.hist?.cls ?? -1) >= RT_MIN_CLS && inputs.filter((h) => h?.hist?.rt > 0).length >= RT_MIN_HORSES;
function rtFeaturesOf(inputs, s) {
  const rts = inputs.map((h) => h?.hist?.rt).filter((v) => v > 0);
  const mean = rts.reduce((a, b) => a + b, 0) / rts.length;
  return inputs.map((h, i) => (h?.hist?.rt > 0 ? [s[i], (h.hist.rt - mean) / 5, 0] : [s[i], 0, 1]));
}
function buildRtAdjust(usable, w, enc) {
  const rows = usable.filter((r) => isRtRace(r.horses.map((h) => h.input)));
  if (rows.length < RT_MIN_RACES) return { w: null, races: rows.length, min: RT_MIN_RACES };
  const data = rows.map((r) => {
    const inputs = r.horses.map((h) => h.input);
    const s = inputs.map((h) => dotW(popularityFeatures(h, enc), w));
    return { X: rtFeaturesOf(inputs, s), pop: r.horses.map((h) => h.pop) };
  });
  let rw = fitPlackettLuce(data);
  if (!rw.every(Number.isFinite)) return { w: null, races: rows.length, min: RT_MIN_RACES };
  // 「Rt が無い」はプラスにしない(2026-12-24 ユーザー指摘「Rt がない馬がプラスはおかしい」。24レースの試算で +0.72 になった)。
  // プラスで学んだら、その材料を 0 にして学び直す(その重みは 0 = Rt が出走馬の平均の馬と同じ扱い)
  if (rw[2] > 0) {
    rw = fitPlackettLuce(data.map((d) => ({ ...d, X: d.X.map((x) => [x[0], x[1], 0]) })));
    if (!rw.every(Number.isFinite)) return { w: null, races: rows.length, min: RT_MIN_RACES };
    rw[2] = 0;
  }
  if (rw[0] < 0) rw[0] = 0; // 今の点の向きは逆にしない
  return { w: rw.map((x) => Math.round(x * 1e6) / 1e6), races: rows.length, min: RT_MIN_RACES };
}

// 予想人気の点(出走馬の並び)。重賞の Rt の補正が使えるレースなら補正する
function popularityScoresOf(model, inputs) {
  const s = inputs.map((h) => dotW(popularityFeatures(h, model.enc), model.w));
  const rw = model.rt?.w;
  if (!Array.isArray(rw) || !isRtRace(inputs)) return s;
  return rtFeaturesOf(inputs, s).map((x) => dotW(x, rw));
}

// 予想人気の順位のオッズの目安。表に無い人気は、表にある一つ上の人気から1つ下がるごとに15%ずつ上げる
function oddsOf(model, local, n, rank) {
  for (let r = rank; r >= 1; r--) {
    const v = model.odds?.[oddsKey(local, n, r)];
    if (v) return Math.round(v * (1 + 0.15 * (rank - r)) * 10) / 10;
  }
  return null;
}

// inputs: 出走馬の popularityInputOf の戻り値(並びは出走馬の順)→ [{ rank: 予想人気, odds: オッズの目安 | null }](同じ並び)。
// 式が無い・古い・頭数が足りなければ null
export function predictPopularity(model, inputs, { local = false } = {}) {
  if (!model || model.v !== POPULARITY_VERSION || !Array.isArray(model.w) || !inputs || inputs.length < 2) return null;
  const s = popularityScoresOf(model, inputs);
  const order = s.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => x[1]);
  const out = new Array(inputs.length);
  const beta = model.ob?.[local ? 1 : 0];
  if (beta > 0) {
    const m = Math.max(...s);
    const e = s.map((v) => Math.exp(beta * (v - m)));
    const Z = e.reduce((a, b) => a + b, 0);
    const oddsAt = (i) => Math.min(999.9, Math.max(1.0, Math.round((ODDS_TAKE / (e[i] / Z)) * 10) / 10));
    order.forEach((i, k) => { out[i] = { rank: k + 1, odds: oddsAt(i) }; });
    return out;
  }
  order.forEach((i, k) => { out[i] = { rank: k + 1, odds: oddsOf(model, local, inputs.length, k + 1) }; });
  return out;
}

// ---- 仮想着順・ゴールタイム(2026-12-07 ユーザー要望・仕様確認済み。docs/design/screens.md「仮想着順」) ----
// 着順の式: 予想人気の材料(popularityFeatures)+ 予想人気の点(s = w・特徴)を材料に、実際の着順(上位3頭)の並びで Plackett-Luce。
//   仮想の着順 = 点の大きい順。勝つ見込み = 点のソフトマックス(1着を選ぶ確率)。
// ゴールタイム: 1着 = 「競馬場・芝ダ・距離・馬場」の勝ちタイムの平均(3レース以上。無ければ馬場を問わず)+ クラスの差(1000mあたり)。
//   2着以下 = 1着 + 「頭数帯 × 仮想の着順」ごとの勝ち馬との差の平均(1000mあたり)。馬場が未発表なら「良」として出す。
// 手元の試算(2026-12-07。7/31までで作り 8/1〜12/6 の 3,361レースで測る): 仮想1位の1着 31.6%(中央 28.7%・地方 33.2%)・
//   仮想1位の3着内 62.3%・仮想上位3頭のうち3着内 1.51頭。1着のタイムの誤差 中央値0.85秒・平均1.08秒(1秒以内 57%)、各馬のタイムの誤差 平均1.45秒。
//   参考: 実際の人気の順は 1着 43.4%。予想人気の順 31.0%、総合推奨馬の軸指数の順 33.3%(比率の選び方に試算期間を含むため甘め)
// 式と物差しは予想人気の式の1行(popularity_model)の fin に入れる(読みを増やさない)。
const FIN_DEPTH = 3;
const FIN_BASE_MIN = 3;   // 勝ちタイムの平均を使う最低のレース数
const FIN_CLASS_MIN = 5;  // クラスの差を使う最低のレース数
const FIN_GAP_MIN = 20;   // 着差の平均を使う最低の頭数
const FIN_GAP_MAX = 10;   // 勝ち馬との差がこれ(秒)を超える馬は着差の平均に入れない(大きく離された馬・記録の誤り)
// 着差の比の上下限(2026-12-11。仮想 k 位の点の差 ÷ その順位の平均の点の差)は public/finish-calc.js の FIN_GM_RATIO_MIN・MAX(2026-12-22 に移した)
const finBand = (n) => (n <= 10 ? 0 : n <= 14 ? 1 : 2);
const finBaseKey = (track, ct, dist, cond) => (cond ? `${track}|${ct}|${dist}|${cond}` : `${track}|${ct}|${dist}`);
const dotW = (x, w) => x.reduce((t, v, i) => t + v * (w[i] || 0), 0);
// 仮想着順の材料 = 予想人気の材料 + 予想人気の点。予想人気の点からは「前走で人気より着順が良かった」の分を除く
// (2026-12-24 ユーザー要望。馬の場合はプラスに扱わない。予想人気では実際に人気になりやすいので今のまま)
const finFeatures = (input, popModel) => {
  const f = popularityFeatures(input, popModel.enc);
  return [...f, dotW(f, popModel.w) - (f[BEAT_POP_INDEX] || 0) * (popModel.w[BEAT_POP_INDEX] || 0)];
};

// rows: buildPopularityModel と同じ popularity_rows(id 付き)、popModel: 作ったばかりの予想人気の式、
// raceOf(id) → { track, course_type, distance, track_condition, class_flags, race_name } | null、timesOf(id) → Map<馬番, 秒> | null
// → popModel.fin に入れる形 { w, base: { キー: [秒, レース数] }, cls: { "芝ダ|クラス": 1000mあたりの秒 }, gap: { "頭数帯|順位0〜": 1000mあたりの秒 }, races } | null
export function buildFinishModel(rows, popModel, { raceOf, timesOf }) {
  if (!popModel?.w) return null;
  const usable = (rows || []).filter((r) => r && r.horses?.length >= 5 && r.horses.every((h) => h.fin > 0));
  if (usable.length < MIN_RACES) return null;
  const X = usable.map((r) => r.horses.map((h) => finFeatures(h.input, popModel)));
  let w = fitPlackettLuce(usable.map((r, i) => ({ X: X[i], pop: r.horses.map((h) => h.fin) })), 1e-2, 30, FIN_DEPTH);
  if (!w.every(Number.isFinite)) return null;
  // 「前走で人気より着順が良かった」はプラスにしない(2026-12-24 ユーザー要望。実力以上の結果として扱う)。
  // 学んだ向きがプラスなら、その材料を 0 にして学び直す(その重みは 0 のまま)
  if (w[BEAT_POP_INDEX] > 0) {
    const X0 = X.map((xs) => xs.map((x) => x.map((v, k) => (k === BEAT_POP_INDEX ? 0 : v))));
    w = fitPlackettLuce(usable.map((r, i) => ({ X: X0[i], pop: r.horses.map((h) => h.fin) })), 1e-2, 30, FIN_DEPTH);
    if (!w.every(Number.isFinite)) return null;
    w[BEAT_POP_INDEX] = 0;
  }
  // 勝ちタイムの平均
  const sums = new Map();
  const add = (m, k, v) => { const c = m.get(k) || [0, 0]; c[0] += v; c[1]++; m.set(k, c); };
  const timed = [];
  usable.forEach((r, i) => {
    const race = raceOf(r.id);
    const times = timesOf(r.id);
    const dist = Number(race?.distance);
    if (!race || !times || !(dist > 0)) return;
    const winner = r.horses.find((h) => h.fin === 1);
    const wt = winner && times.get(winner.hn);
    if (!(wt > 0)) return;
    add(sums, finBaseKey(race.track, race.course_type, dist, race.track_condition || null), wt);
    add(sums, finBaseKey(race.track, race.course_type, dist, null), wt);
    timed.push({ r, i, race, times, dist, wt });
  });
  const base = {};
  for (const [k, [s, c]] of sums) if (c >= FIN_BASE_MIN) base[k] = [Math.round((s / c) * 100) / 100, c];
  // クラスの差・着差(仮想の着順ごと)
  const cls = new Map();
  const gap = new Map();
  // gm(2026-12-11 ユーザー指摘「ほぼ全レースで1着と2着が0.8〜1.0秒以上離れる」で追加):
  //   "頭数帯|k" → [実際の k+1 着と1着の差の平均(1000mあたり), 仮想 k+1 位と仮想1位の点の差の平均]
  //   以前の gc + gb ×点の差 は、仮想2位の馬が実際には後ろの着順に来ることが多いため、その馬の実際の着差の平均(約0.95秒)になっていた。
  //   着順ごとの実際の着差(1着と2着なら約0.3秒)を物差しにし、点の差がその順位の平均より大きければ広げ、小さければ縮める
  const gmG = new Map();
  const gmD = new Map();
  for (const { r, i, race, times, dist, wt } of timed) {
    const k = base[finBaseKey(race.track, race.course_type, dist, race.track_condition || null)] ? finBaseKey(race.track, race.course_type, dist, race.track_condition || null) : finBaseKey(race.track, race.course_type, dist, null);
    if (base[k]) add(cls, `${race.course_type}|${clsKeyOfLevel(r.horses[0]?.input?.hist?.cls, race)}`, (wt - base[k][0]) / (dist / 1000));
    const s = X[i].map((x) => dotW(x, w));
    const order = s.map((v, j) => [v, j]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
    const band = finBand(r.horses.length);
    order.forEach((j, rank) => {
      const t = times.get(r.horses[j].hn);
      if (t > 0 && t - wt >= 0 && t - wt < FIN_GAP_MAX) add(gap, `${band}|${rank}`, (t - wt) / (dist / 1000));
    });
    const act = r.horses.map((h) => times.get(h.hn)).filter((t) => t > 0).sort((a, b) => a - b);
    if (act.length === r.horses.length && act[0] === wt) {
      for (let k = 1; k < act.length; k++) {
        if (act[k] - wt >= FIN_GAP_MAX) break;
        add(gmG, `${band}|${k}`, (act[k] - wt) / (dist / 1000));
        add(gmD, `${band}|${k}`, s[order[0]] - s[order[k]]);
      }
    }
  }
  const round3 = (x) => Math.round(x * 1000) / 1000;
  const clsOut = Object.fromEntries([...cls].filter(([, [, c]]) => c >= FIN_CLASS_MIN).map(([k, [s, c]]) => [k, round3(s / c)]));
  // レースごとの差(2026-12-07 ユーザー指摘「同じ距離だと全て同じ」で追加):
  //   ta: 1着のタイムを、出走馬の補正タイムの点(上位3頭の平均−50。そのコースの過去の勝ちタイムが物差しの点)で上下させる係数(1000mあたり・1点あたりの秒)
  //   gb・gc: 着差(1000mあたり)= gc + gb ×(仮想1位の点−その馬の点)。強さが近ければ着差が小さく、離れていれば大きい
  let txy = 0, txx = 0;
  let gn = 0, gx = 0, gy = 0, gxx = 0, gxy = 0;
  for (const { r, i, race, times, dist, wt } of timed) {
    const km = dist / 1000;
    const winPred = winTimeOf({ base, cls: clsOut }, race, race.track_condition || null, r.horses[0]?.input?.hist?.cls);
    const top = topTimeScoreOf(r.horses.map((h) => h.input));
    if (winPred !== null && top !== null) { txy += ((wt - winPred) / km) * top; txx += top * top; }
    const s = X[i].map((x) => dotW(x, w));
    const smax = Math.max(...s);
    r.horses.forEach((h, j) => {
      const t = times.get(h.hn);
      if (!(t > 0) || t - wt < 0 || t - wt >= FIN_GAP_MAX) return;
      const d = smax - s[j];
      const y = (t - wt) / km;
      gn++; gx += d; gy += y; gxx += d * d; gxy += d * y;
    });
  }
  const ta = txx > 0 ? txy / txx : 0;
  const den = gn * gxx - gx * gx;
  const gb = gn >= FIN_GAP_MIN && den > 0 ? (gn * gxy - gx * gy) / den : null;
  const gc = gb !== null ? (gy - gb * gx) / gn : null;
  return {
    w: w.map((x) => Math.round(x * 1e6) / 1e6),
    base,
    cls: clsOut,
    gap: Object.fromEntries([...gap].filter(([, [, c]]) => c >= FIN_GAP_MIN).map(([k, [s, c]]) => [k, round3(s / c)])),
    ta: Math.round(ta * 1e5) / 1e5,
    gm: Object.fromEntries([...gmG].filter(([k, [, c]]) => c >= FIN_GAP_MIN && gmD.get(k)?.[1] === c)
      .map(([k, [sg, c]]) => [k, [round3(sg / c), round3(gmD.get(k)[0] / c)]])),
    gb: gb === null ? null : round3(gb),
    gc: gc === null ? null : round3(gc),
    races: usable.length,
  };
}

// 1着のタイムの物差し(勝ちタイムの平均+クラスの差)。level: 今回のクラスの段(hist.cls)。無ければ null
function winTimeOf(fin, race, cond, level) {
  const dist = Number(race?.distance);
  if (!(dist > 0)) return null;
  const b = fin.base?.[finBaseKey(race.track, race.course_type, dist, cond)] || fin.base?.[finBaseKey(race.track, race.course_type, dist, null)];
  return b ? b[0] + clsSecOf(fin, race, level) * (dist / 1000) : null;
}

// 出走馬の補正タイムの点(データのある馬)の上位3頭の平均−50。1頭も無ければ null
const TIME_FACTOR_INDEX = FACTOR_KEYS.indexOf("time");
function topTimeScoreOf(inputs) {
  const ts = inputs.map((h) => h?.f?.[TIME_FACTOR_INDEX]).filter((v) => v != null && Number.isFinite(v)).sort((a, b) => b - a).slice(0, 3);
  return ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length - 50 : null;
}

// model: 予想人気の式(fin 付き)、inputs: predictPopularity と同じ、race: { track, course_type, distance, track_condition, class_flags, race_name }
// → { cond: 計算に使った馬場, cond_assumed: 馬場が未発表で「良」としたか, horses: [{ rank: 仮想の着順, win: 勝つ見込み(0〜1), time: 秒 | null }] }
//   (horses は出走馬の並び)。式が無い・頭数が足りなければ null。勝ちタイムの物差しが無ければ time は null
export function predictFinish(model, inputs, race) {
  const fin = model?.fin;
  if (!model || model.v !== POPULARITY_VERSION || !Array.isArray(model.w) || !Array.isArray(fin?.w) || !inputs || inputs.length < 2) return null;
  const s = inputs.map((h) => dotW(finFeatures(h, model), fin.w));
  const dist = Number(race?.distance);
  const km = dist / 1000;
  const cond = race?.track_condition || "良";
  const top = topTimeScoreOf(inputs);
  const base = winTimeOf(fin, race, cond, inputs[0]?.hist?.cls);
  const winTime = base === null ? null : base + (top !== null ? (fin.ta || 0) * top * km : 0);
  const band = finBand(inputs.length);
  // 順位ごとの物差し(表に無い順位は一つ上の順位)。並び・タイムの計算は public/finish-calc.js(画面と共用。2026-12-22)
  const gm = [null];
  const gap = [];
  for (let rank = 0; rank < inputs.length; rank++) {
    if (rank > 0) {
      let g = null;
      for (let k = rank; k >= 1 && !g; k--) g = fin.gm?.[`${band}|${k}`] || null;
      gm.push(g);
    }
    let g = null;
    for (let k = rank; k >= 0 && g === null; k--) g = fin.gap?.[`${band}|${k}`] ?? null;
    gap.push(g);
  }
  // 軸指数・相手指数が1増えたときの点の増え方(特徴の先頭が z(軸指数)・z(相手指数)。z = (v−50)/10。最後の特徴は予想人気の点)
  const L = fin.w.length - 1;
  const dax = (fin.w[0] + fin.w[L] * (model.w[0] || 0)) / 10;
  const dpa = (fin.w[1] + fin.w[L] * (model.w[1] || 0)) / 10;
  const calc = {
    s: s.map((v) => Math.round(v * 1e5) / 1e5), dax: Math.round(dax * 1e6) / 1e6, dpa: Math.round(dpa * 1e6) / 1e6,
    winTime, km: Number.isFinite(km) ? km : 0, gm, gb: Number.isFinite(fin.gb) ? fin.gb : null, gc: Number.isFinite(fin.gc) ? fin.gc : null, gap,
  };
  const horses = finishFromScores(s, calc);
  // calc(2026-12-22): 予想登録画面がその日の傾向で調整した点で並べ直すための材料(public/finish-calc.js)
  return { cond, cond_assumed: !race?.track_condition, horses, calc };
}

export async function savePopularityModel(db, model) {
  return saveComputedSetting(db, POPULARITY_KEY, model);
}

// 読み取り(主キーで1行。同じ実行環境で2分使い回す)。無ければ null
export async function loadPopularityModel(db) {
  return memoized(POPULARITY_KEY, () => readSetting(db, POPULARITY_KEY));
}

// ---- 予想人気の検証(2026-12-07 ユーザー要望・仕様確認済み。docs/design/screens.md「予想人気の検証」。管理画面だけ) ----
// 結果の出たレースで、予想人気(今の式で、そのレースより前のデータから予想し直したもの)と実際の人気・確定単勝オッズの差を、
// 夜間の計算が数えて app_settings の1行(key = popularity_review)に保存する。管理画面が読むだけ。
// 理由は「式の材料の範囲」で出す: 馬ごとの点を材料の組ごとに分け(重み×〈その馬の値−レースの平均〉)、予想を下げた(上げた)組の上位。
// 材料で説明できない分(調教・新聞の印・当日の気配など)は画面で「材料外」とまとめる。
export const POPULARITY_REVIEW_KEY = "popularity_review";
export const POPULARITY_REVIEW_VERSION = 1;
const REVIEW_DAYS = 90;
const REVIEW_MAX_MISSES = 150;
const REVIEW_MIN_GAP = 4; // 一覧に出す、予想と実際の人気の差の下限

// popularityFeatures の並びの組(数を変えたらここも直す)
const FEATURE_GROUPS = [
  ["index", "指数(軸・相手)", 2],
  ["factors", "推奨の各要素", 16],
  ["jockey", "騎手の格・腕", 3],
  ["prev", "近走の人気・着順", 11],
  ["timediff", "近走の勝ち馬との時計差", 4],
  ["class", "昇級・降級", 3],
  ["interval", "前走からの間隔", 3],
  ["change", "距離・芝ダ・競馬場の替わり", 3],
  ["rider", "乗り替わり", 2],
  ["pedigree", "調教師・父", 6],
  ["best_class", "近走でいちばん高い格", 2],
];

// その組のその馬の値の説明
function reviewFactText(key, h) {
  const hist = h.hist || {};
  const [p1, p2] = hist.prev || [];
  const pr = (x, label) => (x ? `${label}${x[0] > 0 ? `${x[0]}人` : ""}${x[1] > 0 ? `${x[1]}着` : "中止"}` : "");
  switch (key) {
    case "index": return `軸${Math.round(h.ax)}・相手${Math.round(h.pa)}`;
    case "jockey": return h.jk ? `格${Math.round(h.jk[0])}・腕${Math.round(h.jk[1])}` : "騎手のデータ無し";
    case "prev": return p1 ? [pr(p1, "前走"), pr(p2, "2走前")].filter(Boolean).join("・") : "前走無し";
    case "timediff": return p1 && p1[3] >= 0 ? `前走${p1[3].toFixed(1)}秒差` : "前走の時計差不明";
    case "class": {
      if (!(clsKnownOf(hist.cls) && p1 && clsKnownOf(p1[4]))) return "クラス不明";
      const d = hist.cls - p1[4];
      return d > 0 ? "昇級" : d < 0 ? "降級" : "同クラス";
    }
    case "interval": return hist.days >= 0 ? `${hist.days}日ぶり` : "前走無し";
    case "change": {
      const c = [hist.dd ? `距離${hist.dd}m差` : "", hist.ctc ? "芝ダ替わり" : "", hist.tc ? "競馬場替わり" : ""].filter(Boolean);
      return c.length ? c.join("・") : "替わり無し";
    }
    case "rider": return hist.sj === 0 ? "乗り替わり" : hist.sj === 1 ? "継続騎乗" : "前走無し";
    case "best_class": {
      const c = (hist.prev || []).map((x) => (x ? x[4] : CLS_UNKNOWN)).filter(clsKnownOf);
      if (!c.length) return "近走の格不明";
      const b = Math.max(...c);
      return `近走の最高 ${b >= 10 ? "国内G1より上" : b >= 8 ? "G1" : b >= 7 ? "G2" : b >= 6 ? "G3" : b >= 5 ? "L" : b >= 4 ? "OP" : "条件戦"}`;
    }
    case "pedigree": return [h.tr ? "調教師の記録あり" : "", h.sr ? "父の記録あり" : ""].filter(Boolean).join("・") || "調教師・父の記録無し";
    default: return "";
  }
}

// 傾向の分類(馬ごと)。x: { h: 材料, pred: 予想人気, local }
const REVIEW_CATEGORIES = [
  ["all", "全体", () => true],
  ["jra", "中央", (x) => !x.local],
  ["nar", "地方", (x) => x.local],
  ["prev_none", "前走無し", (x) => !x.h.hist?.prev?.[0]],
  ["prev_1", "前走1番人気", (x) => x.h.hist?.prev?.[0]?.[0] === 1],
  ["prev_2_3", "前走2〜3番人気", (x) => { const p = x.h.hist?.prev?.[0]?.[0]; return p >= 2 && p <= 3; }],
  ["prev_4_6", "前走4〜6番人気", (x) => { const p = x.h.hist?.prev?.[0]?.[0]; return p >= 4 && p <= 6; }],
  ["prev_7", "前走7番人気以下", (x) => x.h.hist?.prev?.[0]?.[0] >= 7],
  ["pred_1_3", "予想1〜3番人気", (x) => x.pred <= 3],
  ["pred_4_6", "予想4〜6番人気", (x) => x.pred >= 4 && x.pred <= 6],
  ["pred_7", "予想7番人気以下", (x) => x.pred >= 7],
  ["rider_change", "乗り替わり", (x) => x.h.hist?.sj === 0],
  ["rider_same", "継続騎乗", (x) => x.h.hist?.sj === 1],
  ["layoff", "休み明け(180日以上)", (x) => x.h.hist?.days >= 180],
  ["short", "間隔2週以内", (x) => x.h.hist?.days >= 0 && x.h.hist.days <= 14],
  ["class_up", "昇級", (x) => clsKnownOf(x.h.hist?.cls) && clsKnownOf(x.h.hist.prev?.[0]?.[4]) && x.h.hist.cls > x.h.hist.prev[0][4]],
  ["class_down", "降級", (x) => clsKnownOf(x.h.hist?.cls) && clsKnownOf(x.h.hist.prev?.[0]?.[4]) && x.h.hist.cls < x.h.hist.prev[0][4]],
  ["class_unknown", "クラス不明(地方の2・3歳戦など)", (x) => x.h.hist?.prev?.[0] && !(clsKnownOf(x.h.hist.cls) && clsKnownOf(x.h.hist.prev[0][4]))],
  ["ct_change", "芝ダ替わり", (x) => x.h.hist?.ctc === 1],
  ["dist_change", "距離400m以上の替わり", (x) => x.h.hist?.dd >= 400],
  ["track_change", "競馬場替わり", (x) => x.h.hist?.tc === 1],
  ["beat_pop", "前走 人気より4つ以上上の着順", (x) => { const p = x.h.hist?.prev?.[0]; return p && p[0] > 0 && p[1] > 0 && p[0] - p[1] >= 4; }],
  ["under_pop", "前走 人気より4つ以上下の着順", (x) => { const p = x.h.hist?.prev?.[0]; return p && p[0] > 0 && p[1] > 0 && p[1] - p[0] >= 4; }],
  ["ped_known", "調教師・父の記録あり", (x) => Boolean(x.h.tr || x.h.sr)],
];

// model: 予想人気の式、rows: 夜間の計算の popularity_rows(buildPopularityModel と同じ形 + id・date・track・no・race_name、馬ごとに hn・name・odds)
// → 保存する形 { v, from, to, races, horses, summary, groups: [{ key, label, n, mae, bias, odds_n, odds_ratio, odds_within }], misses: [...] } | null
export function analyzePopularity(model, rows, { days = REVIEW_DAYS } = {}) {
  if (!model || model.v !== POPULARITY_VERSION || !Array.isArray(model.w)) return null;
  const usable = (rows || []).filter((r) => r && r.date && r.horses?.length >= 5 && r.horses.every((h) => h.pop > 0));
  if (!usable.length) return null;
  const to = usable.reduce((m, r) => (r.date > m ? r.date : m), "");
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
  const recent = usable.filter((r) => r.date >= from);
  const total = FEATURE_GROUPS.reduce((t, g) => t + g[2], 0);
  const acc = new Map(REVIEW_CATEGORIES.map(([key]) => [key, { n: 0, abs: 0, bias: 0, oddsLog: [], within: 0 }]));
  // rt_races・rt_min・rt_on(2026-12-24): 重賞の Rt の補正を学べる重賞の数・使い始める数・使っているか
  const summary = { races: 0, top1: 0, top1in3: 0, odds_races: 0, rt_races: model.rt?.races ?? 0, rt_min: model.rt?.min ?? RT_MIN_RACES, rt_on: Array.isArray(model.rt?.w) };
  const misses = [];
  for (const r of recent) {
    const X = r.horses.map((h) => popularityFeatures(h.input, model.enc));
    if (X[0].length !== total) return null; // 並びと組が合わない(直し忘れ)
    const s = popularityScoresOf(model, r.horses.map((h) => h.input));
    const order = s.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => x[1]);
    const pred = new Array(s.length);
    order.forEach((i, k) => (pred[i] = k + 1));
    const mean = X[0].map((_, j) => X.reduce((t, x) => t + x[j], 0) / X.length);
    summary.races++;
    if (r.horses[order[0]].pop === 1) summary.top1++;
    if (r.horses[order[0]].pop <= 3) summary.top1in3++;
    if (r.horses.some((h) => h.odds)) summary.odds_races++;
    r.horses.forEach((h, i) => {
      const predOdds = oddsOf(model, r.local, r.horses.length, pred[i]);
      const x = { h: h.input, pred: pred[i], local: r.local };
      const gap = pred[i] - h.pop; // 正 = 実際の方が人気になった(予想が低すぎた)
      for (const [key, , test] of REVIEW_CATEGORIES) {
        if (!test(x)) continue;
        const a = acc.get(key);
        a.n++;
        a.abs += Math.abs(gap);
        a.bias += gap;
        if (h.odds && predOdds) {
          const q = predOdds / h.odds;
          a.oddsLog.push(Math.log(q));
          if (q >= 0.5 && q <= 2) a.within++;
        }
      }
      if (Math.abs(gap) < REVIEW_MIN_GAP) return;
      // 組ごとの寄与(正 = 予想を上げた)
      let j = 0;
      const contrib = FEATURE_GROUPS.map(([key, label, cnt]) => {
        let c = 0;
        for (let k = 0; k < cnt; k++, j++) c += (model.w[j] || 0) * (X[i][j] - mean[j]);
        return { key, label, c };
      });
      // 予想が低すぎた馬は予想を下げた組、高すぎた馬は上げた組
      const reasons = contrib
        .filter((g) => (gap > 0 ? g.c < -0.1 : g.c > 0.1))
        .sort((a, b) => (gap > 0 ? a.c - b.c : b.c - a.c))
        .slice(0, 3)
        .map((g) => ({ label: g.label, c: Math.round(g.c * 100) / 100, fact: reviewFactText(g.key, h.input) }));
      misses.push({
        race_id: r.id ?? null, date: r.date, track: r.track || "", no: r.no ?? null, race_name: r.race_name || "", local: Boolean(r.local),
        hn: h.hn ?? null, name: h.name || "", pred: pred[i], pop: h.pop, pred_odds: predOdds, odds: h.odds ?? null, fin: h.fin || null, reasons,
      });
    });
  }
  misses.sort((a, b) => Math.abs(b.pred - b.pop) - Math.abs(a.pred - a.pop) || String(b.date).localeCompare(String(a.date)));
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const groups = REVIEW_CATEGORIES.map(([key, label]) => {
    const a = acc.get(key);
    const m = median(a.oddsLog);
    return {
      key, label, n: a.n,
      mae: a.n ? Math.round((a.abs / a.n) * 100) / 100 : null,
      bias: a.n ? Math.round((a.bias / a.n) * 100) / 100 : null,
      odds_n: a.oddsLog.length,
      odds_ratio: m == null ? null : Math.round(Math.exp(m) * 100) / 100,
      odds_within: a.oddsLog.length ? Math.round((a.within / a.oddsLog.length) * 1000) / 1000 : null,
    };
  });
  return {
    v: POPULARITY_REVIEW_VERSION, from, to, days, races: summary.races, horses: acc.get("all").n,
    summary: { top1: summary.races ? Math.round((summary.top1 / summary.races) * 1000) / 1000 : null, top1in3: summary.races ? Math.round((summary.top1in3 / summary.races) * 1000) / 1000 : null, odds_races: summary.odds_races,
      rt_races: summary.rt_races, rt_min: summary.rt_min, rt_on: summary.rt_on },
    groups, misses: misses.slice(0, REVIEW_MAX_MISSES),
  };
}

export async function savePopularityReview(db, review) {
  return saveComputedSetting(db, POPULARITY_REVIEW_KEY, review);
}

// 管理画面の読み取り(主キーで1行)。無ければ null
export async function loadPopularityReview(db) {
  return readSetting(db, POPULARITY_REVIEW_KEY);
}
