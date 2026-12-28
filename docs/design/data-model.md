> `docs/DESIGN.md` から機能単位で分割したファイル。現状の仕様のみ記載。
> 「〜」参照 は `docs/design/` 内の見出し名(`grep -rn "見出し" docs/design/` で辿れる)。
> 過去の経緯・完了履歴は `archive/documents/BACKLOG_HISTORY.md`。

# データ構造

| データ | テーブル | 備考 |
|---|---|---|
| 通常購入 | `tickets` | 購入グループ`group_id` + 組み合わせ1点=1行。ユーザーごとに分離。`structure`列に購入方式(box/nagashi/formation)の入力構造をJSONで保持(2026-09-17〜。下記「購入方式の入力構造(tickets.structure)」参照) |
| CSV原本(Club JRA-Net等) | `imported_tickets` | 外部CSVの原本をそのまま保持。ユーザーごとに分離 |
| CSV購入グループ | `imported_ticket_groups` | CSVの1行=1購入グループ。ユーザーごとに分離 |
| CSV個別買い目 | `imported_ticket_items` | 組み合わせを個別買い目へ分解したもの。`user_id`は持たず、`imported_ticket_groups`とのJOINで所有者を判定する |
| 予想印 | `prediction_marks` | **1頭につき1つまで**(ドロップダウン選択式)。印の種類: ◎○▲△☆✓消(✓は2026-12-04追加)。ユーザーごとに分離(`UNIQUE(race_id, horse_number, user_id)`)。**`horse_number`はNOT NULL制約があるため、枠番・馬番が未確定の馬には印を付けられない** |
| 予想メモ・勝負レースフラグ | `prediction_notes` | レース単位の自由記述メモ(`prediction.html`)+「勝負レース」フラグ(`is_key_race`。2026-09-12追加。ONのレースは馬券購入画面のレース一覧に★表示。2026-12-05〜 数値で種類: 0 なし・1 ★・2 堅・3 荒・4 見。screens.md「勝負レース(★・堅・荒・見)」)。ユーザーごとに分離(`UNIQUE(race_id, user_id)`)。詳細は`docs/design/screens.md`「予想登録画面」 |
| 馬メモ | `horse_notes` | 馬名をキーに継続管理。馬名はtrim/空白正規化+`horse_aliases`で保存。ユーザーごとに分離(`UNIQUE(horse_name, user_id)`)。**馬名がキーのため、枠番・馬番の有無に関係なく常に利用できる** |
| 馬名エイリアス | `horse_aliases` | 表記ゆれ側の馬名 → 正しい馬名 の対応表。全ユーザー共有。`race_results` と `races.entries` の馬名表記が食い違い、予想画面の過去成績が紐付かない問題への対応。詳細は `docs/design/horse-aliases.md` |
| 騎手名エイリアス | `jockey_aliases` | 表記ゆれ側の騎手名 → 正しい表記。全ユーザー共有。詳細は `docs/design/jockey-aliases.md` |
| ユーザーアカウント | `users` | ログイン画面から自己登録できる(招待コード等の制限なし)。ログイン成功時刻を`last_login_at`に記録する。最終操作日時を`last_active_at`に10分に1回まで記録する(2026-12-25) |
| レース | `races` | 出走馬表(予定)・着順(上位3着)・払戻・レース条件を保持。全ユーザー共有 |
| レース結果詳細 | `race_results` | 馬単位の確定結果(全着順・タイム・着差・馬体重・コーナー通過順位等)を1頭1行で記録。全ユーザー共有。詳細は下記「レース結果の詳細記録(race_results)」参照 |
| racesの事前計算キャッシュ | `races_cache` | `races`全件をJSON配列としてチャンク分割して保持。詳細は下記「races全件取得の事前計算キャッシュ(races_cache)」参照 |

### 購入方式の入力構造(tickets.structure。2026-09-17〜)

購入履歴画面(`app.js`)の馬券ダイアログは、購入方式(box/nagashi/formation)ごとの
「入力した形」(ボックスの馬番一覧・ながしの軸/相手・フォーメーションの着順ごとの
馬番ゾーン)を表示する。従来はこれを`tickets.selections`(実際に生成された組み合わせの
結果)から逆算(`public/ticket-view.js` `describeGroupSelections()`)していたが、
**着順なし券種(三連複・馬連・ワイド・枠連)のフォーメーションは、組み合わせ生成時に
馬番昇順へ正規化される(`public/combos.js` `dedupeUnordered()`)ため、入力時のゾーン分け
情報が保存後には復元不可能**という制約があった。

対応方針は「過去の購入データ・CSV取込データはこの制約を許容し従来の推測ロジックのまま
とする(遡及対応はしない)。今後の画面購入(カゴ経由)分のみ、購入モーダルが入力時点で
既に保持している構造情報をそのまま保存し、表示側はそれを最優先で使う」とした。

- `tickets.structure`(TEXT、NULL許容)に、method(box/nagashi/formation)に応じた
  JSONを保存する。`method='normal'`(通常/単勝/複勝)は組み合わせが常に1通りのため
  `structure`は常にNULL。
  ```jsonc
  // method = "box"
  { "numbers": [1, 2, 3, 4] }

  // method = "nagashi"
  { "axis": [3], "partners": [1, 2, 5, 7], "multi": false }
  // axis.length===1 && multi===false → 「軸1頭流し」
  // axis.length===1 && multi===true  → 「マルチ」
  // axis.length===2 && multi===false → 「軸2頭ながし」
  // axis.length===2 && multi===true  → 「軸2頭マルチ」
  // 着順あり券種(馬単・三連単)のmulti===falseのみ、2026-10-01以降は軸馬を置いた着順を追加で持つ
  // (axisは昇順ソート済みで着順を持たないため)。キーは着順(1始まり)、値は馬番:
  { "axis": [5], "partners": [1, 2, 3], "multi": false, "axis_positions": { "2": 5 } }       // 三連単 2着流し
  { "axis": [2, 7], "partners": [1, 4], "multi": false, "axis_positions": { "1": 7, "3": 2 } } // 三連単2頭軸 1・3着
  // 履歴の券面表示(app.jsのticketMultiSelectionHtml())が軸/相手の列を着順どおりに並べるのに使う

  // method = "formation"
  { "slots": [[3, 5], [1, 2, 3, 4], [1, 2, 3, 4, 5, 6, 7]] }
  ```
- 保存元は`public/buy-purchase-modal.js`の`buildCurrentPurchasePayload()`(購入モーダルの
  `state`から組み立てる)。カート(`public/cart.js`)を経由して
  `POST /api/tickets/bulk`のグループペイロードに含まれ、同一`group_id`の全チケット行に
  同じ`structure`が保存される。
- 表示側(`public/app.js`)は`tickets.structure`があればそれを最優先で使い、無ければ
  (過去データ・CSV取込)従来の`describeGroupSelections()`推測ロジックにフォールバックする。
  詳細は`docs/design/screens.md`「購入方式グループのダイアログ」参照。

### races全件取得の事前計算キャッシュ(races_cache。2026-09-12〜)

`GET /api/races`(全画面共通の入口)・データ検索画面「レース成績」タブ・購入履歴画面の
CSV取込一覧(コース種別・距離の付与)など、`races`を無条件に全件SELECTする箇所が
複数あった。`races`は「元々軽いテーブル」という前提で許容されてきたが、開催が
積み重なるほど育ち続けるテーブルであり、2026-09-12に`imported_ticket_items`で
実際に発生した障害(全ユーザー・全件SELECTをテーブルが育つ前提の無い設計のまま
放置し、D1日次行読み取り上限の75%を1エンドポイントだけで消費した。ユーザー数
2〜4人時点で発生。ユーザー数増加を見据え先回りで対応)と同じ構造のリスクが
あったため、`race_stats_cache`(下記「データ検索画面のレース成績集計」参照)と
同じ発想で導入した。

- `races_cache`に`races`の全カラムをJSON配列で保持する
  (`_lib/races-cache.js`の`getAllRacesRaw()`/`recomputeRacesCache()`)。
- 無効化はDBトリガー(`schema.sql`/`migration.sql`の`@STEP: races_cache_chunked`)で行う。
  `races`への INSERT/UPDATE/DELETE があれば自動的に`races_cache`の全行が削除され、
  次回読み取り時に自動再計算される。`race_stats_cache`と異なり、`races`は
  全カラムをキャッシュしているため列を限定せず全ての更新で無効化する。
