import { loadGradedRaceMapCached, classifyRace, ticketViewEtag, notModifiedResponse, jsonWithEtag, getRaceIndexRows, RACE_INDEX_FIELDS, RACE_INDEX_TOP3 } from "../_shared.js";
import { isTicketMonth, monthCondition, currentMonthKey, monthResponse } from "../_lib/ticket-view-version.js";

// レース側の項目(2026-12-19〜。全件のときはレース一覧のキャッシュから、1レース分・期間指定のときは races の JOIN から同じ形で作る):
//   race_course_type / race_distance / race_base_name / race_category(下の説明のとおり)
//   race_finish_order … 着順の上位3頭の馬番の配列の JSON 文字列(例 "[13,12,8]")。着順が無ければ null
//   race_cancelled    … レースの取りやめ(payouts.race_cancelled)なら true
//   race_settled      … 払戻レートが1件以上ある(refunds 以外。public/utils.js の hasSettledPayoutRates と同じ。取りやめも true)
// 以前は races.finish_order と races.payouts の JSON を馬券1枚ごとにそのまま返していた(集計画面は上位3頭と取りやめ・確定の印しか使わない)。
// 全件のときは races を JOIN すると馬券1枚ごとにレースの行も読み(12/18 は1回約2.2万行)、払戻の JSON を枚数分送っていた
const IDX = Object.fromEntries(RACE_INDEX_FIELDS.map((k, i) => [k, i]));
function top3Text(finishOrderText) {
  if (!finishOrderText) return null;
  try {
    const a = JSON.parse(finishOrderText);
    if (!Array.isArray(a)) return null;
    const top = a.slice(0, 3).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    return top.length ? JSON.stringify(top) : null;
  } catch { return null; }
}
function settledOf(payoutsText) {
  if (!payoutsText) return { cancelled: false, settled: false };
  try {
    const p = JSON.parse(payoutsText);
    if (!p || typeof p !== "object") return { cancelled: false, settled: false };
    const cancelled = p.race_cancelled === true;
    return { cancelled, settled: cancelled || Object.keys(p).some((k) => k !== "refunds" && Array.isArray(p[k]) && p[k].length > 0) };
  } catch { return { cancelled: false, settled: false }; }
}

