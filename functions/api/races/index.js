import { backfillHorseNamesForRace, linkUnregisteredImportsToRace, requireAdmin, loadJockeyAliasMap, applyJockeyAliasesToEntries, loadHorseAliasMap, applyHorseAliasesToEntries, readJsonBody, jsonError, raceBaseNameOf, getRaceIndexRows, getRaceIndexSnapshot, RACE_INDEX_FIELDS, loadJockeyAliasMapCached, loadHorseAliasMapCached, loadGradedRaceMapCached, gradedRaceOf, guestRaceWindow, isGuestRace, enqueuePaceRecompute, raceCourseTypeOf, duplicateHorseNumberError } from "../_shared.js";

// GET: レース情報は全ユーザー共有の閲覧データなので、ログインしていれば誰でも見られる。
// (以前は全件を races_cache〈2026-09-12追加〉から返していたが、2026-10-08に全件取得とともに廃止した)
//
// ?since=YYYY-MM-DD(2026-09-13追加): 指定時は races_cache を経由せず
// `WHERE race_date >= ?`(idx_races_date使用)を直接実行する。買い目画面・
// 履歴画面のように「直近1ヶ月+未来レース全部」だけで足りる画面が、育ち続ける
// races全件のJSON直列化・エイリアス適用・転送を毎回抱える必要はないため
// (自然にバウンドされる範囲の直接SELECTはCLAUDE.mdの不変条件上も許容される)。
// 未指定時の全件取得(races_cache経由)は2026-10-08に廃止(400を返す)。詳細は
// docs/design/data-model.md「GET /api/races の範囲限定」参照。
// GET ?index=1 の本文・ETag の使い回し(2026-11-18)。キー: キャッシュの中身の署名|絞り込み。最大4件
const indexBodyMemo = new Map();

export async function onRequestGet(context) {
  const { request, env } = context;
  const params = new URL(request.url).searchParams;
  const since = params.get("since");

  // ?index=1(2026-10-07追加): 一覧用の軽いキャッシュ(races_index_cache)から、出走馬・払戻を除いた
  // 一覧だけを { fields: [...列名], rows: [[...], ...] } の表形式で返す(列名を行ごとに繰り返さず
  // 通信量を抑える)。予想登録画面・レース管理画面のレース選択用。出走馬等はレース1件ぶんだけ
  // GET /api/races/:id で取る。races_cache(約10MB)の解析・全出走馬の送信をやめるため
  // (CPU時間上限超過と利用者の通信量の対策。docs/design/data-model.md「レース一覧用の軽いキャッシュ」)。
  if (params.get("index") === "1") {
    const snap = await getRaceIndexSnapshot(env.DB);
    // ゲスト(2026-10-14。docs/design/guest.md)は次の開催週末の中央のレースだけ。
    // ゲスト画面からの取得(&guest=1)も、ログイン中でも同じに絞る(管理者がゲスト画面をゲストと同じ見え方で確認するため)
    const guestView = Boolean(context.data?.isGuest || params.get("guest") === "1");
    const win = guestView ? guestRaceWindow() : null;
    // 本文と ETag は、キャッシュの中身(snap.sig)と絞り込みが前回と同じなら使い回す(2026-11-18。JSON 化とハッシュに毎回数ミリ秒かかっていた)
    const memoKey = `${snap.sig}|${guestView ? `${win.from}~${win.to}` : "all"}`;
    let built = indexBodyMemo.get(memoKey);
    if (!built) {
      // 末尾の画面へ返さない列(RACE_INDEX_TOP3 以降。2026-12-19)は外す
      let rows = snap.rows.map((r) => (r.length > RACE_INDEX_FIELDS.length ? r.slice(0, RACE_INDEX_FIELDS.length) : r));
      if (guestView) {
        const di = RACE_INDEX_FIELDS.indexOf("race_date"), ti = RACE_INDEX_FIELDS.indexOf("track");
        rows = rows.filter((r) => isGuestRace({ race_date: r[di], track: r[ti] }, win));
      }
      // 内容のハッシュを ETag にし、ブラウザが前回と同じ値を送ってきたら 304(本文なし)を返す(2026-10-08)。
      // 一覧は約39万文字あり、開くたびに送り直していた。読み取りはキャッシュ約20行のままで変わらない。
      const body = JSON.stringify({ fields: RACE_INDEX_FIELDS, rows });
      const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(body));
      built = { body, etag: `W/"ri-${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}"` };
      indexBodyMemo.set(memoKey, built);
      while (indexBodyMemo.size > 4) indexBodyMemo.delete(indexBodyMemo.keys().next().value);
    }
    const { body, etag } = built;
    const headers = { "Cache-Control": "private, no-cache", ETag: etag };
    const sent = request.headers.get("If-None-Match") || "";
    if (sent.split(",").some((v) => v.trim() === etag)) return new Response(null, { status: 304, headers });
    return new Response(body, { headers: { ...headers, "Content-Type": "application/json" } });
  }

  // 2026-10-08: 範囲を指定しない全件取得(races_cache 経由。全レース・全出走馬 約7,000行の読み取り・約10MB)は廃止した。
  // どの画面からも使われなくなっており、誤って呼ばれると D1 の読み取り・CPU時間・通信量を大きく消費するため。
  if (!since) return jsonError("?since=YYYY-MM-DD または ?index=1 を指定してください", 400);
  // ?until=YYYY-MM-DD(2026-10-18): 馬券購入画面は選んだ日の分だけ取る(since=until=その日)。以前は開くたびに1か月分
  // (約450レース・1回約900行。2026-10-17 は231回で21万行)を出走馬込みで読んでいた。idx_races_date の範囲で引く
  const until = params.get("until");
  if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) return jsonError("until は YYYY-MM-DD で指定してください", 400);
  const { results: rows } = await env.DB
    .prepare(`SELECT * FROM races WHERE race_date >= ?${until ? " AND race_date <= ?" : ""} ORDER BY race_date DESC, track ASC, race_number ASC`)
    .bind(...(until ? [since, until] : [since]))
    .all();
  const results = rows || [];

  // entries[].jockey / entries[].horse_name は保存済みの表記ゆれをそのまま持つことが
  // あるため、読み取り時にもエイリアス(jockey_aliases / horse_aliases)で正規化して返す。
  // (races/index.js の GET は全画面が使う共通の入口。ここで揃えておくと予想画面の
  //  過去成績突き合わせ・集計などが一律に恩恵を受ける)。
  // 表示用の読み取りなので、エイリアスは短時間使い回す版で読む(2026-10-07。_lib/memo-cache.js)
  const [jockeyMap, horseMap, gradedMap] = await Promise.all([
    loadJockeyAliasMapCached(env.DB), loadHorseAliasMapCached(env.DB), loadGradedRaceMapCached(env.DB),
  ]);

  const items = results.map((row) => {
    let entries = JSON.parse(row.entries);
    entries = applyJockeyAliasesToEntries(jockeyMap, entries);
    entries = applyHorseAliasesToEntries(horseMap, entries);
    return {
      ...row,
      entries,
      finish_order: row.finish_order ? JSON.parse(row.finish_order) : null,
      payouts: row.payouts ? JSON.parse(row.payouts) : null,
      // 当たる重賞(馬券購入画面の「開催予定の重賞」用。2026-10-08)。無ければ null
      graded: gradedRaceOf(gradedMap, row),
    };
  });

  return Response.json(items);
}