- 呼び出し側(`races/index.js`・`data-search/race-stats.js`・`ticket-imports/index.js`)
  は必要な列だけをメモリ上で取り出して使う。返る行の形は元の`SELECT * FROM races`と
  同じ(entries/finish_order/payoutsはJSON文字列のまま。各呼び出し側の既存の
  `JSON.parse`はそのまま使える)。

**チャンク分割(2026-09-12。障害対応)**: 導入当初は`races_cache`を1行固定にして
`races`全件を1つのJSONにまとめていたが、同日中に結果CSV18ファイルの一括インポートで
`races.entries`/`finish_order`/`payouts`が多数のレース分まとめて埋まり、累積JSONが
D1の「1行(1カラム値)あたり2,000,000バイト」の上限を超えて`UPDATE races_cache`が
失敗、`GET /api/races`に依存する馬券購入画面・データ検索画面・レース管理画面が
軒並み500になる障害が発生した。`races`は今後も無制限に育ち続けるテーブルであり、
1行固定のままではインポート件数を絞っても遅かれ早かれ同じ場所で再発するため、
`races_cache`を複数行(チャンク)に分割して保持する方式に変更した。

- `recomputeRacesCache()`は`races`全件を読んだ後、行ごとのJSONバイト数を積算し、
  `CHUNK_MAX_BYTES`(1,500,000バイト。2MB上限に対する安全マージン)を超える手前で
  新しいチャンクに切り替える。件数ベースではなくバイト数ベースで区切っているのは、
  1レースあたりのJSONサイズが`entries`/`finish_order`/`payouts`の内容量によって
  大きくばらつくため(結果未確定のレースは小さく、結果確定済み・出走頭数が多い
  レースは大きい)。
- `races_cache`の行は`chunk_index`をキーに複数行持つ(`id=1`固定ではない)。
  `getAllRacesRaw()`は全チャンクを`chunk_index`順に読んで`payload`(JSON配列)を
  連結し、元の`SELECT * FROM races`と同じ配列に戻す。
- 無効化(トリガー)は`races_cache`の全行をDELETEするだけにした(チャンク数が
  可変なため、特定行のUPDATEでは無効化しきれない)。次回`getAllRacesRaw()`が
  空を見て全チャンクを再計算・再保存する。
- バイト数の計算は`TextEncoder`でUTF-8バイト長を測る(`String.length`は
  UTF-16コード単位数であり、日本語(馬名・騎手名・レース名等)を含むJSONでは
  実際のバイト数を大きく過小評価するため、それで見積もると同じ2MB上限に
  再び到達しうる)。

**保存失敗時のbest-effort化(2026-09-12。同日2度目の障害対応)**: チャンク分割
導入直後、`recomputeRacesCache()`の`races_cache`への保存(`db.batch`)に例外処理が
無かったため、D1の日次rows_written上限(10万/日)に迫っていたタイミングで保存が
失敗するたびに例外を投げていた。その結果「保存できない→次のアクセスでまた`races`
全件を再計算のため読み直す→また保存に失敗」というループに陥り、本来1回読めば
済むはずの`races`全件SELECT(数千行)を画面を見るたびに繰り返し発生させてしまい、
D1のもう一方の上限であるrows_read(500万/日)まで先に使い切って、読み取りを含む
全てのD1クエリが失敗する状態(=全画面で情報が見れない状態)を招いた。対策として、
`recomputeRacesCache()`の保存処理をtry/catchで囲み、**保存に失敗しても`races`から
読み取れた結果(`rows`)はそのまま呼び出し元へ返す**ようにした(次回のアクセスで
再度保存を試みるだけで、読み取り自体は保存の成否に関係なく常に成功する)。
D1無料枠の日次上限そのものの詳細・注意点は`CLAUDE.md`「絶対に破ってはいけない
不変条件」、当日の消費内訳の実例は`docs/BACKLOG.md`「D1無料枠の日次上限に関する
注意」参照。

### GET /api/races の範囲限定(?since)・単一レース取得API(2026-09-13〜)

`races_cache`導入(上記)はD1の日次rows_read上限対策として有効だが、`races`が
育つほど「`GET /api/races`のレスポンス自体(JSON直列化・エイリアス適用ループ・
クライアント側JSON.parse・転送量)」が重くなる問題は解決しない。ページ遷移後に
データが表示されるまでの体感速度(レイテンシ)を改善するため、**「元々全件を見る
必要がない画面」に限り、返す範囲を絞れるようにした**。

- `GET /api/races?since=YYYY-MM-DD`: 指定時は`races_cache`を経由せず、
  `SELECT * FROM races WHERE race_date >= ? ORDER BY race_date DESC, track ASC,
  race_number ASC`を直接実行する(`idx_races_date`使用)。「直近1ヶ月+当日以降の
  未来レース全部」のように自然にバウンドされる範囲での直接SELECTは、
  `CLAUDE.md`「絶対に破ってはいけない不変条件」の「件数が自然にバウンドされるなら
  可」に該当するため、事前計算キャッシュを経由する必要はない。
  `since`未指定時は従来通り`getAllRacesRaw()`(`races_cache`経由・全件)を返す
  (`races.js`・`races-entries-modal.js`・データ検索画面「レース成績」タブ・
  購入履歴画面CSV取込一覧は`since`を付けずに呼ぶため無変更で動く)。
- `GET /api/races/:id`(新設): 指定IDのレース1件だけを返す(`SELECT * FROM races
  WHERE id = ?`。id指定のためD1負荷は常に軽い)。存在しなければ404。
  範囲限定した一覧に無い(古い/未来過ぎる)レース1件だけが必要な場面
  (下記の深リンク・個別編集)で使う。

**呼び出し側の使い分け**:
- 馬券購入画面(`buy.js`)・購入履歴画面(`app.js`)の初期表示は
  `?since=<今日から1ヶ月前>`を付けて呼ぶ(直近1ヶ月+未来レース全部だけで足りる
  想定)。`?race=`深リンク(買い目画面)・金額の再計算(履歴画面、レースの
  `payouts`を使う)で対象レースが範囲外だった場合のみ、`GET /api/races/:id`で
  その1件だけ個別取得する。
- 予想登録画面(`prediction.js`)・レース管理画面(`races.js`・
  `races-entries-modal.js`)は対象外とし、`since`を付けずに全件取得を維持する。
  予想登録画面は`?race=`で指定された1レースだけでなく、ヘッダーの日付/競馬場/
  レース番号セレクト(`racesOnSameDate()`/`switchToRaceKeeping()`/`dates`一覧)で
  ページ遷移なしに任意の日付・レースへ切り替えるナビゲーションに全件の`races`を
  使っているため、範囲を絞るとこの切替機能が壊れる。レース管理画面も管理者が
  任意の過去月へカレンダーで移動して編集する用途のため同様に対象外。
  データ検索画面「レース成績」タブ・CSV取込一覧の内部呼び出し
  (`getAllRacesRaw()`直接呼び出し)も対象外。
  **(2026-10-07追記)** 上記の予想登録画面・レース管理画面の全件取得は、下記「レース一覧用の軽いキャッシュ」
  (`?index=1`)+ 1件取得(`GET /api/races/:id`)に置き換えた。

### キャッシュを範囲ごとに作り直す(2026-10-08〜)

**経緯**: 2026-10-08 に D1 の1日の読み取りが上限(500万行)の92%に達した。主な原因は次の2つ:
- レース一覧用の軽いキャッシュ(下記)・集計用の小さいキャッシュ(`docs/design/data-search.md`)が、レースや結果を
  1件でも変えると丸ごと消え、次に使われたときに全部を作り直していた(集計用は1回で race_results 約5万行を読む)。
  レースの編集・取込の多い日に作り直しが数十回(24時間で集計用32回・一覧用10回)起きた。
- 管理画面の登録馬一覧(`GET /api/admin/horses`)を前日に SQL の `json_each` で数える形にしたところ、展開した出走馬
  1頭ずつが D1 の読み取り行数に数えられ、1回約10万行(以前は約3,700行)になった。50音の行を押すたびに走っていた。
  → 馬名ごとのレース数のキャッシュ(`horse_names_cache`。下記の仕組み)を読む形にした。データ検索「馬情報検索」の
    候補(`GET /api/data-search/horse-search`)も同じ形(入力のたびに約10万行)だったため同じキャッシュを使う(1回 約20行)。