export async function onRequestGet(context) {
  const { env, request } = context;
  const userId = context.data.userId;
  const url = new URL(request.url);
  const raceId = url.searchParams.get("race_id");
  const since = url.searchParams.get("since");
  // race_finish_order / race_payouts: 集計画面で「着順または払戻のいずれかが確定していれば
  // 判定対象に含める」ためにレース側の確定情報も一緒に返す(購入履歴自身のpayoutだけでは
  // 着順は確定しているが払戻レート未入力のレースを判定対象にできないため)。
  // race_course_type / race_distance: 集計画面の「コース別収支」でレースのコース種別
  // (芝/ダート/障害)・距離ごとに集計するために付与する(購入履歴自身は持たないため
  // レースをJOINして返す)。未入力のレースは NULL のまま返る。
  // race_category: 集計画面「総合成績」「レース別」タブの「すべて/重賞のみ/条件戦のみ」
  // フィルタ用("graded"/"condition"/"other")。race_name・class_flagsをgraded_races
  // マスタ(小テーブル。全件1回読み)と突き合わせて判定する(2026-09-19追加。
  // docs/design/graded-races.md参照)。
  // race_base_name: races.race_base_name(回次除去済みのベース名)をそのまま返す
  // (2026-09-24追加)。tickets.race_name は購入時点のスナップショットのため、後から
  // レース名が修正されても追随しない。集計画面「レース別」の表示はこちら
  // (常に最新のraces.race_base_name)を優先する。docs/design/data-model.md参照。
  //
  // ?race_id= / ?since=(2026-09-29追加): 予想登録画面・レース管理画面の払戻入力
  // モーダルは1レース分、馬券購入画面は直近分だけで足りるため、範囲を絞れるようにした
  // (`GET /api/races?since=`と同じ考え方。docs/design/data-model.md
  // 「GET /api/tickets・GET /api/ticket-imports の範囲限定」参照)。未指定時は
  // 従来通り全件を返す(購入履歴画面・集計画面は無変更で動く)。
  // 前回から購入履歴に関わるデータが何も変わっていなければ、重い問い合わせをせず 304 を返す
  // (2026-10-07。_lib/ticket-view-version.js 参照)。
  // ?month=YYYY-MM(2026-12-29): 1か月分(購入履歴画面・集計画面。_lib/ticket-view-version.js「月ごとの取得」)。
  // 鍵はデータより先に読む(後に読むと、間に入った変更の分だけ古い中身が新しい鍵で長く保存されうる)
  const month = url.searchParams.get("month");
  let monthKey = null;
  if (month !== null) {
    if (!isTicketMonth(month) || raceId || since) return Response.json({ error: "month の指定が正しくありません" }, { status: 400 });
    monthKey = await currentMonthKey(env.DB, userId, month);
    const nm = notModifiedResponse(request, monthKey ? `W/"${monthKey}"` : null);
    if (nm) return nm;
  }
  const etag = month !== null ? null : await ticketViewEtag(env.DB, userId);
  const notModified = notModifiedResponse(request, etag);
  if (notModified) return notModified;

  const whereParts = ["t.user_id = ?"];
  const binds = [userId];
  // 月の条件は (user_id, race_date) のインデックスの範囲で引く(その月の購入だけ読む)
  if (month !== null) { const c = monthCondition("t.race_date", month); whereParts.push(c.sql); binds.push(...c.binds); }
  // race_id は数値にして渡す(2026-10-08。URLの文字列のまま渡すと D1 で (user_id, race_id) のインデックスが使われず、
  // その利用者の全購入〈1回約2,700行〉を読んでいた)
  if (raceId && !/^\d+$/.test(raceId)) return Response.json([]);
  if (raceId) { whereParts.push("t.race_id = ?"); binds.push(Number(raceId)); }
  else if (since) { whereParts.push("t.race_date >= ?"); binds.push(since); }
  // ?until=(2026-10-18): 期間の終わり。馬券購入画面は選んだ日の分だけ(since=until=その日)
  const until = url.searchParams.get("until");
  if (!raceId && since && until) { whereParts.push("t.race_date <= ?"); binds.push(until); }

  // ?fields=race_ids(2026-10-18): 買ったレースの番号だけ返す(馬券購入画面の「購入済み」の色分け用)。
  // 以前は全項目+レースの JOIN で1か月分(1回約4,600行。2026-10-17 は62回で29万行)を読んでいた。
  // races を JOIN せず、(user_id, race_date) の範囲の購入だけを読む
  // 2026-12-25〜 hit_race_ids(的中したレース。払戻があり返還でない買い目が1点でもある)も返す(馬券購入画面の「的中」の印)。読む行は同じ
  if (url.searchParams.get("fields") === "race_ids") {
    const { results } = await env.DB.prepare(
      `SELECT t.race_id, MAX(CASE WHEN t.payout > 0 AND t.refunded = 0 THEN 1 ELSE 0 END) AS hit
         FROM tickets t WHERE ${whereParts.join(" AND ")} AND t.race_id IS NOT NULL GROUP BY t.race_id`
    ).bind(...binds).all();
    const rows = results || [];
    return jsonWithEtag({ race_ids: rows.map((r) => Number(r.race_id)), hit_race_ids: rows.filter((r) => Number(r.hit) === 1).map((r) => Number(r.race_id)) }, etag);
  }
  // 1レース分のときは並び順の race_date に「+」を付け、並びのためにインデックスを選ばせない(2026-10-10)。
  // 付けないと本番 D1 は ORDER BY race_date を満たすため (user_id, race_date) のインデックスでその利用者の全購入を
  // 読み(1回約2,900行)、(user_id, race_id) で引けば1行で済むところを大きく読んでいた。並び順の結果は同じ。
  const dateOrder = raceId ? "+t.race_date" : "t.race_date";
  const orderBy = `ORDER BY ${dateOrder} DESC, t.track ASC, t.race_number ASC, t.created_at ASC`;
  // race: { course_type, distance, race_name, class_flags, race_base_name, top3, cancelled, settled } か null(レースが無い)
  let pairs;
  if (!raceId && !since) {
    // 全件・1か月分(購入履歴画面・集計画面): races を JOIN せず、レース一覧のキャッシュ(約100行。同じ実行環境で使い回し)から付ける
    const [{ results }, indexRows] = await Promise.all([
      env.DB.prepare(`SELECT t.* FROM tickets t WHERE ${whereParts.join(" AND ")} ${orderBy}`).bind(...binds).all(),
      getRaceIndexRows(env.DB),
    ]);
    const byId = new Map(indexRows.map((r) => [r[IDX.id], r]));
    pairs = (results || []).map((t) => {
      const r = t.race_id != null ? byId.get(Number(t.race_id)) : null;
      if (!r) return [t, null];
      const top3 = r[RACE_INDEX_TOP3];
      return [t, {
        course_type: r[IDX.course_type], distance: r[IDX.distance], race_name: r[IDX.race_name], class_flags: r[IDX.class_flags],
        race_base_name: r[IDX.race_base_name], top3: Array.isArray(top3) && top3.length ? JSON.stringify(top3) : null,
        cancelled: r[IDX.has_payout_rates] === 2, settled: r[IDX.has_payout_rates] === 1 || r[IDX.has_payout_rates] === 2,
      }];
    });
  } else {
    // 1レース分・期間指定: 対象が少ないので races を JOIN する(キャッシュの範囲の版を読むより少ない)
    const { results } = await env.DB.prepare(
      `SELECT t.*, r.id AS r_id, r.finish_order AS r_finish_order, r.payouts AS r_payouts,
              r.course_type AS r_course_type, r.distance AS r_distance,
              r.race_name AS r_race_name, r.class_flags AS r_class_flags, r.race_base_name AS r_race_base_name
       FROM tickets t
       LEFT JOIN races r ON r.id = t.race_id
       WHERE ${whereParts.join(" AND ")}
       ${orderBy}`
    ).bind(...binds).all();
    pairs = (results || []).map((row) => {
      const { r_id, r_finish_order, r_payouts, r_course_type, r_distance, r_race_name, r_class_flags, r_race_base_name, ...t } = row;
      if (r_id == null) return [t, null];
      const { cancelled, settled } = settledOf(r_payouts);
      return [t, { course_type: r_course_type, distance: r_distance, race_name: r_race_name, class_flags: r_class_flags,
        race_base_name: r_race_base_name, top3: top3Text(r_finish_order), cancelled, settled }];
    });
  }

  const gradedMap = await loadGradedRaceMapCached(env.DB);

  const items = pairs.map(([t, r]) => {
    const { category } = classifyRace(gradedMap, { race_name: r ? r.race_name : null, class_flags: r ? r.class_flags : null });
    return {
      ...t,
      selections: JSON.parse(t.selections),
      structure: t.structure ? JSON.parse(t.structure) : null,
      race_course_type: r ? r.course_type : null,
      race_distance: r ? r.distance : null,
      race_base_name: r ? r.race_base_name : null,
      race_finish_order: r ? r.top3 : null,
      race_cancelled: r ? r.cancelled : false,
      race_settled: r ? r.settled : false,
      race_category: category,
    };
  });

  if (month !== null) return monthResponse(request, items, monthKey);
  return jsonWithEtag(items, etag);
}
