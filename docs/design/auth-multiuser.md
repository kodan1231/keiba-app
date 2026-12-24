> `docs/DESIGN.md` から機能単位で分割したファイル。現状の仕様のみ記載。
> 「〜」参照 は `docs/design/` 内の見出し名(`grep -rn "見出し" docs/design/` で辿れる)。
> 過去の経緯・完了履歴は `archive/documents/BACKLOG_HISTORY.md`。

# 認証・複数ユーザー対応

- 個別ログイン: ログイン画面の「新規ユーザー登録」から、誰でもユーザー名+パスワードで
  アカウントを自己登録できる(招待コード等の承認フローは無い)
- 管理者判定: DBにフラグを持たせず、Cloudflare Pagesの環境変数`ADMIN_USERNAMES`
  (カンマ区切りのユーザー名リスト)に含まれるユーザー名でログインした人だけを管理者として
  扱う。`functions/api/_lib/auth.js`の`isAdminUsername()`で判定し、`functions/_middleware.js`が
  リクエストごとに`context.data.isAdmin`へセットする
- セッション: Cookieのペイロードに`user_id`・`username`・有効期限を含め、`env.APP_PASSWORD`を
  HMAC署名鍵として利用する(ログイン用パスワードとしては使わないが、署名鍵としては流用する)
- **最終ログイン日時(`users.last_login_at`。2026-08-30〜)**: ログイン成功のたびに
  `functions/api/auth/login.js`が`UPDATE users SET last_login_at = datetime('now')`で
  更新する。新規登録(`functions/api/auth/register.js`)は成功と同時にログイン状態になる
  ため、登録日時をそのまま初期値としてセットする(新規登録直後のユーザーが「未ログイン」
  表示にならないようにするため)。この更新に失敗してもログイン処理自体は失敗させない
  (致命的でない付随処理として扱う)。管理画面(`admin.html`)の登録ユーザー一覧に
  「最終ログイン日時(JST)」列として表示する(`functions/api/admin/users.js`が返し、
  `public/admin.js`が`created_at`と同じ方式でJSTに変換して表示する)。
  2026-12-25〜 管理画面の列は下の「最終操作日時」に替えた(last_login_at は記録を続け、最終操作日時が無い人の代わりに出す)
- **最終操作日時(`users.last_active_at`。2026-12-25〜 ユーザー要望「ほんとのログインではなく最終操作時刻に」)**: ログインしている人
  (セッションの Cookie・個人用アクセストークン)の API の呼び出しのたびに、`functions/_middleware.js` が `waitUntil` で
  `_lib/auth.js` の `touchUserActivity` を呼ぶ(応答は待たせない)。D1 の書き込みを増やさないよう **1人につき10分に1回まで**:
  同じ実行環境では最後に書きに行った時刻を覚えて飛ばし、SQL も「前の記録から10分たっていない行は書き換えない」条件付き
  (`UPDATE users SET last_active_at = datetime('now') WHERE id = ? AND (last_active_at IS NULL OR last_active_at < datetime('now','-10 minutes'))`)。
  主キーで1行読むだけ(手元の EXPLAIN で `SEARCH users USING INTEGER PRIMARY KEY`)。見積もり: 書き込みは1人1日最大144行、
  読み取りは実行環境の数×6回/時×人数程度(数人なら1日数千行未満)。ゲスト・夜間の計算(cron)は記録しない。失敗しても操作は止めない。
  管理画面の登録ユーザー一覧に「最終操作日時(JST)」として出す(最大10分ずれる。記録がまだ無い人・最終ログインの方が新しい人は最終ログイン日時)。
  マイグレーション `users_last_active`(列を足すだけ)。適用前は `functions/api/admin/users.js` が列なしで読み直す
- **ユーザーの切り替え(2026-12-23〜)**: その端末で一度ログイン(または新規登録)したユーザーを最大5人まで覚えておき、
  パスワードを入れずに切り替えられる。
  - 覚え方: ログイン情報(セッションと同じ署名付きの文字列)を HttpOnly の Cookie `kbacc`(Path=/api/auth。画面の JS からは読めない)に
    `~` 区切りで入れる。各ユーザーの期限はセッションと同じ(ログインから30日)。期限が切れたユーザーは一覧に出ず、パスワードで入り直す。
    6人目を覚えると一番古いものを外す。D1 は読まない(署名を確かめるだけ)
  - `GET /api/auth/accounts`: 覚えているユーザー名と、今のユーザーかどうか。`POST /api/auth/accounts` `{action:"switch"|"forget", username}`:
    切り替え(セッションの Cookie をそのユーザーのものに差し替える。期限は覚えたときのまま)・一覧から外す。ログインしていなくても使える
    (ログイン画面の一覧のため)。管理者用アプリでは管理者のユーザーだけを出す・切り替えられる
  - 画面: ヘッダーのユーザー名の横の人のアイコンから一覧を開き、名前を押すと切り替えて読み込み直す。× で一覧から外す。
    一覧の一番下の「退場」はログアウトしてログイン画面へ(覚えたユーザーは残る。別のユーザーはログイン画面から入る)。
    ヘッダーの「退場」ボタンは2026-12-23にこの一覧の中へ移した。ログイン画面にも覚えたユーザーのボタンを出す
  - 「退場」はセッションだけ消し、覚えたユーザーは残す(共用の端末では × で外す)
  - 管理者がパスワードをリセットしても、覚えたログイン情報は期限まで使える(今のセッションと同じ扱い)
- **パスワード変更(本人。2026-09〜)**: 全画面共通ヘッダーのユーザー名(`#current-username`)
  クリックでモーダルを開き、現在のパスワードを照合したうえで自分のパスワードを変更する
  (`POST /api/auth/change-password`、`public/auth.js`)。他人のパスワードは変更できない