- (2026-10-10判明)さらに、1レース分の取得の `ORDER BY race_date DESC, ...` のせいで、本番 D1 が並べ替えを省くために
  `(user_id, race_date)` のインデックスを選び、その利用者の全購入(約2,900行)・全CSV取込グループ(約2,600行)を読んでいた
  (手元の SQLite では再現しない。本番の統計情報による)。1レース分のときだけ並び順を `+race_date`(インデックスで並べない)に
  して1行に。並び順の結果は同じ。
- (同日判明)予想登録画面・払戻入力の「1レース分の購入」の取得で、URLのレースIDを文字列のまま渡していたため
  `(user_id, race_id)` のインデックスが使われず、その利用者の全購入(1回 約2,700行+CSV取込 約2,500行)を読んでいた。数値にして渡す。

**仕組み**(`_lib/range-chunk-cache.js`。`@STEP: range_chunk_caches`):
- 対象は レース一覧用(`races_index_cache`)・集計用(`race_lineup_cache`)・馬名ごとのレース数(`horse_names_cache`。
  `_lib/horse-names-cache.js`。表記ごとの「出走表に載ったレース数」「結果に載ったレース数」)の3つ。
- 3つのキャッシュとも、1行 = races.id の範囲1つ分(`RANGE_SIZE` = 200件。`chunk_index = races.id / 200`)。
  1行に入るのは最大200レース分なので数十KB程度に収まる(D1 の1行2MBの上限に届かない。念のため1.5MBを超える行は保存しない)。
- DB トリガーは、変わったレース(結果ならそのレース)の範囲の行だけを消す。
- 読むときは全行と `MAX(races.id)` を読み、足りない範囲だけを DB から読み直して保存する(best-effort)。
  1範囲の作り直しの読み取りは数千行(以前の丸ごとの作り直しは約5万行)。足りない範囲が20を超えるときは全件を読む。
- payload は `{"v":2,...}`。`v` の無い行(以前の、バイト数で区切っていた形式)があれば全部作り直す
  (トリガーが古い〈表を丸ごと消す〉ままでも、毎回全部を作り直すだけで正しく動く)。
- **注意(D1の数え方)**: `json_each` で展開した要素も読み取り行数に数えられる。全レース分の `json_each` を
  画面操作のたびに走らせない(キャッシュの作り直しのように変更時だけ走るものに限る)。

**保存に失敗したときの予備**: キャッシュを保存できない(書き込み上限・一時的な不調等)と、画面を開くたびに同じ範囲を
作り直して読み取りが膨らむ(2026-09-12 の races_cache 障害と同じ構図)。保存できなかった範囲は、作り直した内容を
同じ実行環境のメモリに5分間持ち、その間は作り直さない(`_lib/range-chunk-cache.js` の `FALLBACK_TTL_MS`)。

### 変わったレースだけ差し替える(2026-10-16〜。`@STEP: cache_dirty`)

**経緯**: 範囲ごとの作り直しでも、開催日は取り込みのたびに一番新しい範囲が消え、4つのキャッシュ(上の3つ+勝ちタイムの
`race_time_cache`)の作り直しで1回あたり合わせて約2万行を読んでいた(直近3日でレース一覧のキャッシュ約75万行・馬名のキャッシュ約80万行)。

**仕組み**(`_lib/range-chunk-cache.js`):
- トリガーは範囲の行を消さず、`cache_dirty(tbl, race_id, claimed)` に「どのキャッシュの、どのレースが変わったか」を控える。
  値が本当に変わったときだけ控える(OLD と NEW を比べる)。すでに控えてあれば書かない。
- 読むときに控えを受け取り(まだ印の無い控えに `claimed=1` を付け、同じ batch で一覧を読む)、そのレースだけを DB から読み直して、
  範囲の行の中のそのレースの分を差し替える(`patch`。1レースで数十行の読み取り)。差し替える関数は表ごと
  (一覧・勝ちタイムは `patchRowsById`、集計用は騎手の辞書番号を付け替える `patchLineupChunk`)。
- 取りこぼし対策:
  - 処理中に同じレースがまた変わると、トリガーが `claimed` を0に戻す。保存のときは `claimed=1` のままの控えだけ消すので、次回もう一度差し替える。
  - 差し替えは、読んだときの行の版(`updated_at` = 時刻+乱数)が今も同じときだけ保存し、控えの削除も同じ batch で「その版で保存できたとき」だけ行う。
    別の実行環境が先に保存していたら、控えを残して次回やり直す。
  - 差し替えるレースが300を超える(一括補正の直後など)ときは、その範囲ごと作り直す。
- 馬名ごとのレース数(`horse_names_cache`)も、2026-11-02 からレースごとに差し替える。中身は範囲ごとに
  `{"v":3, "e":[[race_id, 表記, ...], ...], "r":[[race_id, 表記, ...], ...]}`(出走表・結果の表記をレースごとに重複なしで)。
  読むときにレースの数を表記ごとに数える(60秒使い回し)。
  差し替えるレースが300を超えて範囲を作り直すときだけ、行の保存から10分以内は作り直さず、少し古い内容のまま使う
  (その間、馬情報検索の候補・登録馬一覧は最大10分遅れて反映される)。
- **同じ実行環境で3秒使い回す**(2026-12-21〜): `loadRangeChunks` の結果を DB・表・版ごとに3秒だけ使い回し、同時に来たリクエストは1回の読み込みを待ち合わせる。
  以前は呼ぶたびに控えの印付け・各行の版(レース一覧で約106行)・`MAX(id)` を読んでいた(1日 約4万行)。保存の直後でも、3秒以内なら古い結果を返すことがある。
- **夜間の計算の写しの控え**(2026-12-21〜。`@STEP: nightly_snapshot_dirty`): 同じ `cache_dirty` に `tbl='nightly_snapshot'` の行も控える(トリガー `trg_nsnap_*`)。
  `claimed` は 0/1 ではなく夜間の計算の回の token(時刻のミリ秒)。範囲キャッシュの処理はこの行を読まない。docs/design/ops.md「夜間の計算の写し」
  **2026-12-17〜 300を超えても作り直さない**(`incremental: true`): 1回の読み込みで差し替えるのは300レース分の範囲までにし、残りは少し古い内容のまま使って
  次の読み込み(60秒の使い回しの後)で続きを差し替える(控えは残るので取りこぼさない)。12/16 は過去の取り込み直しが多く、
  全件の作り直し(1回 約26万行)が7回・約180万行で、D1 の読み取り上限を超える原因の一つになった。
  12/17 から勝ちタイムのキャッシュ(race_time_cache。全件の作り直しが8回・約250万行)と集計用のキャッシュ(race_lineup_cache)も同じ。
  **2026-12-19〜 勝ちタイムのキャッシュの全件の作り直しも軽くした**: 1着の行だけの部分インデックス `idx_race_results_winner`
  (race_id, time_text。@STEP: race_results_winner_index)で、全着順(約26万行)ではなく1着の行(約2万行)だけを読む。版を上げたとき等に
  同時に何回作り直されても上限に届かないようにするため。
  取り込み直しの多い日は、競馬場傾向タブ・補正タイム・レース成績・騎手検索への反映が数分遅れることがある。レース一覧のキャッシュ(races_index_cache)は新しいレースが出なくなるので今までどおり。
  - 以前(2026-10-16〜11-01)は中身が範囲ごと・表記ごとのレース数(`[表記, 数]`)で、レースごとに差し替えられないため、
    控えのある範囲(200レース分・約6千行)を作り直していた(10分に1回まで)。過去分の取り込みの日は多くの範囲が変わり、
    10/28 は全範囲の作り直し12回で約376万行(1日の読み取り上限の75%)、10/31 は範囲の作り直し12回で約81万行を読んだ。
    レースごとの形にしても大きさはほぼ同じ(v2 約461万文字 → 約400万文字の見込み。1つの範囲に同じ馬が2回出ることは少ないため)。
    反映後の最初の読み込みで v が変わるため全部を1回作り直す(約30万行)。
- 控えの表が無い(マイグレーション前)ときは、以前と同じく「トリガーが消した範囲を作り直す」だけで動く。**マイグレーションはコードの反映の後に適用する**。
- 以前の集計用のトリガーは、結果のタイム・性齢・馬体重・通過順だけの変更ではキャッシュを消していなかった(中身に入っているのに)。今は控える。

**全件取得の廃止**: 範囲を指定しない `GET /api/races`(全レース・全出走馬。races_cache 経由)はどの画面からも
使われなくなったため、2026-10-08 に 400 を返すようにし、`races_cache`(約10MB)と `_lib/races-cache.js` を削除した
(`@STEP: cleanup_unused_tables`)。

