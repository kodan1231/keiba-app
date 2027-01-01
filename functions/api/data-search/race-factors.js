import { parsePositiveIntId, jsonError, getRaceFactorsBody, RACE_FACTOR_COLUMNS, canScoreRace, syncRaceSignal, signalsOfBody, racePushOf, popularityAndFinishOfBody } from "../_shared.js";
import { betAdviceOf, adviceTableForClient } from "../../../public/bet-advice.js";
import { loadBetAdviceTable, isJraGradedRace } from "../_lib/bet-advice-table.js";
import { loadGradedRaceMapCached } from "../_lib/race-classification.js";
import { isLocalRace } from "../_lib/race-factors.js";

// 予想登録画面「展開・時計」タブの総合推奨馬・推奨馬(2026-10-13追加)。
// GET /api/data-search/race-factors?race_id=N
//   → { pace_type, counts: { nige, senko, unknown, n }, horses: [{ horse_name, horse_number, waku_number, jockey,
//        factors: { pace|number|jockey|time|sexage|weight|course: { score, rank, value, missing } } }],
//      confidence: { level: "高"|"低"|"", rate: 同じ組の実際の◎複勝率, n } | null,(後ろ3つは2026-10-14追加。confidence は2026-12-01)
//      popularity: [{ rank: 予想人気, odds: 単勝オッズの目安 | null }](horses と同じ並び)| null(2026-12-07。_lib/popularity.js。式が無ければ null),
//      finish: { cond, cond_assumed, horses: [{ rank: 仮想の着順, win: 勝つ見込み, time: ゴールタイム秒 | null }] } | null }
//        (2026-12-07。仮想着順タブ。_lib/popularity.js の predictFinish。式〈popularity_model の fin〉が無ければ null。読みは増えない)
//      rough: { level: "硬"|"荒"|"", overlap } | null(2026-12-22。レース一覧の目印と同じ。_lib/race-signals.js の roughnessOf),
//      advice: { area, sig, conf, races, skip, bets: [{ text, ret, points, kind }] } | null(2026-12-22。おすすめの買い目。public/bet-advice.js),
//      advice_table: 夜間の計算が作った買い目の表(2026-12-23。画面がその日の傾向で調整して出し直すときに使う。無ければ null)。
//        読み取りは app_settings の1行(bet_advice。主キー。同じ実行環境で2分使い回す)
// 2026-12-07〜 予想登録画面はページを開いたときに読む(出馬表にも予想人気を出すため。以前は展開・時計タブを開いたときだけ)。
//   予想人気の追加の読み取りは式の1行(主キー。2分使い回し)だけ
// 点数の規則は _lib/race-factors.js(重賞の比率の自動算出と同じ1か所)。仕様は docs/design/screens.md「総合推奨馬」。
// 応答を作る処理は _lib/race-signals.js の getRaceFactorsBody(2026-11-01 にレース一覧の目印と共用にするため移した)。
// /api/data-search/ の下なので、使用量が多い日の自動一時停止(データ検索)の対象。
//
// D1の読み取り: races 1行 + 出走馬の全戦績(race_results の horse_key インデックス。18頭×数十走で数百行)+
//   集計用キャッシュ・勝ちタイムのキャッシュ(各約20行。同じ実行環境で60秒使い回す)+ 評価点を選ぶための比率の行(主キーで最大3行。2026-10-14)
//   + 重賞一覧(2分使い回し)+(重賞のときだけ)前年の同レースを探す重賞1行+レース一覧のキャッシュ約20行。展開・時計タブを開いたときにレースごとに1回。
// 評価点(初距離・初競馬場・継続騎乗。2026-10-14)は、このレースの重賞・コースの評価点(_lib/pace-score.js の getPaceWeights の adjust)、
//   無ければ設定の既定値を掛ける。value に「継続騎乗+5」等を足し、タイム・騎手の順位は掛けた後の点で付け直す
//   (初距離・初競馬場の減点は 2026-11-04 にやめた)。
// 2026-11-04〜 開いたときにレース一覧の目印(race_signals)も確かめ、違えば保存し直す(_lib/race-signals.js の syncRaceSignal)。
// バインド数: 出走馬の名寄せキー(最大18頭 ×〈1+その馬のエイリアス数〉)+ 1。horse-best と同じく100バインド上限内。
export async function onRequestGet(context) {
  const db = context.env.DB;
  const url = new URL(context.request.url);
  const { id: raceId, error } = parsePositiveIntId(url.searchParams.get("race_id"), "race_id");
  if (error) return error;

  const race = await db.prepare(`SELECT ${RACE_FACTOR_COLUMNS} FROM races WHERE id = ?`).bind(raceId).first();
  if (!race) return jsonError("レースが見つかりません", 404);
  const body = await getRaceFactorsBody(db, race);
  // レース一覧の目印(2026-12-01〜 自信度「高」「低」)も今の点数に合わせる(2026-11-04。違ったときだけ保存。保存は応答を返した後に行う)。
  // 自信度は応答にも入れる(予想登録画面に出す)。追加の読み取りは比率(主キーで最大3行)+自信度の式(主キーで1行。2分使い回し)+
  // 保存済みの目印1行。書き込みは目印か指紋が違ったときだけ race_signals 1行
  let confidence = null;
  let rough = null;
  let popularity = null;
  let finish = null;
  if (canScoreRace(race)) {
    let computed = null;
    try {
      computed = await signalsOfBody(db, race, body);
      confidence = computed.confidence || null;
      rough = computed.rough || null;
    } catch (e) {
      console.error("race confidence failed (ignored)", e);
    }
    try {
      ({ popularity, finish } = await popularityAndFinishOfBody(db, race, body, computed?.weights));
    } catch (e) {
      console.error("race popularity failed (ignored)", e);
    }
    const sync = syncRaceSignal(db, race, body, computed);
    if (typeof context.waitUntil === "function") context.waitUntil(sync);
    else await sync;
  }
  const [table, gradedMap] = await Promise.all([loadBetAdviceTable(db).catch(() => null), loadGradedRaceMapCached(db).catch(() => null)]);
  // graded_race(2026-12-25): 中央の重賞(G1〜G3)か。おすすめの買い目は重賞だけの表で引く(重賞一覧は2分使い回し。読みはほぼ増えない)
  const gradedRace = isJraGradedRace(race, gradedMap);
  // push(2027-01-01): 中央の「推」のレースか(その日の競馬場の全レースで決まる。一覧と同じ判定)。画面が出し直すときも使う
  const push = await racePushOf(db, race).catch(() => ({ pushed: false, p: null }));
  const advice = betAdviceOf({ local: isLocalRace(race), graded: gradedRace, rough, confidence, table, pushed: push.pushed, pushP: push.p });
  // local(2026-12-22): 地方のレースか(画面がその日の傾向で調整した印・仮想着順でおすすめの買い目を出し直すため)
  return Response.json({ ...body, confidence, rough, popularity, finish, advice, advice_table: adviceTableForClient(table), local: isLocalRace(race), graded_race: gradedRace, push });
}