- **管理者によるパスワードリセット(2026-09-10〜)**: パスワードを忘れたユーザーの救済用。
  管理画面(`admin.html`)の登録ユーザー一覧の各行「パスワードリセット」ボタンから、
  管理者が入力した新しいパスワードで対象ユーザーの `password_hash` を上書きする
  (`POST /api/admin/reset-user-password`。`requireAdmin` でガード。本人の現在パスワード
  照合は行わない=管理者権限が本人確認を兼ねる)。自分自身は対象にできない
  (自分はヘッダーのユーザー名から変更する)。新しいパスワードの伝達は管理者が別途行う
  (メール等の通知手段は持たない)
  - `users.password_reset_pending`(2026-09-10追加。`INTEGER NOT NULL DEFAULT 0`):
    リセット実行で `1`。対象ユーザーがログイン中、全画面本文冒頭のバナー
    (`public/auth.js` `renderPasswordResetBanner()`。`GET /api/auth/check` が
    `password_reset_pending` を返す)で「パスワードを変更してください」と促す。
    **強制ではない**(閉じるボタンは無いが、変更しなくても操作は可能)。
    本人が `POST /api/auth/change-password` で自分のパスワードを変更すると `0` に戻り、
    バナーは消える。管理画面のユーザー一覧にも「パスワードリセット済み(本人の変更待ち)」
    と表示される
- **個人用アクセストークン(2026-09-13追加)**: JRAレース結果ページ上で動くユーザースクリプト
  (`docs/design/results-import.md`「ユーザースクリプトによるHTML取込み」参照)は、このアプリと
  同一オリジンではないためセッションCookieを使えない。代わりに管理画面「APIトークン」で
  発行したトークンを`Authorization: Bearer <token>`ヘッダーで送ってもらい、
  `functions/_middleware.js`がセッションCookieの代替として検証する
  (`functions/api/_lib/auth.js`の`verifyApiToken()`)。
  - トークンは発行者本人(管理者)の`users`レコードに`api_token_hash`(SHA-256ハッシュ)として
    紐付ける。平文は`POST /api/admin/api-token`のレスポンスでしか返さず、発行し直すと
    (`POST`を再実行すると)古いトークンは無効になる。パスワードと異なり高エントロピーな
    乱数のため、低速ハッシュ(PBKDF2)ではなくSHA-256の単純ハッシュで十分としている
  - トークンで認証されたリクエストの`context.data.isAdmin`は、そのトークンを発行した
    ユーザーの`username`から通常通り`isAdminUsername()`で判定する(トークン自体に
    管理者権限を持たせているわけではない)
  - `DELETE /api/admin/api-token`で無効化できる(`api_token_hash`をNULLに戻す)
  - セッションは `env.APP_PASSWORD` 署名のステートレストークンで DB に保存していないため、
    パスワードリセットしても対象ユーザーの既存ログインセッションは失効しない
    (本人のパスワード変更と同じ挙動)
- データの所有者(user_id)を持つテーブル: `tickets`・`imported_tickets`・
  `imported_ticket_groups`・`prediction_notes`・`prediction_marks`・`horse_notes`。
  いずれも全APIハンドラで`WHERE user_id = ?`のフィルタ、新規作成時の`user_id`セットを
  行っており、他ユーザーのデータは常に「存在しない(404)」として扱う
  (`imported_ticket_items`自体はuser_idを持たず、`imported_ticket_groups`とのJOIN経由で
  所有者を判定する)
- `races`(レース情報)・`race_results`は全ユーザー共有のデータであり、user_idを持たない。
  登録・編集・削除は管理者のみが行える(`functions/api/races/*`で`requireAdmin()`により
  ガードしている)。**共有データ(`races`/`race_results`)と`tickets`(ユーザーごとに分離)が
  またがる処理を書く際は、「管理者が見えている・操作できているデータ」と「実際に更新すべき
  対象データ」が一致するとは限らない点に注意すること**(下記「払戻確定時のticket反映」参照)
- CSVインポート時のレース自動作成は行わない。レースが未登録のまま取り込まれたデータ
  (`imported_ticket_groups.race_id IS NULL`)は、管理画面(`admin.html`)の「未登録レース一覧」
  から確認でき、管理者がそのレースを登録すると`linkUnregisteredImportsToRace()`により
  自動的に紐付く。**この「未登録レース一覧」(`GET /api/admin/unregistered-races`)は
  `imported_ticket_groups`を`user_id`で絞り込まず全ユーザー分を対象に集計しており、
  管理者自身のCSV取込データに限定されていない(通常購入`tickets`は購入フロー上、
  未登録レースへの購入自体が発生しないため対象外)**
- 紐付け(`linkUnregisteredImportsToRace()`)が更新するのは `race_id` だけで、
  `imported_ticket_groups.race_name`(取込時点のスナップショット。レース未登録なら空またはCSV上の名前)は
  更新しない。そのため `GET /api/ticket-imports` は、**レースと紐付いているグループは races の今の
  `race_name` を優先して返す**(2026-10-06。それまでは取込時点の値を返しており、レース登録前にCSVを
  取り込んだ購入は、後からレースを登録しても購入履歴画面でレース名が表示されなかった。後からレース名を
  修正した場合にも追随する)
- 既存データ(個別ログイン導入前のデータ)の扱い: DBマイグレーション直後はuser_idがNULLの
  ままなので、管理者アカウント作成後に`assign_existing_data_to_admin.sql`を1回実行して
  管理者アカウントへ一括で割り当てる運用とする(README参照)。「所有者を変更」する機能は
  用意していない