### 解析済みの範囲の行の使い回し(2026-11-18〜)

- `loadRangeChunks` は先に各行の版(`updated_at`)だけを読み、前回と同じ版の行は同じ実行環境で解析済みのものを使い、
  版が変わった行の中身だけを読む(`readChunkRows`)。版は保存のたびに新しくなるので、古い中身を使うことはない。読み取りの行数は変わらない。
- 以前は毎回全行の中身(レース一覧で約150万文字・集計用で約440万文字)を受け取って解析し、1回30〜40ミリ秒かかっていた
  (7日でレース一覧3,510回・107秒、集計用1,030回・43秒)。手元の写しで2回目以降は約5ミリ秒。
- `chunksSignature`: 範囲の行がどれも前回と同じなら同じ文字列。レース一覧(`getRaceIndexSnapshot`)は並べ替えを、
  `GET /api/races?index=1` は本文と ETag を、これが同じ間は使い回す。
- 範囲の行の payload・`getRaceIndexRows` の配列は使い回すので書き換えないこと。

### 設定表の写し(table_snapshots。2026-10-18〜。`@STEP: table_snapshots`)

**経緯**: 騎手名エイリアス(約360行)・重賞一覧(約140行)は、画面表示の読み取りAPIが同じ実行環境で2分だけ使い回して
(`_lib/memo-cache.js`)全件を読んでいたが、実行環境が入れ替わるたびに読み直すため、2026-10-17 は jockey_aliases を450回・16万行、
graded_races を514回・7万行読んでいた。

**仕組み**(`_lib/table-snapshot.js` の `loadTableSnapshot`): 全件を JSON にした写しを表 `table_snapshots(name, part, total, version, payload)` に持つ。
- 2,000件ごとに1行(`part`。`total` は全体の行数)。1行固定にしない(CLAUDE.md の不変条件)。
- 元の表のトリガー(`trg_snap_<表名>_ins/upd/del`)が `data_versions` の `snap:<表名>` 行の版数を上げる。写しの行は作ったときの
  版数を持ち、読むときは今の版数と同じ行だけを使う(管理画面・取込など、どこから表を変えても古い写しは使われない)。
- 写しが使えないときは、版数と全件を1つの batch(トランザクション)で読み、その版数で保存し直す(作っている間に表が変わっても、
  古い内容が新しい版数で残らない)。保存の失敗は握りつぶす(best-effort)。
- 使うのは画面表示用の `loadJockeyAliasMapCached`・`loadGradedRaceMapCached`(2分の使い回しはそのまま。切れたときに写しを読む)と、
  2026-10-20〜 DB へ書き込む処理が使う `loadJockeyAliasMap`(取り込み・レースの登録/保存・一括補正。使い回しは通さず、毎回写しを読む)。
  写しは読むたびに版数を比べるので、書き込む処理でも古いエイリアスにはならない。以前(10/18〜19)は書き込む処理だけ全件を読んでおり、
  取り込みの多い開催日に1日380回・約14万行になっていた。`loadGradedRaceMap`(毎回全件)は呼び出し元が無い。
- 調教師名エイリアス(`loadTrainerAliasMap`。馬柱の取り込みで1日に約100回・約3.6万行)はまだ写しにしていない(トリガーの追加が要る)。
- D1: 写しがあれば `data_versions` 1行+写しの行数(今は各1行)。手元の SQLite で、2回目以降1行・表を変えると作り直す・
  削除が反映される・4,499件で3行に分かれることを確認した。
- 馬名エイリアス(1回1行程度)・馬メモ(利用者ごと)は対象外。

### レース一覧用の軽いキャッシュ(races_index_cache。2026-10-07〜)

(2026-10-08〜: `GET /api/races?index=1` は内容のハッシュ〈SHA-1〉を ETag にし、ブラウザが前回と同じ値を送ってきたら
304〈本文なし〉を返す。一覧は約39万文字あり、開くたびに送り直していた)

**経緯**: `races_cache`(races の全カラム。2026-10-07時点で3,739レース・約10MB)を丸ごと解析する処理が
Cloudflare Workers のCPU時間上限を超えるようになった(`exceededResources`)。また予想登録画面・レース管理画面は
`GET /api/races`(全件)で全レース・全出走馬を丸ごと画面に送っており、開くたびに約1,000万文字(圧縮後でも数MB)の
通信が発生していた。一覧に要るのは日付・競馬場・R・レース名等だけのため、それだけを持つ軽いキャッシュを設けた。

- 実装: `functions/api/_lib/races-index-cache.js`(`getRaceIndexRows` / `getRaceIndex` / `RACE_INDEX_FIELDS`)
- 中身: `id, race_date, track, race_number, race_name, race_base_name, course_type, distance, class_flags,
  weight_type, weather, track_condition, post_time` と、印 `has_finish_order`(着順あり)・`has_payout_rates`
  (返還以外の払戻レートあり。`hasSettledPayoutRates()` と同じ判定)・`entry_count`(出走表の頭数)・
  `has_unconfirmed_numbers`(馬番未確定の馬がいる)。出走馬・着順・払戻の中身は持たない
- 保存: 行の配列を `chunk_index` ごとの複数行に分割(`races_cache` と同じ方式。2026-10-07時点で約39万バイト・1行)。
  作り直しは DB から必要な列だけを読み、印は SQL(`json_each` 等)で計算する。保存の失敗は握りつぶす(best-effort)
- 無効化: DBトリガー(`@STEP: races_index_cache`)。races の INSERT/UPDATE/DELETE で全行削除
- API: `GET /api/races?index=1` → `{ fields: [...列名], rows: [[...], ...] }`(列名を行ごとに繰り返さない表形式。
  画面側は `utils.js` の `fetchRaceIndex()` でオブジェクトの配列にする)。2026-10-07時点で約39万文字
  (旧 `GET /api/races` 全件は約1,010万文字)
- 使う側:
  - **予想登録画面**: 日付・競馬場・R のセレクトは一覧から、開いたレースの出走馬・着順・払戻は
    `GET /api/races/:id` で1件ぶん取る(切り替えのたびに1件。取得中に別レースへ切り替えたら古い結果は捨てる)
  - **レース管理画面**: 一覧・カレンダーの「結果確定」「出走馬◯頭」「枠番未確定」は印から判定し、
    出走馬表・払戻の編集モーダルを開くときに `GET /api/races/:id` で1件ぶん取る(`openWithRaceDetail()`)
  - **購入履歴・集計(CSV取込分のコース情報付与)**: `GET /api/ticket-imports` が使う(コース・距離・条件・レース名)
  - **重賞検索**: 対象レース探し(`graded-race.js`)は一覧で行い、選んだ最大11件だけ全列を `id IN (...)` で読む。
    出走馬詳細(`graded-race-horses.js`)は対象レースだけ全列、過去走のレース情報は一覧から
- 本番データでの確認(2026-10-07): 印は旧画面の判定(パース後の entries / finish_order / payouts)と3,739件すべて一致。
  重賞検索は140重賞すべてで旧方式と出力が一致(CPU 平均約33ms→約9ms)
- `races_cache`(全カラム)は `GET /api/races`(`?index` も `?since` も無い全件取得)だけが使う。画面からの全件取得は
  無くなったが、API としては残している
- **2026-12-19〜 行の末尾に着順の上位3頭(v3)**: 各行の `RACE_INDEX_FIELDS` の後ろ(`RACE_INDEX_TOP3` 番目)に、着順の上位3頭の馬番の配列
  (着順が無ければ null)を持つ。購入一覧(`GET /api/tickets` の全件)が races を JOIN せずに着順・払戻の印を付けるため。
  画面へ返す `GET /api/races?index=1` では外す(送る量は変わらない)。版を上げた後の全件の作り直しは約2万行
  (本番で200レース分が201行。この形の `json_each` は読み取り行数にほとんど数えられない)

### GET /api/tickets・GET /api/ticket-imports の範囲限定(?since / ?race_id)(2026-09-29〜)

いずれもこれまで`?`パラメータなし固定で、ログインユーザーの購入履歴・CSV取込履歴を
**常に全件**返していた。ユーザーごとの履歴が数千件規模に育つと、フル取得
(JOIN・JSON.parse・`classifyRace`ループ・レスポンスのJSON直列化)のCPUコストが
Cloudflare Workersの1リクエストあたりCPU時間上限に近づき、2026-09-29に実際に
`exceededResources`(CPU時間超過によるリクエスト失敗)がバースト発生した
(発生時は馬券購入画面・予想登録画面からの`GET /api/tickets`/`GET /api/ticket-imports`
呼び出しがボリュームの大半を占めていた。D1の日次行数上限は超えておらず、
D1無料枠の日次上限に関する注意〈上記〉とは別の障害)。

