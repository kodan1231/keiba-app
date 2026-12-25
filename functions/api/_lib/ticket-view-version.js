// 購入履歴の読み取りAPI(GET /api/tickets・GET /api/ticket-imports)で、前回から何も変わっていなければ
// 中身を作らずに「変更なし(304)」だけを返すための仕組み(2026-10-07追加)。
//
// 背景: 購入履歴画面・集計画面は開くたびに全購入履歴(数千件)を読み直しており、D1の読み取り
// (7日間で約320万行)・CPU時間・利用者の通信量の大半を占めていた。
//
// 仕組み:
//   - data_versions テーブルの 'ticket_views' 行の version を、DBトリガーで「購入履歴の表示に
//     関わる表(tickets / imported_ticket_groups / imported_ticket_items / imported_tickets /
//     races / graded_races)のどれかが変わるたびに +1」する(schema.sql「data_versions」参照)。
//   - 応答に ETag(ユーザーID+version+TICKET_VIEW_SHAPE)を付け、Cache-Control: private, no-cache で
//     ブラウザに保存させる。次回ブラウザが If-None-Match で送ってきた値が今の ETag と同じなら、
//     重い問い合わせをせずに 304 を返す(画面側のコード変更は不要。ブラウザが保存済みの中身を使う)。
//   - data_versions が無い(マイグレーション未適用)・読めない場合は ETag を付けず、従来どおり毎回返す。
//
// 注意: 応答の作り方(返す項目・重賞判定のルール等)を変えたときは TICKET_VIEW_SHAPE を変えること。
// 変えないと、データに変更が無い利用者には古い形の応答(ブラウザ保存分)が使われ続ける。
// 2: 2026-10-22 障害レースの芝ダ障を「芝」から「障害」に直した(@STEP: jump_course_type。races の変更では版数が上がらないため)
// 3: 2026-10-22 重賞名の異体字(神戶新聞杯の「戶」)をそろえた(重賞判定が変わる)
// 4: 2026-10-22 目黑記念の「黑」・末尾の「(ハンデ)」等もそろえた
// 5: 2026-11-02 末尾の「競走」・途中で切れた「JBCレディスクラシ」もそろえた
// 6: 2026-11-14 阪神ジュベナイルフィリーズ・アメリカジョッキークラブC・東京スポーツ杯2歳S を重賞一覧の略称へ
// 7: 2026-11-17 2024年以前の「府中牝馬S」(10月)をアイルランドT に数える(resolveGradedKeyOfRace)
// 8: 2026-11-17 「産経大阪杯」→大阪杯、末尾の「(重賞)」を外す(葵S)
// 9: 2026-11-17 「夕刊フジオーシャンS」→オーシャンS
// 10: 2026-11-18 「ダービー卿チャレンジ」→ダービー卿チャレンジT
// 11: 2026-11-18 「アーリントンC」→チャーチルダウンズC
// 12: 2026-11-18 「阪神スプリングJ」→阪神スプリングジャンプ
// 13: 2026-11-18 「マーメイドS」→府中牝馬S(10月の府中牝馬S の付け替えは10月だけに)
export const TICKET_VIEW_SHAPE = "15"; // 15: 2026-12-25 ?fields=race_ids に hit_race_ids(的中したレース)
// export const TICKET_VIEW_SHAPE = "14"; // 14: 2026-12-19 race_payouts をやめ race_cancelled・race_settled、race_finish_order は上位3頭

// 今の ETag を返す。取れなければ null(ETag を使わない)。
// 2026-10-16〜(@STEP: user_data_versions): 利用者ごとの版数(user_data_versions)と、全員共通の版数(重賞一覧の変更だけで上がる)の
// 両方を入れる。以前は全員共通の1つだけで、誰かの購入やレースの登録・更新のたびに全員が購入履歴を全件読み直していた。
// 利用者ごとの表が無い(マイグレーション前)ときは、以前の全員共通の版数だけを使う。読むのは主キーで最大2行。
export async function ticketViewEtag(db, userId) {
  try {
    const row = await db.prepare(
      `SELECT (SELECT version FROM data_versions WHERE name = 'ticket_views') AS g,
              (SELECT version FROM user_data_versions WHERE user_id = ?) AS u`
    ).bind(Number(userId)).first();
    if (!row || row.g === null || row.g === undefined) return null;
    return `W/"tv${TICKET_VIEW_SHAPE}-u${userId}-g${row.g}-p${row.u ?? 0}"`;
  } catch (e) {
    try {
      const row = await db.prepare("SELECT version FROM data_versions WHERE name = 'ticket_views'").first();
      if (!row) return null;
      return `W/"tv${TICKET_VIEW_SHAPE}-u${userId}-v${row.version}"`;
    } catch {
      return null;
    }
  }
}

const CACHE_HEADERS = { "Cache-Control": "private, no-cache" };

// ブラウザが送ってきた If-None-Match が今の ETag と同じなら 304 の応答を返す。違えば null。
export function notModifiedResponse(request, etag) {
  if (!etag) return null;
  const sent = request.headers.get("If-None-Match") || "";
  if (!sent.split(",").some((v) => v.trim() === etag)) return null;
  return new Response(null, { status: 304, headers: { ...CACHE_HEADERS, ETag: etag } });
}

// JSON 応答に ETag を付ける(etag が null なら付けない)。
export function jsonWithEtag(body, etag) {
  return Response.json(body, etag ? { headers: { ...CACHE_HEADERS, ETag: etag } } : undefined);
}