// POST(新規登録): 管理者のみ実行可能。
export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;

  const { request, env } = context;

  const { data, error } = await readJsonBody(request);
  if (error) return error;

  const { race_date, track, race_number, race_name, course_type, distance, entries, finish_order, payouts } = data;
  // 斤量・条件(2026-12-15。出走馬表の画面で入れる。斤量は4種類だけ)
  const weight_type = /^(馬齢|定量|別定|ハンデ)$/.test(String(data.weight_type || "")) ? data.weight_type : null;
  const class_flags = data.class_flags ? String(data.class_flags).slice(0, 100) : null;

  if (!race_date || !track || !race_number || !Array.isArray(entries)) {
    return jsonError("開催日・競馬場・レース番号は必須です", 400);
  }
  // 馬番の重複は保存しない(2026-11-13。_lib/entries-merge.js)
  const dupError = duplicateHorseNumberError(entries);
  if (dupError) return jsonError(dupError, 400);

  // 2026-08-16追加: 手動登録(netkeibaテキスト貼り付けからの一括入力を含む)された
  // 出走馬の騎手名を、保存前にjockey_aliasesテーブルで正規化する。これにより、
  // 例えば「戸崎圭」のように表記が欠落・ゆれた状態で入力されても、事前にエイリアスへ
  // 「戸崎圭 → 戸崎圭太」を登録しておけば、以後この経路で登録されるデータは
  // 統一された表記で保存される(docs/design/jockey-aliases.md「騎手名エイリアス管理」参照)。
  const aliasMap = await loadJockeyAliasMap(env.DB);
  const horseAliasMap = await loadHorseAliasMap(env.DB);
  const normalizedEntries = applyHorseAliasesToEntries(
    horseAliasMap,
    applyJockeyAliasesToEntries(aliasMap, entries)
  );

  try {
    // 新規登録時も、出走馬表と同時に着順・払戻が入力されているケースがあるため
    // (例: 結果が既に出ているレースを後から一括登録する場合)、finish_order/payouts も保存する。
    const result = await env.DB.prepare(
      `INSERT INTO races (race_date, track, race_number, race_name, race_base_name, course_type, distance, weight_type, class_flags, entries, finish_order, payouts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        race_date,
        track,
        race_number,
        race_name || null,
        raceBaseNameOf(race_name),
        raceCourseTypeOf(course_type, { race_name }), // 障害レースは「障害」(2026-10-22)
        distance || null,
        weight_type,
        class_flags,
        JSON.stringify(normalizedEntries),
        finish_order ? JSON.stringify(finish_order) : null,
        payouts && Object.keys(payouts).length ? JSON.stringify(payouts) : null
      )
      .run();

    const raceId = result.meta.last_row_id;

    // このレースが未登録の間に取り込まれたCSVデータ(race_id未紐付け)があれば、ここで紐付ける。
    await linkUnregisteredImportsToRace(env.DB, raceId, race_date, track, race_number);
    // 出走馬表(馬名・騎手)が分かったので、紐付いた購入履歴のselectionsへ反映する。
    await backfillHorseNamesForRace(env.DB, raceId, normalizedEntries);
    // 馬番が確定していれば総合推奨馬の比率の計算待ちに積む(2026-10-14。_lib/pace-queue.js)
    await enqueuePaceRecompute(env.DB, [{ id: raceId, track, course_type: raceCourseTypeOf(course_type, { race_name }), distance, race_name, class_flags, entries: normalizedEntries }]);

    return Response.json({ ok: true, id: raceId });
  } catch (e) {
    if (String(e).includes("UNIQUE")) {
      return jsonError("同じ開催日・競馬場・レース番号のレースが既に登録されています", 409);
    }
    return jsonError("登録に失敗しました", 500);
  }
}