呼び出し側の実際の用途を見ると、購入履歴画面(`app.js`)・集計画面(`stats.js`)以外は
「全履歴」ではなく「特定の1レース分だけ」または「直近だけ」で足りていたため、
`GET /api/races?since=`(上記)と同じ考え方で範囲を絞れるようにした。

- `GET /api/tickets?race_id=<id>`: `tickets`側を`WHERE t.user_id=? AND
  t.race_id=?`に絞る。対象は常に「1レース分の購入」なので自然にバウンドされる。
- `GET /api/tickets?since=YYYY-MM-DD`: `WHERE t.user_id=? AND t.race_date>=?`
  (`idx_tickets_race_date`使用)。
- `GET /api/ticket-imports?race_id=<id>`: `imported_ticket_groups`側を
  `WHERE user_id=? AND race_id=?`に絞る。旧形式(`imported_tickets`。正規化前の
  生データ)は`race_id`を常に持たない=`race_id`指定時は絶対に一致しないため、
  このクエリ自体を省略する。
- `GET /api/ticket-imports?since=YYYY-MM-DD`: `imported_ticket_groups`側を
  `WHERE user_id=? AND race_date>=?`に絞る。同様に旧形式クエリは省略する。
- いずれも未指定時は従来通り全件を返す(`app.js`・`stats.js`は無変更で動く)。

**呼び出し側の使い分け**:
- 馬券購入画面(`buy.js`の`loadPurchasedRaceIds()`。レース一覧の「購入済み」
  バッジ表示専用で、レースIDの集合だけ分かれば十分)は`?since=<今日から1ヶ月前>`
  (`/api/races?since=`と同じ`monthsAgoDateKey(1)`)を付けて呼ぶ。
- 予想登録画面(`prediction.js`の`loadRaceTickets()`。表示中の1レース分の購入
  馬券だけを表示)・レース管理画面の払戻入力モーダル(`races-payout-modal.js`の
  `loadTicketsForRace()`。同じく1レース分)は`?race_id=<表示中のレースID>`を
  付けて呼ぶ(取得後にクライアント側で`race_id`一致フィルタをかけていたのを
  サーバー側フィルタに置き換えた)。
- 購入履歴画面(`app.js`)はカレンダーで任意の過去日へ遡れる仕様のため、
  集計画面(`stats.js`)は全期間の集計が前提のため、いずれも対象外(パラメータ
  なしで全件取得を維持)。

(2026-10-07: 上の `?race_id=` / `?since=` の絞り込みは、`user_id` 単独のインデックスで
そのユーザーの全購入を読んでから絞っていた。下記「読み取りを減らすためのインデックスと仕組み」で
組み合わせインデックスを追加した。)

**2026-10-18: 開催日の読み取りの見直し(2026-10-17 のログから)**。この日の読み取り約242万行のうち、購入の取得が約112万行だった。
- **購入履歴画面の編集・削除の後は、そのレースの分だけ取り直す**(`app.js` の `reloadTicketsForRaces`。`?race_id=` を通常購入・
  CSV取込の両方に。本番で1レース 67行)。以前は1件の金額の変更・削除のたびに全購入(1回約7,500行)を取り直しており、
  2026-10-17 は 12:15〜12:18 の4分で81回・61万行を読んでいた。レースの無い購入・11レース以上の一括削除・取得の失敗のときだけ全件。
  開いたときの全件取得(カレンダーの日ごとの合計に要る)と CSV 取込の後は従来どおり(変わっていなければ 304)。
- 購入履歴画面は開いたときに1か月分のレース一覧(`GET /api/races?since=`。1回約900行)を読まない。金額の編集で払戻を計算し直す
  ときに、そのレースだけ `GET /api/races/:id` で取る(ページの中で使い回す)。
- **`?until=YYYY-MM-DD`**(`GET /api/tickets`・`GET /api/ticket-imports`・`GET /api/races`): `?since=` と組み合わせて期間の終わりを指定する。
- **`?fields=race_ids`**(`GET /api/tickets`・`GET /api/ticket-imports`): 買ったレースの番号だけ `{ race_ids: [...] }` で返す
  (races を JOIN しない。CSV取込はグループだけ読む)。馬券購入画面の「購入済み」の色分けが、選んだ日の分だけ
  (`?since=その日&until=その日&fields=race_ids`。本番で 243行)を取る。以前は1か月分を全項目で読んでいた(1回約4,600行・
  10/17 は62回で29万行)。
- 馬券購入画面の表のレース(出走馬込み)も選んだ日の分だけ(`GET /api/races?since=その日&until=その日`。本番で約36レース・73行)。
  日付を選ぶたびにその日を取り、取った日は覚えておく。カレンダーの「レースのある日」の印は一覧用の軽いキャッシュ(`?index=1`)から作る。
  以前は開くたびに1か月分(約450レース・1回約900行。10/17 は231回で21万行)を読んでいた。

### 購入一覧(GET /api/tickets)の全件は races を JOIN しない(2026-12-19〜。ユーザー承認済み)

- **全件**(`?race_id`・`?since` が無い。購入履歴画面・集計画面): 購入(tickets)だけを読み、レース側の項目は
  レース一覧の軽いキャッシュ(`races_index_cache`。範囲の版を約100行・同じ実行環境で使い回し)から付ける。
  以前は馬券1枚ごとに races を JOIN してレースの行も読み(12/18 は1回約2.2万行・10回で約22万行)、払戻の JSON(`race_payouts`)を
  枚数分送っていた。読み取りは約半分、送る量も払戻の JSON の分だけ減る。
- **1レース分・期間指定**(`?race_id`・`?since`): 対象が少ないので今までどおり races を JOIN する(キャッシュの範囲の版を読むより少ない)。
- どちらも同じ形で返す(`tests/tickets-list.test.mjs` で確かめる):
  `race_course_type` `race_distance` `race_base_name` `race_category` は以前どおり。
  `race_finish_order` は着順の上位3頭の馬番の配列の JSON 文字列(例 `"[13,12,8]"`。着順が無ければ null。以前は着順の全部)。
  `race_payouts` はやめ、`race_cancelled`(取りやめ)・`race_settled`(払戻レートが1件以上。`hasSettledPayoutRates` と同じ規則。取りやめも true)。
  集計画面(`public/stats.js`)は上位3頭と取りやめ・確定の印しか使っていなかった。ETag の形の版 `TICKET_VIEW_SHAPE` は 14。

### 購入履歴(CSV 取込)の全期間の応答をまとめる(2026-11-18〜。ユーザー要望・仕様確認済み)

- 購入履歴画面・集計画面の全期間の取得は `GET /api/ticket-imports?compact=1`。明細ごとにグループ・レースの項目を繰り返さず、
  グループごとに `{ ...共通の項目, it: [[明細id, selections, amount, payout, is_hit, result_inferred], ...] }` で返し、
  画面は `public/utils.js` の `expandTicketImports` で以前の明細ごとの形へ戻す(旧形式の行 `items` はそのまま)。
- 明細約1.1万件(管理者)で応答が約5MB → 約1/3。読み取りは変わらない。`?race_id`・`?since` と `compact` の無い呼び出しは以前の形。
- 「差分だけ返す」案は取りやめた(払戻の再計算などで既存の明細が変わるため、取りこぼしなく伝えるのが難しい)。

### 購入履歴の月ごとの取得(2026-12-29〜。`@STEP: user_month_versions`。ユーザー承認済み「今後の運用も考えた設計に。利用者が少しずつ増える想定」)

- **背景**: 購入履歴画面・集計画面は開くたびに全期間を取り、その利用者の版数(`user_data_versions`)が変わっていれば全件を読み直していた。
  版数は買ったレースの結果・払戻が入るたびに上がるため、全レースを買う利用者(aitestuser。約2.8万件)は結果の多い日に開くたびに全件を読み、
  2026-12-28 は1時間で33回・約94万行になった。利用者と購入が増えるほど同じことが起きる。
