// データ検索画面「騎手検索」タブ(2026-10-03追加)の集計処理。
// 仕様は docs/design/data-search.md「騎手検索タブ」。
//
// 集計用の小さいキャッシュ(race_lineup_cache。_lib/race-lineup-cache.js)から読み、メモリ上で集計する。
// race_results / races を直接全件SELECTしない
// (CLAUDE.md「レース単位のループで1件ずつ DB へ問い合わせない」「races全件を都度SELECTしない」)。
import { getRaceLineups, LINEUP_STRIDE } from "./race-lineup-cache.js";
import { JRA_TRACKS } from "./guest.js";
import { loadJockeyAliasMapCached, applyJockeyAliasMap, jockeyAliasKeyOf } from "./jockey-alias.js";
import { jockeyDisplayName } from "./race-lineup.js";

// 全レースの「騎乗1回」ごとに fn({ key, display, race, pos }) を呼ぶ。
//   key     … 騎手の名寄せキー(エイリアス適用後の jockeyAliasKeyOf)
//   display … 表示名(見習い記号を除き空白を1つに畳んだ形)
//   race    … races の行(race_date / track / course_type / distance 等)
//   pos     … 1/2/3(3着以内)または null(着外)
//   style   … その騎乗の脚質のコード(1=逃げ・2=先行・3=差し・4=追込、0=不明。STYLE_CODE_LABELS。2026-10-27)
//   ex      … その騎乗の単勝人気から見込む { win, show }(勝率・3着内率)か null(人気が不明・騎乗の少ない人気。expectedRatesOf。2026-12-18)
// 着順ソースはレース成績タブと同じ規則(race_results が全頭ぶん揃っていればそれ、無ければ
// entries + finish_order)。出走しなかった馬(取消・除外)は呼ばない。障害レースも含める(騎手検索の仕様)。
// 2026-10-07: 以前は races_cache(約10MB)と race_stats_cache(約3.8MB)を丸ごと解析して
// buildRaceLineup() で組み立てており、CPU時間上限超過(exceededResources)の恐れがあったため、
// 出走馬の一覧を作り直し時に確定済みの集計用キャッシュ(_lib/race-lineup-cache.js)から読む形にした。
export async function forEachJockeyRide(db, fn) {
  const [races, aliasMap] = await Promise.all([getRaceLineups(db), loadJockeyAliasMapCached(db)]);
  // 同じ騎手名の変換は1回だけ行う(CPU時間の節約。騎手名は数百種類)
  const resolved = new Map(); // 生の騎手名 -> { key, display } | null
  const resolveJockey = (raw) => {
    if (resolved.has(raw)) return resolved.get(raw);
    const canon = applyJockeyAliasMap(aliasMap, raw);
    const key = jockeyAliasKeyOf(canon);
    const v = key ? { key, display: jockeyDisplayName(canon) } : null;
    resolved.set(raw, v);
    return v;
  };
  const rates = popRatesOf(races);
  for (const race of races) {
    if (!race.lineup) continue;
    for (const [, jockey, pos, , , , style, pop] of race.lineup) {
      if (!jockey || !String(jockey).trim()) continue;
      const j = resolveJockey(String(jockey));
      if (!j) continue;
      fn({ key: j.key, display: j.display, race, pos, style, ex: expectedRatesOf(rates, race.track, pop) });
    }
  }
}

// 人気から見込む率(2026-12-18 ユーザー要望。docs/design/data-search.md「騎手検索タブ」)。中央(中央10場)・地方 × 単勝人気ごとの、
// 全レース(全期間)の勝率・3着内率。騎乗が POP_MIN_RIDES 未満の人気は見込みを出さない。総合推奨馬の騎手の点
// (_lib/race-factors.js の buildPopShowRates)と同じ数え方。getRaceLineups の配列ごとに1回だけ数える(同じ配列を60秒使い回す)
const POP_MIN_RIDES = 30;
const popRatesMemo = new WeakMap();
export function popRatesOf(races) {
  let rates = popRatesMemo.get(races);
  if (rates) return rates;
  const n = [new Map(), new Map()], w = [new Map(), new Map()], s = [new Map(), new Map()];
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (const r of races) {
    const flat = r.flat;
    if (!flat) continue;
    const j = JRA_TRACKS.includes(String(r.track || "").trim()) ? 1 : 0;
    for (let i = 0; i < flat.length; i += LINEUP_STRIDE) {
      const pop = flat[i + 7];
      if (!(pop > 0)) continue;
      const pos = flat[i + 2];
      inc(n[j], pop);
      if (pos === 1) inc(w[j], pop);
      if (pos >= 1 && pos <= 3) inc(s[j], pop);
    }
  }
  rates = [0, 1].map((j) => {
    const out = new Map();
    for (const [pop, c] of n[j]) if (c >= POP_MIN_RIDES) out.set(pop, { win: (w[j].get(pop) || 0) / c, show: (s[j].get(pop) || 0) / c });
    return out;
  });
  popRatesMemo.set(races, rates);
  return rates;
}
// track の競馬場・単勝人気 pop の騎乗の見込み { win, show } か null
export function expectedRatesOf(rates, track, pop) {
  if (!(pop > 0)) return null;
  return rates[JRA_TRACKS.includes(String(track || "").trim()) ? 1 : 0].get(pop) ?? null;
}

// pr: 人気の分かる騎乗、pw・ps: そのうち1着・3着内、exWin・exShow: その人気から見込む勝率・3着内率の合計(2026-12-18)
export function emptyRideCounts() {
  return { rides: 0, first: 0, second: 0, third: 0, pr: 0, pw: 0, ps: 0, exWin: 0, exShow: 0 };
}

// ex: その騎乗の見込み { win, show }(expectedRatesOf)。無ければ見込みと差には数えない
export function addRide(counts, pos, ex = null) {
  counts.rides++;
  if (pos === 1) counts.first++;
  else if (pos === 2) counts.second++;
  else if (pos === 3) counts.third++;
  if (ex) {
    counts.pr++;
    counts.exWin += ex.win;
    counts.exShow += ex.show;
    if (pos === 1) counts.pw++;
    if (pos >= 1 && pos <= 3) counts.ps++;
  }
}

// 着外・各率を付けた出力用の形にする。
export function finalizeRideCounts(c) {
  const top3 = c.first + c.second + c.third;
  return {
    rides: c.rides,
    first: c.first,
    second: c.second,
    third: c.third,
    other: c.rides - top3,
    winRate: c.rides ? c.first / c.rides : 0,
    quinellaRate: c.rides ? (c.first + c.second) / c.rides : 0,
    showRate: c.rides ? top3 / c.rides : 0,
    // 人気から見込む単勝率・複勝率と、実際との差(2026-12-18)。どちらも人気の分かる騎乗(popRides)だけで出す。無ければ null
    popRides: c.pr || 0,
    expWinRate: c.pr ? c.exWin / c.pr : null,
    expShowRate: c.pr ? c.exShow / c.pr : null,
    winDiff: c.pr ? (c.pw - c.exWin) / c.pr : null,
    showDiff: c.pr ? (c.ps - c.exShow) / c.pr : null,
  };
}