- **版数**: 「利用者×月」の版数の表 `user_month_versions(user_id, ym, version)`。月は購入・取込のレースの日付(race_date)の頭7文字
  (日付が無い・1900 より前は `none`)。トリガー `trg_umv_*`(schema.sql)が、購入・取込の追加・変更・削除ではその利用者のその月を、
  レースの着順・払戻・コース等の変更ではそのレースを買った利用者の、その購入の月を上げる。上げる場面と書き込みの行数は以前の `trg_uv_*`(削除)と同じ。
  重賞一覧の変更は今までどおり全員共通の `data_versions` の `ticket_views`。
- **取り方**(`public/utils.js` の `fetchTicketHistory`):
  1. `GET /api/tickets/months` → `{ months: [{ ym, k }] }`(新しい月から。`none` は最後)。読むのはその利用者の月の数の行(1年で12行)と1行。毎回確かめる。
  2. 月ごとに `GET /api/tickets?month=YYYY-MM&k=<鍵>` と `GET /api/ticket-imports?compact=1&month=YYYY-MM&k=<鍵>`(同時に4か月まで)。
     鍵は「応答の形 `TICKET_VIEW_SHAPE`・利用者・全員共通の版数・その月の版数」。送られた鍵が今の鍵と同じなら `Cache-Control: private, max-age=31536000, immutable`
     で保存させる。鍵が URL に入っているので、月の中身が変われば別の URL になり、**変わっていない月は次に開いたときサーバーへの問い合わせも無い**。
     鍵が違う・無いときは今の鍵の ETag を付けて毎回確かめさせる(`no-cache`)。鍵はデータより先に読む(後に読むと、間の変更の分だけ古い中身が新しい鍵で保存されうる)。
  3. つないで以前の全件と同じ並び(日付の新しい順)にする。購入が取れない月があれば画面は空のまま(以前の全件の失敗と同じ)、取込が取れない月は取込なしで続ける(以前と同じ)。
  月の一覧が取れない(マイグレーション前)ときは以前の全件の取得に戻る。
- **読み取り**: 結果の入った日に開き直しても読むのはその月の分だけ(aitestuser で約5,000行。以前は約2.8万行)。初めて開くとき・ブラウザの保存が消えたときは
  全月を読む(全件と同じ行数+月ごとにレース一覧のキャッシュの版 約100行)。月の条件は (user_id, race_date) のインデックスの範囲で引く
  (`imported_tickets` は (user_id) のインデックスを (user_id, race_date) に置き換えた)。`tests/ticket-months.test.mjs`。
- 1レース分(`?race_id`)・期間指定(`?since`)・全件(`?month` 無し。古い画面のため残す)の ETag は、利用者の月の版数の合計(`SUM(version)`)を使う。
- 「差分だけ返す」案(上の「購入履歴(CSV 取込)の全期間の応答をまとめる」)と違い、月ごとに丸ごと返すので取りこぼしが無い。

### 馬メモの「変更なし(304)」(2026-11-18〜。`@STEP: horse_notes_versions`)

- `GET /api/horse-notes`(一覧・1レース分)は、利用者ごとの馬メモの版(`user_note_versions`。`horse_notes` のトリガーで上げる)と
  馬名エイリアスの版(`data_versions` の `horse_aliases`。`horse_aliases` のトリガー)を ETag に入れ、同じなら 304。
  1レース分は出走馬表の指紋も入れる。読むのは主キーで2行(1レース分は races 1行も)。以前は毎回メモを全件(1人約300行)読んでいた。
- マイグレーション前は ETag を付けず、以前どおり毎回返す。

### 読み取りを減らすためのインデックスと仕組み(2026-10-07〜)

`wrangler d1 insights --time-period 7d` で、読み取り行数の多い問い合わせを洗い出して対策した
(`@STEP: perf_indexes_ticket_views`)。

1. **組み合わせインデックス**: 以下はいずれも、1回あたり数百〜数千行を読んで数件を返していた。
   - `tickets(user_id, race_id)` / `tickets(user_id, race_date)`: `GET /api/tickets?race_id=` / `?since=`
   - `imported_ticket_groups(user_id, race_id)` / `(user_id, race_date)`: `GET /api/ticket-imports?race_id=` / `?since=`
   - `imported_ticket_groups(race_date, track, race_number) WHERE race_id IS NULL`(部分インデックス):
     未登録レースへの紐付け(`linkUnregisteredImportsToRace`・PDF取込時の一括紐付け)と未登録レース一覧。
     以前はテーブル全件を読んでいた
   - `horse_notes(user_id)`: 自分の馬メモ一覧(`UNIQUE(horse_name, user_id)` は先頭が馬名のため使えなかった)
   - 作成時に対象テーブルの行数分(2026-10-07時点で合計約2万行)の書き込みが1回だけ発生する。
2. **小さな設定表を同じ実行環境で短時間使い回す**(`_lib/memo-cache.js`): 騎手名・馬名エイリアスと
   重賞一覧は、ほぼすべての読み取りAPIが毎回全件を読み直していた。画面表示用の読み取りAPIは
   `loadJockeyAliasMapCached` / `loadHorseAliasMapCached` / `loadGradedRaceMapCached` を使い、
   同じ実行環境(isolate)の中で2分間(`MEMO_TTL_MS`)だけ結果を使い回す。
   - **DBへ書き込む処理(PDF/CSV取込・出走馬編集・馬メモ保存・一括補正・馬情報検索の馬情報保存)と
     管理画面の登録馬一覧は、従来どおり毎回読み直す**(古いエイリアスで正規化した値を保存しないため)。
   - 管理画面でエイリアス・重賞を変えると、その実行環境の分はすぐ捨てる(`invalidateMemo`)。
     別の実行環境では最大2分、変更前の内容で表示されることがある。
3. **購入履歴の「変更なし(304)」**(`_lib/ticket-view-version.js`): 購入履歴画面・集計画面は
   開くたびに全購入履歴を読み直しており、読み取り行数・CPU時間・利用者の通信量の大半を占めていた。
   - `data_versions` テーブルの `ticket_views` 行の版数を、購入履歴の表示に関わる表(`tickets` /
     `imported_ticket_groups` / `imported_ticket_items` / `imported_tickets` / `races`〈表示に使う列の
     UPDATEのみ〉/ `graded_races`)が変わるたびにDBトリガーで +1 する。
   - `GET /api/tickets` / `GET /api/ticket-imports` は ETag(ユーザーID+版数+`TICKET_VIEW_SHAPE`)と
     `Cache-Control: private, no-cache` を付けて返す。ブラウザが次回 `If-None-Match` で同じ値を
     送ってきたら、重い問い合わせをせずに 304 を返す(読むのは版数の1行だけ)。画面側の変更は不要
     (ブラウザが保存済みの中身をそのまま使う)。
   - 版数は全ユーザー共通の1行(誰かの変更で全員の保存分が無効になる。利用者が少ないため単純さを優先)。
   - **2026-10-16〜(`@STEP: user_data_versions`)は利用者ごと**: 全員共通の1行だと、レースを1件登録・更新しただけで全員が次に
     開いたときに購入履歴を全件(1人約2,900件+レースの表)読み直しており、開催日はほぼ毎回だった。今は `user_data_versions`
     (利用者ごとの版数)を、購入・CSV取込の変更ならその利用者、レースの着順・払戻・コース・距離・レース名・条件の変更
     (値が本当に変わったときだけ)ならそのレースを買った利用者(`tickets` と `imported_ticket_groups` を race_id で引く)だけ上げる。
     レースの追加では上げない(まだ誰も買っていない。CSV取込の紐付けは `imported_ticket_groups` の更新で上がる)。
     重賞一覧の変更(全員の重賞判定が変わる)だけは全員共通の `ticket_views` を上げる。ETag は両方の版数を入れる。
     利用者ごとの表が無い(マイグレーション前)ときは全員共通の版数だけを使う。**マイグレーションはコードの反映の後に適用する**。
   - トリガーは1行の変更ごとに1行の書き込みを足す(一括補正などで多くの行を書き換えると、その行数分増える)。
   - **応答の作り方(返す項目・重賞判定のルール等)を変えたら `TICKET_VIEW_SHAPE` を変えること**
     (変えないと、データに変更が無い利用者には古い形の応答が使われ続ける)。
   - `data_versions` が無い・読めない場合は ETag を付けず、従来どおり毎回返す。
4. **CSV取込の買い目の取得を1回に**: `GET /api/ticket-imports` は `group_id` を90件ずつ `IN (...)` に
   渡しており、全履歴では1回の表示で約29回の問い合わせになっていた。`imported_ticket_groups` と結合して
   1回で取る。(2026-10-08: 結合の形だと D1 では「直近分」でも買い目の表のほぼ全行〈1回約6,700行〉を読んでいたため、
   `group_id IN (SELECT id FROM imported_ticket_groups WHERE ...)` の副問い合わせの形にした)
5. **管理画面の登録馬一覧**(`GET /api/admin/horses`): `races.entries` を全件 JSON 解析していたのをやめ、
   馬名ごとのレース数を SQL(`json_each` + `GROUP BY`)で数える(CPU時間対策。読み取り行数は変わらない)。
6. 使われなくなった `race_stats_cache`(テーブル・トリガー・`_lib/race-stats-cache.js`)を削除した
   (docs/design/data-search.md 参照)。

### レース情報のコース種別・距離

`races`テーブルは`course_type`(TEXT)・`distance`(INTEGER)を持つ。

- `course_type`: `芝`/`ダート`/`障害`のいずれか。**任意入力**(NULL可)。
  一覧・カード等での表示時は`芝`→`芝`、`ダート`→`ダ`、`障害`→`障`と1〜2文字に短縮して表示する
  (保存値そのものはフルの日本語表記のまま)
- `distance`: メートル単位の整数。**任意入力**(NULL可)
- コース情報が無いレースを集計等で扱う場合は、フォールバックとして競馬場(`track`)単位で扱う
- **表示時の組み立て**: `public/utils.js`の`formatCourseText(courseType, distance)`が、
  コース種別・距離をそれぞれ独立した要素として組み立て、**登録されている方だけを表示する**
  (courseLabelが空(コース種別未入力)の場合でも、距離が入力済みなら距離だけを表示する)。
  `public/races.js`の`renderRaceRow()`(レース一覧カード)・`openPayoutModal()`(払戻モーダルの
  読み取り専用情報)、および`public/buy.js`の`renderGrid()`(購入画面のレース選択グリッド)が
  この共通関数を呼び出す。`races.html`は`utils.js`を各画面固有のJS(`races.js`等)より先に
  読み込む構成のため、この共有が成立している

### races.race_base_name(2026-09-24追加)

`races.race_name`は結果・出走馬PDFの正式表記(回次込み。例:「第11回紫苑ステークス」)の
まま保存する一方、`race_base_name`は`race_name`から回次(「第N回」)を除いたベース名
(例:「紫苑ステークス」)を保存する。将来のレース名検索(同じレースの年をまたいだ
過去履歴一覧化)・集計画面「レース別」の表示で使う。

- 計算は`raceBaseNameOf(rawName)`(`functions/api/_lib/race-classification.js`)。
  NFKC正規化 + 先頭の「第N回」除去に加えて、**先頭に誤って混入したグレードバッジ
  表記(「GⅠ」「J・GⅢ」等)も除去する**(結果PDF解析のズレでレース名抽出時に
  グレードバッジ単独行が先に拾われてしまい、`race_name`にバッジが混入したまま
  保存されているケースへの防御。`docs/design/graded-races.md`「突き合わせキー」参照)。
  回次・バッジのどちらが先に来ても(両方あっても)剥がせるよう、どちらにも
  マッチしなくなるまで繰り返し除去する
- `gradedRaceNameKey()`(重賞マスタとの突き合わせキー)は`raceBaseNameOf()`の結果に
  対して空白除去・略称化(ステークス→S等)を追加で行うよう、内部でこの関数を再利用する
  ようリファクタリングした(算出結果自体は変更なし)
- `race_name`を書き込む全経路(レース新規登録`POST /api/races`・編集`PUT /api/races/:id`
  ・出走馬一覧PDFインポート・JRAレース結果PDFインポート)で、`race_name`と同時に
  `race_base_name`を計算・保存する
- **集計画面「レース別」の表示名は`race_base_name`を優先し、無ければ`race_name`に
  フォールバックする**(`public/stats.js`の`renderRaceTable()`)。`tickets.race_name`・
  `imported_ticket_groups.race_name`は購入・取込時点のスナップショットで、後から
  `races.race_name`を修正しても追随しないため、`GET /api/tickets`・
  `GET /api/ticket-imports`は常に最新の`races.race_base_name`をJOINして
  `race_base_name`フィールドとして別途返す(購入・取込側の`race_name`自体は
  従来通りスナップショットのまま変更しない)
- 既存行への初回バックフィルは、管理画面「重賞管理」の「レースのベース名を
  再計算する」ボタン(`recomputeAllRaceBaseNames()`。全件SELECT→メモリ判定→
  変更行のみ`db.batch()`。何度実行しても安全)で行う。自動実行はしない
  - 2026-10-14: 登録・編集・取り込みで毎回自動で入るため、用途が分かりにくい画面のボタンは削除した。
    API `POST /api/admin/races/recompute-base-names` は残す(`raceBaseNameOf()` の規則を変えたときに、
    管理者のAPIトークンで手で呼ぶ)

### レース条件の詳細カラム

出走馬一覧PDF・JRAレース結果PDFいずれにも、以下のレース条件詳細が「発走時刻：hh時mm分」の
直後に1行で出現する(例: `3歳 未勝利（混合）［指定］ 馬齢 コース：1,400メートル（ダート・右）`)。
このうち以下を`races`テーブルのカラムとして保持している(スキーマは`schema.sql`に統合済み):

| カラム | 型 | 内容 | 例 |
|---|---|---|---|
| `weight_type` | TEXT | 斤量区分 | `"馬齢"` `"定量"` `"別定"` `"ハンデ"` |
| `class_flags` | TEXT | 条件フラグ等の生テキスト(指定/特指/混合/牝馬限定等をまとめて保持。構造化が難しいため生テキストのまま保存) | `"未勝利（混合）［指定］"` |
| `course_direction` | TEXT | コースの回り(左/右)。障害等、回りの概念が無いレースは`NULL` | `"右"` |
| `weather` | TEXT | 天候。結果PDFのみに出現(出走馬一覧PDFには無い) | `"晴"` |
| `track_condition` | TEXT | 馬場状態。結果PDFでは`"天候 晴 ダート 良"`のように天候とセットの1行で出現するが、**解析時に分離して別カラムに保存する** | `"良"` |
| `post_time` | TEXT | 発走時刻 `"HH:MM"`。2026-09-13追加(下記参照) | `"10:35"` |

**発走時刻について(2026-09-13追加)**: 以前は「発走時刻・本賞金・付加賞・調教師名・単勝オッズは
意図的に対象外」としていたが、JRAレース結果ページ(HTML)をユーザースクリプトで取り込む経路
(`docs/design/results-import.md`「ユーザースクリプトによるHTML取込み」参照)を追加したことで
発走時刻だけは副産物として取得できるようになったため撤回し、`post_time`カラムとして保持する
ことにした。出走馬一覧PDF・JRAレース結果PDFにはこの情報が含まれないため、この経路以外からは
値が入らない(既存のPDFインポート経路では常に`NULL`のまま)。馬券購入画面のレース選択グリッドに
表示する(`public/buy.js` `renderGrid()`)。**本賞金・付加賞・調教師名・単勝オッズは引き続き
対象外**(全馬分は結果ページ・結果PDFいずれにも存在しないため。理由は下記「レース結果の詳細記録」参照)。
**画面表示は一部のみ対応**: `class_flags` / `weight_type` は予想登録画面のヘッダー2行目で
条件バッジ「牝」(`class_flags` に「牝」を含み「牡」を含まない=牝馬限定。2026-10-25: 「牡・牝」〈牡馬・牝馬とも出られる。
菊花賞など〉にも付いていたため「牡」が無いときだけにした)・「H」(`weight_type` または
`class_flags` に「ハンデ」を含む=ハンデ戦)として表示している(`prediction.js`
`renderRaceHeader()`)。それ以外のカラム(`course_direction` / `weather` /
`track_condition` 等)およびレース一覧カード・払戻モーダルへの表示は未対応。残りは
`docs/BACKLOG.md`「クラスタN-4」として優先度低のタスクに残している。

### 出走馬(`races.entries`)の枠番・馬番

出走馬一覧PDFインポート(下記参照)対応により、`races.entries`(JSON配列)内の各出走馬
オブジェクトの`horse_number`は**null になりうる**(馬番の抽選前に登録するケースに対応する
ため)。`entries`はスキーマレスなJSON列のため、この仕様にDBマイグレーションは不要。

馬の同一性は、`horse_number`ではなく**`horse_name`(馬名)をキー**に判定する
(未確定時は馬名しか手がかりがないため。`horse_notes`が馬名をキーにしているのと同じ考え方)。
JRAの馬名は全国で一意に登録されるため、同一レース内に同名の別馬が存在する心配はない。
ただしPDF抽出結果の表記ゆれ(空白の入り方等)で同一馬が別馬として扱われないよう、
比較前には`horse_notes`等と同じ正規化(全角スペース等の空白類を1つの半角スペースへ
畳み込み・trim)を必ず通すこと。

**枠番(`waku_number`)は馬番から自動計算して保存する(2026-08-30〜)**。JRAでは馬番の抽選後、
出走頭数に応じて機械的に枠番が割り当てられる(枠自体は抽選対象ではなく、頭数と馬番から
一意に決まる)ため、`horse_number`が確定していれば`waku_number`も確定させてよい。詳細は
下記「枠番は馬番から自動計算して保存する」参照。そのため、`horse_number`が`null`の間は
`waku_number`も計算しようがなく`null`のままだが、`horse_number`が確定すると同時に
`waku_number`も自動的に埋まる(PDFからは枠番をテキスト抽出できないため、この自動計算を
経由しない限り`waku_number`は永久に`null`のままになる)。

`horse_number`がnullの馬が1頭でも含まれるレースは、以下のように扱われる:

- **購入(`buy.js`)**: 選択・購入できない(「枠番・馬番が未確定のため購入できません」という
  案内を表示してブロックする。`hasUnconfirmedEntries()`)
- **予想印(`prediction.js`)**: その馬の予想印セレクトは無効化される(`prediction_marks`が
  `horse_number NOT NULL`のため、そもそも保存できない)。一覧の並び順は、馬番が無い馬がいる
  場合は馬名(五十音)順にフォールバックする
- **馬メモ(`horse_notes`)**: 馬名がキーのため、通常通り利用できる(制限なし)
- **レース管理画面(`races.js`)**: 出走馬登録状況バッジに「(枠番未確定)」の表示が付く
- **枠連(wakuren)の払戻判定**: `waku_number`が未確定の出走馬が絡む枠連馬券は、的中組み合わせ
  自体を算出できないため「不的中(0円)」と断定せず「判定不能(未確定のまま)」として扱う
  (詳細は下記「払戻確定時のticket反映」参照。2026-08-30の自動計算導入後は、`horse_number`が
  確定していれば`waku_number`も同時に確定するため、この「判定不能」状態は実運用上ほぼ
  「馬番自体が未確定」の場合に限られる)

### 枠番は馬番から自動計算して保存する(2026-08-30〜)

JRAの馬番は抽選で決まるが、**枠番自体は抽選対象ではなく、出走頭数と馬番から機械的に
一意に決まる**(8頭以下は1頭1枠、9頭以上は余りを大きい枠番(7・8枠)側から順に1頭ずつ
多く割り振る)。そのため、**馬番が確定していれば枠番も確定できる**という前提のもと、
`mergeEntriesByHorseName()`(`functions/api/_lib/entries-merge.js`)内で、馬番が確定していて枠番が
未確定(`null`)の馬について自動計算し、確定値としてDBへ保存する。

計算ロジック(`computeWakuNumberFromHorseNumber(horseNumber, horseCount)`)は`races-entries-modal.js`の
出走馬表編集画面が使う`defaultWakuNumber()`と同じアルゴリズムをバックエンド側に複製した
もの(フロント専用グローバルスクリプトのためモジュールimportができず、共通化していない)。
`horseCount`は`entries`配列全体の件数を使う。

**8頭以下の扱い(2026-09-08修正)**: 8頭以下は例外なく「枠番=馬番」なので、両関数とも
`horseCount <= 8` で早期リターンする。以前は8頭以下でもループを回していたため、
`horseCount <= 7` のとき`base = Math.floor(horseCount/8) = 0`になり、若い枠から順に「0頭」が
割り当たって枠番が全体的に後ろへずれる不具合があった(例: 5頭立てで馬番1が枠4になる)。

**既に誤った枠番で保存済みのレースの補正**: 通常、確定済みの`waku_number`は再インポートでも
上書きしない。ただし`mergeEntriesByHorseName()`は例外として、**馬番が1〜Nの連番で揃った
8頭以下の出走馬表**に限り、`waku_number`が`horse_number`と一致しない馬の枠番を再計算値で
上書きする(8頭以下は枠番に選択の余地が無いため安全)。旧バグで誤保存されたレースは、
同じPDFを再インポートすれば自動的に補正される。

この計算は`mergeEntriesByHorseName()`を経由する2つの取込経路
(`functions/api/races/entries-import.js`・`functions/api/races/results-import.js`)の
両方に自動的に適用される。既に確定済みの枠番(手動入力等)は原則上書きしない(`waku_number`が
`null`の場合のみ計算する)。例外は上記「補正」のケースのみ。

**過去に取り込んだレース(旧仕様で`waku_number`がnullのまま保存されているもの)を直すには**、
該当PDFを同じインポート機能で再度取り込み直せばよい。マージ処理の中で既存`entries`の
`waku_number`も同じロジックで埋められるため、専用の一括補正機能は用意していない。

**枠連(wakuren)馬券の払戻判定への影響**: 枠連の的中判定は購入時点の`selections`ではなく、
清算時点で`races.entries`から最新の`waku_number`を引いて判定する実装になっている
(`computeWinningCombos`の`wakuOf()`)。そのため、この変更を適用した状態でレース確定・
払戻計算を行えば、これまで「枠番未確定のため判定不能」だった枠連馬券も正しく的中/不的中
判定されるようになる(既存の判定ロジック自体は変更していない)。

**2026-08-30より前の設計との違い(履歴)**: 以前は「木・金の出走馬インポートが省略され
結果PDFのみでレースが登録される運用がありうるため、推定値をDBに保存すると誤った
的中/不的中が確定するリスクがある」という理由で、推定値は表示専用(`races.js`側がその場で
計算するだけ)にとどめ、DBには保存しない方針だった。「馬番が確定すれば枠番は一意に決まる
(抽選対象ではない)」という前提をプロジェクト側で確認できたため、この方針を転換した。

### `races.entries`への性齢・負担重量の追加

出走馬一覧PDFの馬柱には性齢(例: `牡2`)・負担重量(例: `55.0kg`)が含まれている。これは
「レース前の予定情報」であり、通常はレース確定後の値と一致するが、稀に負担重量が変わる
ケース(騎手変更に伴う減量特典の有無等)もありうるため、以下の2箇所に分けて保持する:

- `races.entries[].sex_age` / `races.entries[].weight_carried`: 出走馬一覧PDF取込時点の
  予定値。出走馬一覧インポートの共通マージルール(下記参照)に従い、木→金の未確定→確定の
  一方向更新で扱う
- `race_results[].sex_age` / `race_results[].weight_carried`: レース結果PDF取込時点の
  確定値(こちらが最終的な正)

**JRAレース結果PDFインポートは `races.entries` 側にも反映する(2026-09-11修正)**。
`public/jra-result-pdf.js`(2026-10-16 削除。以下は経緯)は完走馬の性齢・負担重量を `race_results` 用の詳細行
(`jraResultParseFullResultRow`)・取消/除外/中止の専用行(`jraResultParseScratchRow` /
`jraResultParseStopRow`)からそれぞれ抽出しているが、**以前はそれを `race_results` にしか
反映しておらず、同時に構築している `entries`(`races.entries` へマージされ、予想登録画面の
馬名行に表示される配列)には性齢・負担重量を渡していなかった**。そのため、出走馬一覧PDFを
取り込まずレース結果PDFのみで登録したレースは、`race_results` には性齢・負担重量が
正しく入っているのに、予想登録画面(`entries` 参照)では馬名・騎手しか出ない不具合が
あった(2026-09-11発覚)。`jraResultApplySexAgeWeightToEntries()` で `entries` 側にも
反映するよう修正。**修正前に取り込み済みのレースは、この修正だけでは直らず、該当の
結果PDFを再取込する(または `race_results` から `races.entries` への一括バックフィルを
別途実行する)必要がある。**

**単勝オッズは`races.entries`に追加しない**(時々刻々変わる値であり、時価スナップショットを
保存する意義が薄いと判断したため)。

**馬体重は`races.entries`に追加しない**(出走馬一覧PDF公開時点では基本的に常に空欄であり、
実際に値が入るのはレース結果確定後のため。`race_results.body_weight`にのみ保持する)。

