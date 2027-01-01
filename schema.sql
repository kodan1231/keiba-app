-- 疑似馬券購入シミュレーター データベース スキーマ (FIX ver1.0)
--
-- 新規DBを構築する際に、このファイルを1回実行すれば最新版のテーブル一式が
-- 出来上がる。既存DBを更新する場合はこのファイルではなく migration.sql を使う
-- (README.md「DBマイグレーション方針」参照)。
--
-- セクション構成:
--   1. 認証(users)
--   2. レース(races) ... 全ユーザー共有
--   3. 通常購入(tickets)
--   4. 予想(prediction_notes / prediction_marks)
--   5. 馬メモ(horse_notes)
--   6. CSV取込 原本(imported_tickets)
--   7. CSV取込 正規化データ(imported_ticket_groups / imported_ticket_items)
--   8. 騎手名エイリアス(jockey_aliases)

-- ============================================================
-- 1. 認証
-- ============================================================

-- ユーザーアカウント。ログイン画面から自己登録できる(招待コード等の制限なし)。
-- 管理者かどうかはこのテーブルではなく、Cloudflare Pagesの環境変数ADMIN_USERNAMES
-- (カンマ区切りのユーザー名リスト)で判定する。
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  last_login_at TEXT,  -- 2026-08-30追加: ログイン成功のたびに更新する(未ログインはNULL)。
                       -- 新規登録時は登録日時を初期値としてセットする。管理画面の
                       -- 登録ユーザー一覧で表示する。詳細はdocs/DESIGN.md「認証・
                       -- 複数ユーザー対応」参照。
  last_active_at TEXT, -- 2026-12-25追加: 最終操作日時。ログインしている人の API の呼び出しで、10分に1回まで更新(_lib/auth.js の touchUserActivity)
  password_reset_pending INTEGER NOT NULL DEFAULT 0,
                       -- 2026-09-10追加: 管理者がこのユーザーのパスワードをリセットすると1になる。
                       -- 本人が自分でパスワードを変更すると0へ戻る。1の間は全画面共通の
                       -- バナーで本人にパスワード変更を促す(強制ではない)。詳細は
                       -- docs/design/auth-multiuser.md「管理者によるパスワードリセット」参照。
  api_token_hash TEXT,       -- 2026-09-13追加: 個人用アクセストークン(SHA-256ハッシュのみ保存)。
                             -- JRAレース結果ページ上のユーザースクリプトがCookieの代わりに使う。
                             -- 詳細はdocs/design/results-import.md「ユーザースクリプトによるHTML取込み」参照。
  api_token_created_at TEXT  -- 発行日時(管理画面での表示用)。無効化するとNULLに戻す。
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_api_token_hash ON users(api_token_hash);

-- 初期管理者アカウント: username=admin, password=password
-- (パスワードハッシュは pbkdf2$100000$<salt>$<hash> 形式)
-- 管理者として扱われるには、Cloudflare Pagesの環境変数 ADMIN_USERNAMES に
-- "admin" を追加する必要がある(README参照)。ログイン後、必要であればパスワードを
-- 変更する(現状アプリ内に変更機能は無いため、変更する場合はDBを直接更新する)。
INSERT OR IGNORE INTO users (username, password_hash) VALUES (
  'admin',
  'pbkdf2$100000$MStroT20U7oSgAlutNgvkw==$gkB+N7Q6VHmvVWx94Bs7oBqlHUk9DnWJRr9YnMasMS8='
);

-- ============================================================
-- 2. レース(全ユーザー共有)
-- ============================================================

-- レースマスター: 出走馬表(枠・馬番・馬名・騎手)と、確定後のレース結果(着順)を保持する。
-- 実世界の共通データのため全ユーザー共有。登録・編集・削除は管理者のみが行える
-- (APIハンドラ側でチェックする)。
CREATE TABLE IF NOT EXISTS races (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  race_date TEXT NOT NULL,        -- 開催日 (YYYY-MM-DD)
  track TEXT NOT NULL,            -- 競馬場
  race_number INTEGER NOT NULL,   -- レース番号 (1-12)
  race_name TEXT,                 -- レース名(任意。回次込み・正式表記のまま保存する)
  race_base_name TEXT,            -- race_nameから「第N回」等の回次を除いたベース名
                                   -- (2026-09-24追加。将来のレース名検索用。
                                   -- raceBaseNameOf()で計算し、race_name書き込み時に
                                   -- 同時に保存する。docs/design/data-model.md参照)
  course_type TEXT,               -- コース種別: 芝/ダート/障害(任意入力)
  distance INTEGER,               -- 距離(メートル・任意入力)
  weight_type TEXT,               -- 斤量区分: 馬齢/定量/別定/ハンデ(任意入力)
  class_flags TEXT,               -- 条件フラグ等の生テキスト(指定/特指/混合/牝馬限定等。任意入力)
  course_direction TEXT,          -- コースの回り: 左/右(該当なしはNULL)
  weather TEXT,                   -- 天候(JRAレース結果PDFのみに出現)
  track_condition TEXT,           -- 馬場状態(JRAレース結果PDFのみに出現。天候とは別カラム)
  entries TEXT NOT NULL,          -- JSON配列 [{horse_number, waku_number, horse_name, jockey, mark, sex_age, weight_carried}]
                                   -- horse_numberはnullを許容する(出走馬一覧PDF
                                   -- インポート対応。docs/DESIGN.md「出走馬(races.entries)の
                                   -- 枠番・馬番はnullを許容する」参照)。waku_numberは
                                   -- horse_numberが確定していれば頭数から自動計算して
                                   -- 保存されるため、horse_number確定後は基本的に常に
                                   -- 値が入る(2026-08-30〜。同ドキュメント参照)
  finish_order TEXT,              -- JSON配列 [horse_number, ...] 着順順(1着から)。未確定はNULL
  payouts TEXT,                   -- JSON { 馬券式: [{combo:[馬番...], rate:100円あたり払戻}, ...] }
  win_time_text TEXT,             -- 勝ちタイム(海外のレースだけ。2026-12-28。勝ち馬が外国の馬で結果が無いため。予想人気の材料の時計差。@STEP: races_win_time)
  field_size INTEGER,             -- 頭数(海外のレースだけ。2026-12-28。管理画面「海外の成績」で入れる。日本の馬の結果しか無いため。docs/design/overseas-runs.md。@STEP: races_field_size)
  prize_1st REAL,                 -- 1着の本賞金(万円。2026-12-15。netkeiba の取り込みで入る。docs/design/race-class.md)
  post_time TEXT,                 -- 発走時刻 "HH:MM"(2026-09-13追加。JRAレース結果ページ由来。
                                   -- 出走馬一覧PDF・結果PDFには無いため従来は保持していなかった。
                                   -- 詳細はdocs/design/results-import.md参照)
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(race_date, track, race_number)
);

CREATE INDEX IF NOT EXISTS idx_races_date ON races(race_date);
-- 海外の成績の一覧(2026-12-28)。field_size のある行(海外のレース。年に数十件)だけの部分インデックス。管理画面の一覧で races を全件見ない
CREATE INDEX IF NOT EXISTS idx_races_overseas ON races(race_date) WHERE field_size IS NOT NULL;

-- レース結果の詳細記録: 馬単位の確定結果を1頭1行で記録する(全ユーザー共有)。
-- races.finish_order/payouts(払戻判定用・上位3着のみ)とは独立した「記録・将来の
-- 集計参照用」の追加データ。docs/DESIGN.md「レース結果の詳細記録(race_results)」参照。
CREATE TABLE IF NOT EXISTS race_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  race_id INTEGER NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  horse_number INTEGER,
  waku_number INTEGER,         -- PDFからは取得できないため手動入力用の列としてのみ保持
  horse_name TEXT,
  sex_age TEXT,                 -- 性齢 例:"牡3"
  weight_carried REAL,          -- 負担重量 例:57.0
  jockey TEXT,                  -- 見習い減量記号を含む表記のまま保持
  status TEXT NOT NULL DEFAULT 'finished', -- finished/scratched(取消)/excluded(除外)/stopped(中止)
  finish_position INTEGER,      -- 着順(全馬)。取消・除外はNULL
  time_text TEXT,                -- タイム 例:"1:25.0"(生テキストのまま)
  margin TEXT,                   -- 着差 例:"クビ" "１ 1/4" "大差"(表記ゆれが大きいためTEXT)
  corner_positions TEXT,         -- 個別コーナー通過順位(生テキストのまま)
  final_furlong_time REAL,       -- 推定上り 例:37.2
  body_weight INTEGER,           -- 馬体重
  body_weight_change TEXT,       -- 増減 例:"+2" "-2" "初出走" "計不"(数値以外もあるためTEXT)
  win_popularity INTEGER,        -- 単勝人気
  rating REAL,                   -- レーティング(Rt。2026-12-12。JRA公式PC版の結果の一部のレースに載る。@STEP: race_results_rating)
  win_odds REAL,                 -- 確定単勝オッズ(2026-12-07。netkeiba の結果の取り込みから。JRA公式の結果ページには無い。@STEP: race_results_win_odds)
  incident_note TEXT,            -- 競走中の出来事(該当時に自動転記)。管理者が編集可
  horse_key TEXT,                -- horseAliasKeyOf(horse_name)。予想画面の過去成績検索用の突き合わせキー(docs/design/horse-aliases.md)
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(race_id, horse_number)
);

-- idx_race_results_race_id は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
-- idx_race_results_horse_name は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
CREATE INDEX IF NOT EXISTS idx_race_results_horse_key ON race_results(horse_key);
-- 1着の行だけの部分インデックス(2026-12-19。@STEP: race_results_winner_index)。勝ちタイムのキャッシュ(_lib/race-time-cache.js)を
-- 全件で作り直すときに全着順(約26万行)を全部読まず、1着の行(約2万行)だけを読む。12/17 は全件の作り直しが8回で約206万行だった
CREATE INDEX IF NOT EXISTS idx_race_results_winner ON race_results(race_id, time_text) WHERE finish_position = 1 AND status = 'finished';

-- ============================================================
-- 3. 通常購入
-- ============================================================

-- 購入履歴: ボックス/流し/フォーメーションで生成された組み合わせ1点ごとに1行。
-- user_id: 購入したユーザー。複数ユーザー対応より前のデータはNULL(管理者アカウント
-- 作成後、archive/migrations/assign_existing_data_to_admin.sql で一括割り当てする)。
-- ロック仕様(着順・払戻確定後の編集・削除禁止)は撤廃済み。確定後も自由に編集・削除できる
-- (docs/DESIGN.md「ロック仕様」参照)。
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  group_id TEXT NOT NULL,         -- 同じ購入操作で生成された組み合わせをまとめるID
  race_id INTEGER NOT NULL,       -- races.id への参照
  race_date TEXT NOT NULL,        -- 表示用に非正規化
  track TEXT NOT NULL,
  race_number INTEGER NOT NULL,
  race_name TEXT,
  bet_type TEXT NOT NULL,         -- tan/fuku/wakuren/umaren/wide/umatan/sanrenpuku/sanrentan
  method TEXT NOT NULL DEFAULT 'normal', -- normal/box/nagashi/axis1/axis2/multi/axis2_multi/formation (表示用)
  selections TEXT NOT NULL,       -- JSON配列 [{horse_number, waku_number, horse_name, jockey}] (購入時点のスナップショット)
  amount INTEGER NOT NULL,        -- この1点の購入金額(円)
  payout INTEGER,                 -- この1点の払戻金額(円)。未確定はNULL。返還時は購入金額(amount)と同額
  refunded INTEGER NOT NULL DEFAULT 0, -- 返還(取消・除外馬が絡む買い目)によりpayoutが確定した場合は1。
                                        -- 的中による払戻(refunded=0)と区別するためのフラグ。
                                        -- docs/DESIGN.md「返還(refund)処理」参照
  structure TEXT,                 -- 購入方式(method)の入力構造をJSONで保存(box:{numbers}/nagashi:{axis,partners,multi}/formation:{slots})。
                                   -- 2026-09-17追加。馬券帳の購入画面から新規購入したグループのみ入る(NULL許容)。
                                   -- 表示側(app.js)はこれがあれば最優先で使い、無ければ従来の推測ロジックにフォールバックする。
                                   -- 詳細はdocs/design/screens.md「購入方式グループのダイアログ」参照
  memo TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- idx_tickets_group は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
-- idx_tickets_race_date は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
CREATE INDEX IF NOT EXISTS idx_tickets_race_id ON tickets(race_id);
-- idx_tickets_track は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
-- idx_tickets_user_id は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
-- 2026-10-07追加(@STEP: perf_indexes_ticket_views): 予想登録画面(1レース分)・馬券購入画面(直近分)の絞り込み用。
-- user_id だけのインデックスでは、そのユーザーの全購入を読んでから絞っていた。
CREATE INDEX IF NOT EXISTS idx_tickets_user_race ON tickets(user_id, race_id);
CREATE INDEX IF NOT EXISTS idx_tickets_user_date ON tickets(user_id, race_date);

-- ============================================================
-- 4. 予想(予想印・予想メモ)
-- ============================================================

-- 予想メモ: レース単位の自由記述メモ。ユーザーごとに複数持てる(1レース1ユーザーにつき1件)。
-- is_key_race: 「勝負レース」フラグ(2026-09-12追加)。2026-12-05〜 種類: 0 なし・1 ★・2 堅・3 荒・4 見(_lib/key-race.js)。ユーザーごとの個人設定で、
-- 他ユーザーには見えない。ONのレースは馬券購入画面のレース一覧でレース名の後ろに
-- 「★」が表示される。詳細は docs/design/screens.md「予想登録画面」参照。
CREATE TABLE IF NOT EXISTS prediction_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  race_id INTEGER NOT NULL,
  user_id INTEGER,
  memo TEXT,
  is_key_race INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(race_id, user_id),
  FOREIGN KEY (race_id) REFERENCES races(id) ON DELETE CASCADE
);

-- 勝負レースの一覧(馬券購入画面を開くたび。WHERE user_id = ? AND is_key_race > 0)用。2026-10-16 に is_key_race = 1 の部分インデックス
-- (@STEP: prediction_notes_key_index)を作り、2026-12-05 に種類(★・堅・荒・見)を数値で持つようにしたので > 0 に作り直した(@STEP: key_race_types)
CREATE INDEX IF NOT EXISTS idx_prediction_notes_user_key_any ON prediction_notes(user_id) WHERE is_key_race > 0;
-- idx_prediction_notes_race_id は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)

-- 予想印: 1頭につき1つまで(◎○▲△☆消)。ユーザーごとに独立して持てる。
CREATE TABLE IF NOT EXISTS prediction_marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  race_id INTEGER NOT NULL,
  user_id INTEGER,
  horse_number INTEGER NOT NULL,
  mark TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(race_id, horse_number, user_id),
  FOREIGN KEY (race_id) REFERENCES races(id) ON DELETE CASCADE
);

-- idx_prediction_marks_race_id は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)

-- ============================================================
-- 5. 馬メモ
-- ============================================================

-- 馬単位の継続メモ。馬名をキーに管理する(馬名はtrim/空白正規化して保存)。
-- ユーザーごとに独立して持てる(horse_name, user_idの組み合わせで一意)。
CREATE TABLE IF NOT EXISTS horse_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  horse_name TEXT NOT NULL,
  user_id INTEGER,
  memo TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(horse_name, user_id)
);

-- idx_horse_notes_horse_name は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
-- 2026-10-07追加(@STEP: perf_indexes_ticket_views): 自分の馬メモ一覧用(UNIQUE(horse_name, user_id) は user_id だけでは使えない)。
CREATE INDEX IF NOT EXISTS idx_horse_notes_user ON horse_notes(user_id);

-- ============================================================
-- 6. CSV取込 原本
-- ============================================================

-- Club JRA-Net等の外部購入履歴CSVを保持するテーブル(原本保持用)。
-- user_id: 取り込んだユーザー。重複判定(uq_imported_tickets_club_jra)もユーザー単位で行う。
CREATE TABLE IF NOT EXISTS imported_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source TEXT NOT NULL DEFAULT 'club_jra_net',
  race_date TEXT,
  receipt_number TEXT,
  sequence_number TEXT,
  venue TEXT,
  race_number TEXT,
  bet_type TEXT,
  combination TEXT,
  purchase_amount INTEGER DEFAULT 0,
  hit_refund TEXT,
  refund_unit INTEGER DEFAULT 0,
  refund_amount INTEGER DEFAULT 0,
  return_amount INTEGER DEFAULT 0,
  raw_csv TEXT
);

CREATE INDEX IF NOT EXISTS idx_imported_tickets_race_date ON imported_tickets(race_date);
CREATE INDEX IF NOT EXISTS idx_imported_tickets_receipt_number ON imported_tickets(receipt_number);
-- idx_imported_tickets_user_id(user_id だけ)は 2026-12-29 に (user_id, race_date) へ置き換え(@STEP: user_month_versions。購入履歴の月ごとの取得でその月の行だけ読む)
CREATE INDEX IF NOT EXISTS idx_imported_tickets_user_date ON imported_tickets(user_id, race_date);

-- 受付番号は開催日ごとに採番がリセットされることがあるため、日付を含めずに
-- 受付番号+通番だけで一意性を判定すると、別日の正当なデータが重複扱いされてしまう。
-- そのため race_date も含めて一意性を判定する。ユーザーが異なれば別々のCSV(別々の
-- JRA会員)である可能性が高いため、user_id も一意性の判定に含める。
CREATE UNIQUE INDEX IF NOT EXISTS uq_imported_tickets_club_jra
  ON imported_tickets(source, user_id, race_date, receipt_number, sequence_number)
  WHERE receipt_number IS NOT NULL AND receipt_number <> ''
    AND sequence_number IS NOT NULL AND sequence_number <> '';

-- ============================================================
-- 7. CSV取込 正規化データ
-- ============================================================

-- CSV購入グループ: CSVの1行=1購入グループ。組み合わせを個別買い目(imported_ticket_items)へ
-- 分解する前の、購入操作単位のまとまり。
-- user_id: 取り込んだユーザー(imported_ticket_itemsは持たず、group_id経由で辿る)。
CREATE TABLE IF NOT EXISTS imported_ticket_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  source TEXT NOT NULL DEFAULT 'club_jra_net',
  source_row_id INTEGER,
  race_id INTEGER,
  group_key TEXT NOT NULL,
  race_date TEXT,
  track TEXT,
  race_number INTEGER,
  race_name TEXT,
  bet_type TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'import',
  total_amount INTEGER NOT NULL DEFAULT 0,
  total_payout INTEGER,
  status TEXT NOT NULL DEFAULT 'unsettled',
  raw_json TEXT,
  imported_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (race_id) REFERENCES races(id)
);

-- (source, group_key)の一意制約にはuser_idを含めない。本アプリは同じJRA-Netアカウントを
-- 複数のアプリユーザーが共有する想定をしていないため(docs/DESIGN.md「CSV取込の仕様」参照)。
CREATE UNIQUE INDEX IF NOT EXISTS uq_imported_group_source_key ON imported_ticket_groups(source, group_key);
-- idx_imported_groups_user_id は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
-- 2026-10-07追加(@STEP: perf_indexes_ticket_views): 1レース分・直近分の絞り込みと、未登録レースへの紐付け
-- (linkUnregisteredImportsToRace・未登録レース一覧。race_id IS NULL の行だけを持つ部分インデックス)用。
CREATE INDEX IF NOT EXISTS idx_imported_groups_user_race ON imported_ticket_groups(user_id, race_id);
CREATE INDEX IF NOT EXISTS idx_imported_groups_user_date ON imported_ticket_groups(user_id, race_date);
CREATE INDEX IF NOT EXISTS idx_imported_groups_unlinked ON imported_ticket_groups(race_date, track, race_number) WHERE race_id IS NULL;

-- CSV個別買い目: imported_ticket_groups の組み合わせを個別買い目へ分解したもの。
CREATE TABLE IF NOT EXISTS imported_ticket_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL,
  race_id INTEGER,
  bet_type TEXT NOT NULL,
  selections TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  payout INTEGER,
  is_hit INTEGER NOT NULL DEFAULT 0,
  result_inferred INTEGER NOT NULL DEFAULT 0,
  source_key TEXT,
  FOREIGN KEY (group_id) REFERENCES imported_ticket_groups(id) ON DELETE CASCADE,
  FOREIGN KEY (race_id) REFERENCES races(id)
);

CREATE INDEX IF NOT EXISTS idx_imported_items_group ON imported_ticket_items(group_id);
CREATE INDEX IF NOT EXISTS idx_imported_items_race ON imported_ticket_items(race_id);

-- ============================================================
-- 8. 騎手名エイリアス
-- ============================================================

-- 同一騎手がPDFインポート・手動入力・netkeibaテキスト貼り付け等の経路によって
-- 異なる表記(異体字・空白有無・文字欠落等)で登録されてしまい、集計画面の
-- 騎手別収支が同一人物なのに複数行へ分裂してしまう問題への対応。
-- 管理画面(admin.html)から編集する。詳細はdocs/DESIGN.md「騎手名エイリアス管理」参照。
CREATE TABLE IF NOT EXISTS jockey_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alias_key TEXT NOT NULL UNIQUE,   -- 表記ゆれ側の突き合わせキー。見習い減量記号(☆▲△★◇)と
                                     -- 空白(全角/半角)を除去した文字列。空白有無だけの違いは
                                     -- 同一人物として扱うため、キー生成時に空白を除去している
  alias_display TEXT NOT NULL,      -- 表記ゆれ側の元の見た目(管理画面での参考表示用)
  canonical_name TEXT NOT NULL,     -- 正しい表記(見習い記号は含めない。適用時に元の記号を復元する)
  created_at TEXT DEFAULT (datetime('now'))
);

-- ============================================================
-- 9. 馬名エイリアス
-- ============================================================

-- 同一馬がJRAレース結果PDF(race_results)と出走馬一覧PDF/手動入力(races.entries)で
-- 異なる表記(半角/全角カナ・互換文字・空白有無・異体字等)で保存され、予想登録画面の
-- 「過去成績(出走履歴)」で馬名の突き合わせが成立しない問題への対応。jockey_aliases と
-- 同じ構図。管理画面(admin.html)から編集する。詳細はdocs/design/horse-aliases.md参照。
CREATE TABLE IF NOT EXISTS horse_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alias_key TEXT NOT NULL UNIQUE,   -- 突き合わせキー: NFKC正規化 + 全空白除去
  alias_display TEXT NOT NULL,      -- 表記ゆれ側の元の見た目(管理画面での参考表示用)
  canonical_name TEXT NOT NULL,     -- 正しい馬名
  created_at TEXT DEFAULT (datetime('now'))
);

-- ============================================================
-- 10. (廃止)データ検索画面「レース成績」タブ用キャッシュ(race_stats_cache)
-- ============================================================

-- race_stats_cache〈レース成績タブ用キャッシュ〉は、2026-10-07 に race_lineup_cache
--  〈下の「集計用の小さいキャッシュ」〉へ置き換えて使われなくなったため、@STEP: perf_indexes_ticket_views でトリガーごと削除した。
--  経緯は docs/design/data-search.md 参照

-- ============================================================
-- 11. (廃止)races 全件取得用キャッシュ(races_cache)
-- ============================================================

-- races 全カラムの事前計算キャッシュ(2026-09-12〜)。全件取得の GET /api/races が廃止されどこからも使われなくなったため、
-- 2026-10-08(@STEP: cleanup_unused_tables)にテーブル・トリガーごと削除した。経緯は docs/design/data-model.md 参照。

-- 2026-10-08(@STEP: range_chunk_caches): 下の2つのキャッシュは races.id の範囲(200件)ごとの行で持ち、トリガーは
-- 変わったレースの範囲の行だけ消す(chunk_index = races.id / 200。_lib/range-chunk-cache.js)。以前は表を丸ごと消していた。
-- 集計用の小さいキャッシュ(2026-10-07追加。@STEP: race_lineup_cache)。データ検索のレース成績タブ・騎手検索タブ用に、
-- 各レースの日付・競馬場・コース・距離・単勝/馬連の値・出走馬[馬番,騎手,着順]だけを詰めて持つ(_lib/race-lineup-cache.js)。
-- races / race_results の更新でトリガーが全行削除し、次の読み取りで作り直す(docs/design/data-search.md「集計用の小さいキャッシュ」)。
CREATE TABLE IF NOT EXISTS race_lineup_cache (
  chunk_index INTEGER PRIMARY KEY,
  payload TEXT,
  updated_at TEXT
);

-- レース一覧用の軽いキャッシュ(2026-10-07追加。@STEP: races_index_cache)。races の一覧に要る列と印だけを持つ
-- (_lib/races-index-cache.js)。races の更新でトリガーがそのレースの範囲の行を消し、次の読み取りでその範囲だけ作り直す
-- (docs/design/data-model.md「レース一覧用の軽いキャッシュ」)。
CREATE TABLE IF NOT EXISTS races_index_cache (
  chunk_index INTEGER PRIMARY KEY,
  payload TEXT,
  updated_at TEXT
);

-- ============================================================
-- 12. 重賞マスタ(graded_races)
-- ============================================================

-- 集計画面(stats.html)の「総合成績」「レース別」タブで「重賞のみ／条件戦のみ」に
-- 絞り込むための、重賞(G1/G2/G3)レース名のマスタ。管理画面から手入力、または
-- JRA公式サイト「N年 重賞レース一覧」ページ(PDF)のインポートで登録する
-- (`functions/api/admin/graded-races/`)。判定ロジックの詳細は
-- `functions/api/_lib/race-classification.js` / docs/design/graded-races.md 参照。
--
-- name_key: races.race_name との突き合わせキー。重賞一覧ページのレース名は
-- 「第N回」等の回次表記を含まず、「ステークス/カップ/トロフィー」を「S/C/T」に
-- 略記する(例:「紫苑S」)。一方、結果・出走馬PDFのrace_nameは「第11回紫苑ステークス」
-- のように回次表記込み・略記なしで入る。突き合わせ側(races.race_name)を
-- 正規化(「第N回」除去+NFKC+空白除去+ステークス→S/カップ→C/トロフィー→T)して
-- name_keyと比較する(`gradedRaceNameKey()`を両方に適用)。自動突き合わせに失敗する
-- 表記ゆれは、このテーブルへ実際のrace_name表記のまま追加登録すれば個別に対応できる
-- (horse_aliases等と同じ「自動一致を基本にしつつ、外れたものは手動登録で拾う」方針)。
CREATE TABLE IF NOT EXISTS graded_races (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,              -- 表示用のレース名(重賞一覧ページの表記。例: "紫苑S")
  name_key TEXT NOT NULL UNIQUE,   -- 突き合わせキー(gradedRaceNameKey()で計算)
  grade TEXT NOT NULL,             -- "G1" / "G2" / "G3"
  is_jump INTEGER NOT NULL DEFAULT 0, -- 障害重賞(「J・G」表記)かどうか
  track TEXT,                      -- 参考情報(競馬場。任意)
  course_type TEXT,                -- 参考情報(芝/ダート/障。任意)
  distance INTEGER,                -- 参考情報(任意)
  age_condition TEXT,              -- 参考情報(例: "3歳牝"。任意)
  schedule_md TEXT,                -- 開催月日 "MM-DD"(年は持たない。2026-10-02追加。
                                   -- データ検索「重賞検索」タブの候補を開催順に並べる用途。
                                   -- docs/design/graded-race-search.md 参照)
  source TEXT NOT NULL DEFAULT 'manual', -- 'manual' | 'jra_import'
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_graded_races_name_key ON graded_races(name_key);

-- 勝ちタイムの小さいキャッシュ(2026-10-13追加。@STEP: race_time_cache)。データ検索「競馬場傾向」タブ・予想登録画面の補正タイム用に、
-- 各レースの競馬場・芝ダ障・距離・馬場・クラス・勝ちタイムだけを races.id の範囲(200件)ごとに持つ(_lib/race-time-cache.js)。
-- トリガーは変わったレース・結果のレースの範囲の行だけ消す(race_lineup_cache と同じ。結果は time_text の更新でも消す)。
CREATE TABLE IF NOT EXISTS race_time_cache (
  chunk_index INTEGER PRIMARY KEY,
  payload TEXT,
  updated_at TEXT
);

-- 総合推奨馬の重視度の比率(2026-10-13追加。@STEP: pace_weights)。予想登録画面「展開・時計」タブの総合推奨馬で、
-- 展開・馬番・騎手・補正タイム(2026-10-13追加)の点数に掛ける比率(%。合計100)。全ユーザー共通で、変えられるのは管理者だけ。
-- graded_race_id = 0 は「標準の比率」(重賞以外のレースと、比率を決めていない重賞で使う)。
-- source: 'manual'(管理者が入力)/ 'auto'(その重賞の過去の結果から自動算出)。detail: 自動算出の根拠(JSON)。
-- graded_races 行を削除しても消さない(外部キーなし)。docs/design/screens.md「総合推奨馬」参照。
CREATE TABLE IF NOT EXISTS pace_weights (
  graded_race_id INTEGER PRIMARY KEY,
  w_pace INTEGER NOT NULL,
  w_number INTEGER NOT NULL,
  w_jockey INTEGER NOT NULL,
  w_time INTEGER NOT NULL DEFAULT 0, -- 補正タイム(2026-10-13追加。@STEP: pace_weights_time)
  w_sexage INTEGER NOT NULL DEFAULT 0, -- 性齢(2026-10-14追加。@STEP: pace_weights_more_factors)
  w_weight INTEGER NOT NULL DEFAULT 0, -- 馬体重(同上)
  w_course INTEGER NOT NULL DEFAULT 0, -- 同コース(同上)
  w_week INTEGER NOT NULL DEFAULT 0, -- 週目(2026-10-15追加。@STEP: pace_weights_week)
  source TEXT NOT NULL DEFAULT 'manual', -- 'none' = 全ペース共通の比率は未設定(by_pace だけ。2026-10-14)
  -- ペース予想ごとの比率(2026-10-14追加。@STEP: pace_weights_by_pace)。JSON { high|middle|slow: { w_*, source: 'manual'|'auto' } }
  by_pace TEXT,
  -- 相手指数の比率(2026-10-14追加。@STEP: pace_weights_partner)。JSON { common: { w_*, source }|null, by_pace: { high|middle|slow: { w_*, source } } }。
  -- 行の w_* と by_pace は軸指数の比率。相手指数がどこにも無ければ軸指数の比率を使う(_lib/pace-score.js)
  partner TEXT,
  -- 評価点(2026-10-14追加。@STEP: pace_weights_adjust)。JSON { first_distance, first_track, same_jockey, source: 'manual'|'auto' }。
  -- 初距離・初競馬場はタイムの点から引き、継続騎乗は騎手の点に足す(偏差値の点)。NULL なら設定の既定値(_lib/pace-settings.js)
  adjust TEXT,
  detail TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

-- コースごとの総合推奨馬の比率(2026-10-14追加。@STEP: course_pace_weights)。列の意味は pace_weights と同じ。
-- 重賞の比率が無いときに使う(選ぶ順: 重賞 → コース → 標準 → 既定値。_lib/pace-score.js の getPaceWeights)。
-- 自動の比率は同コースの直近1年のレースから、夜間の定時実行・管理者の「今すぐ計算」で選ぶ(docs/design/screens.md「比率の計算」)。
CREATE TABLE IF NOT EXISTS course_pace_weights (
  track TEXT NOT NULL,
  course_type TEXT NOT NULL,
  distance INTEGER NOT NULL,
  w_pace INTEGER NOT NULL DEFAULT 0,
  w_number INTEGER NOT NULL DEFAULT 0,
  w_jockey INTEGER NOT NULL DEFAULT 0,
  w_time INTEGER NOT NULL DEFAULT 0,
  w_sexage INTEGER NOT NULL DEFAULT 0,
  w_weight INTEGER NOT NULL DEFAULT 0,
  w_course INTEGER NOT NULL DEFAULT 0,
  w_week INTEGER NOT NULL DEFAULT 0, -- 週目(2026-10-15追加。@STEP: pace_weights_week)
  by_pace TEXT,
  partner TEXT,
  -- 評価点(2026-10-14追加。@STEP: pace_weights_adjust)。JSON { first_distance, first_track, same_jockey, source: 'manual'|'auto' }。
  -- 初距離・初競馬場はタイムの点から引き、継続騎乗は騎手の点に足す(偏差値の点)。NULL なら設定の既定値(_lib/pace-settings.js)
  adjust TEXT,
  source TEXT NOT NULL DEFAULT 'auto',
  detail TEXT,
  updated_at TEXT,
  PRIMARY KEY (track, course_type, distance)
);

-- 総合推奨馬の比率の計算待ち(2026-10-14追加。@STEP: course_pace_weights)。馬番が確定した出馬表を取り込んだレースの
-- コース(kind='course'、key='競馬場|芝ダ障|距離')と重賞(kind='graded'、key=graded_races.id)。毎晩3時の定時実行が計算して取り除く。
CREATE TABLE IF NOT EXISTS pace_recompute_queue (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  race_id INTEGER,
  created_at TEXT,
  PRIMARY KEY (kind, key)
);

-- 比率の計算の作業(2026-10-14追加。@STEP: pace_jobs)。定時起動(workers/pace-cron → /api/cron/pace-step)が1歩ずつ進める途中の状態。
-- phase: 'score'(採点中。races に採点したレースを足していく)/ 'search'(比率選び中。state に段の結果)。終わったら消す。_lib/pace-job.js
CREATE TABLE IF NOT EXISTS pace_jobs (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  phase TEXT NOT NULL,
  offset INTEGER NOT NULL DEFAULT 0,
  total INTEGER,
  races TEXT,
  state TEXT,
  missing_score REAL,
  updated_at TEXT,
  PRIMARY KEY (kind, key)
);

-- 馬券購入画面のレース一覧の目印「複」「ワ」(2026-11-01追加。@STEP: race_signals)。_lib/race-signals.js。
-- signals: '' | '高' | '低'(2026-12-01〜 自信度。以前は '' | '複' | 'ワ' | '複ワ')。fp: 計算したときの出走馬表・コース等の指紋。computed_on: 計算した日(日本時間)。
-- 画面で日付を選んだときに、まだ無い・古いレースだけ計算して保存する(1行1レース)。
CREATE TABLE IF NOT EXISTS race_signals (
  race_id INTEGER PRIMARY KEY,
  race_date TEXT NOT NULL,
  fp TEXT NOT NULL,
  signals TEXT NOT NULL,
  computed_on TEXT NOT NULL,
  marks TEXT,                     -- 推奨馬の印 JSON [[印, 馬番|null, 馬名], ...](2026-11-10追加。@STEP: race_pick_records)
  conf TEXT                       -- 自信度 "高"|"中"|"低"(出せなければ "")。馬券購入画面の「推」の組を決める(2026-12-25追加。@STEP: race_signals_conf。それより前の行は NULL)
  ,push_p REAL                    -- 中央の「推」の見込み 0〜1(地方・障害・式が無いときは NULL。2027-01-01追加。@STEP: race_signals_push。_lib/push-pick.js)
);
CREATE INDEX IF NOT EXISTS idx_race_signals_date ON race_signals(race_date);

-- 結果を登録する直前の推奨馬の印(2026-11-10追加。@STEP: race_pick_records)。データ検索「推奨馬比較」タブの的中率・回収率の対象。
-- races.finish_order が空 → 値ありになったとき(結果の取り込み・手での入力・CSV の的中の反映のどれでも)、トリガーが race_signals の
-- そのときの印(最後に画面〈馬券購入画面の一覧・予想登録画面の展開・時計タブ〉で計算した印)を写す。1レース1回だけ(後で着順を直しても写し直さない)。
-- race_signals に印が無いレース(誰も開かなかった)は記録しない(推奨馬比較は今の印で採点し直した値を使う)。docs/design/data-search.md「推奨馬比較タブ」
CREATE TABLE IF NOT EXISTS race_pick_records (
  race_id INTEGER PRIMARY KEY,
  race_date TEXT NOT NULL,
  marks TEXT NOT NULL,
  computed_on TEXT NOT NULL,      -- 写した印を計算した日(race_signals.computed_on。比率の変更で '' のことがある)
  recorded_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS trg_race_pick_records AFTER UPDATE OF finish_order ON races
WHEN (OLD.finish_order IS NULL OR OLD.finish_order IN ('', '[]', 'null'))
 AND NEW.finish_order IS NOT NULL AND NEW.finish_order NOT IN ('', '[]', 'null')
BEGIN
  INSERT OR IGNORE INTO race_pick_records (race_id, race_date, marks, computed_on, recorded_at)
  SELECT race_id, race_date, marks, computed_on, datetime('now') FROM race_signals
   WHERE race_id = NEW.id AND marks IS NOT NULL AND marks <> '';
END;

-- 重賞メモ(2026-10-12追加。@STEP: graded_race_notes)。重賞1つ×年ごとに1件、ユーザーごとに持つ
-- (他ユーザーには見えない)。今年の予想根拠・結果の振り返りを来年以降の予想で読み返す用途。
-- races.id ではなく重賞マスタの id と年で持つので、レースを登録する前・取り込んでいない年にも書ける。
-- graded_races 行を削除してもメモは消さない(FOREIGN KEY を付けない。消えたメモは画面に出なくなるだけ)。
-- docs/design/graded-race-search.md「重賞メモ」参照。
CREATE TABLE IF NOT EXISTS graded_race_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  graded_race_id INTEGER NOT NULL,
  year INTEGER NOT NULL,
  memo TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(user_id, graded_race_id, year)
);

-- コースメモ(2026-12-04追加。@STEP: course_notes)。競馬場×芝ダ障×距離ごとに1件。管理者だけが書き、全ユーザー・ゲストが読む。
-- 予想登録画面・データ検索「競馬場傾向」タブ。_lib/course-notes.js。docs/design/data-search.md「コースメモ」
CREATE TABLE IF NOT EXISTS course_notes (
  track TEXT NOT NULL,
  course_type TEXT NOT NULL,      -- '芝' | 'ダート' | '障害'
  distance INTEGER NOT NULL,
  memo TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER,             -- 書いた管理者の users.id
  PRIMARY KEY (track, course_type, distance)
);
-- (直前にあった、対応するBEGINの無い孤立した"END;"はここで除去した。おそらく
-- コピー&ペーストの取り違えによる混入。トリガーは全て自分のBEGIN...ENDブロック内で
-- 閉じており、この行は不要かつ「wrangler d1 execute --file=schema.sql」実行時に
-- 後続の文が実行されない原因になり得たため、13.節追加にあわせて削除した)

-- ============================================================
-- 13. 馬情報マスタ(horses) — データ検索画面「馬情報検索」タブ
-- ============================================================

-- 血統(父/母/母父)・馬主・生産牧場は、出走馬一覧PDF/結果PDF/結果HTMLいずれの
-- 一括取込からも取得できないため、netkeiba(db.netkeiba.com)の馬個別ページ・
-- 検索結果一覧ページから取得してキャッシュする(_lib/netkeiba.js)。調教師は同じく
-- netkeiba経由に加え、2026-09-28以降に取り込む出走馬一覧PDF/結果PDF/結果HTMLの
-- 副産物としても取得できる(_lib/horse-master.js の applyImportedTrainerNames)。
-- 馬の同一性は horse_aliases と同じ horseAliasKeyOf(NFKC正規化+全空白除去)を
-- キーにする。詳細はdocs/design/data-search.md「馬情報検索タブ」参照。
--
-- 「検索されて初めて取得するオンデマンドキャッシュ」の設計のため、races/race_results
-- 全体の行数と違い際限なく育まない(検索されたことがある馬の分だけ行ができる)。
CREATE TABLE IF NOT EXISTS horses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  horse_key TEXT NOT NULL UNIQUE,   -- horseAliasKeyOf(horse_name)
  horse_name TEXT NOT NULL,          -- 表示名(検索時点でのraces.entries/race_results側の表記)
  sire TEXT,                         -- 父
  dam TEXT,                          -- 母
  dam_sire TEXT,                     -- 母父
  trainer TEXT,                      -- 調教師(最新)
  owner TEXT,                        -- 馬主
  breeder TEXT,                      -- 生産牧場
  coat_color TEXT,                   -- 毛色(netkeiba馬柱の貼り付けから。2026-10-06追加)
  affiliation TEXT,                  -- 所属(美浦/栗東 等。netkeiba馬柱の貼り付けから。2026-10-06追加)
  netkeiba_horse_id TEXT,            -- netkeibaの馬ID(db.netkeiba.com/horse/<id>/)
  data_source TEXT NOT NULL DEFAULT 'netkeiba', -- 'netkeiba' | 'import' | 'manual' | 'paste'(馬柱テキストの貼り付け)
                                      -- 'manual'の行は、管理者の明示的な「netkeibaから再取得」
                                      -- 操作以外では自動上書きしない(取込側のtrainer反映も対象外)。
  fetch_error TEXT,                  -- 直近のnetkeiba取得が失敗/未ヒットだった理由。成功時はNULL
                                      -- (例: "not_found" "encoding_unsupported" "network_error")
  fetched_at TEXT,                   -- netkeibaへの取得を試行した日時(成功/失敗問わず)
  updated_at TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now'))
);
-- idx_horses_horse_name は 2026-10-16 に削除(@STEP: drop_redundant_indexes。一意制約・他のインデックスと重複、または使う問い合わせが無い。D1 はインデックス1つにつき書き込みが1行増える)
-- (外部サイトへの取得の一時停止期限 external_fetch_pause〈2026-10-04〜〉は、netkeiba への自動取得の廃止に伴い
--  2026-10-08〈@STEP: cleanup_unused_tables〉に削除した)

-- 調教師名エイリアス(2026-10-06追加。@STEP: umabashira_paste)。netkeiba馬柱テキストの貼り付けで
-- 「橋口」「手塚久」等の略称を正しい調教師名に変換する(docs/design/umabashira-paste.md)。
CREATE TABLE IF NOT EXISTS trainer_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alias_key TEXT NOT NULL UNIQUE,   -- 突き合わせキー: NFKC正規化 + 全空白除去
  alias_display TEXT NOT NULL,      -- 表記ゆれ側(略称)の元の見た目
  canonical_name TEXT NOT NULL,     -- 正しい調教師名
  created_at TEXT DEFAULT (datetime('now'))
);

-- ============================================================
-- 14. 購入履歴の版数(data_versions)
-- ============================================================

-- 2026-10-07追加(@STEP: perf_indexes_ticket_views)。購入履歴の読み取りAPI(GET /api/tickets・
-- GET /api/ticket-imports)が、前回から何も変わっていなければ重い問い合わせをせずに「変更なし(304)」を
-- 返すための版数(_lib/ticket-view-version.js)。購入履歴の表示に関わる表のどれかが変わるたびに、
-- 下のトリガーで ticket_views 行の version を +1 する(全ユーザー共通の1行。誰かの変更で全員の
-- 保存分が無効になるが、利用者が少ないため単純さを優先)。
-- トリガーは1行の変更ごとに1行の書き込みを足す(一括補正などで多くの行を書き換えると、その行数分増える)。
-- races は購入履歴の表示に使う列の UPDATE だけで数える(出走馬だけの更新では数えない)。
CREATE TABLE IF NOT EXISTS data_versions (
  name TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO data_versions (name, version) VALUES ('ticket_views', 1);
CREATE TRIGGER IF NOT EXISTS trg_ticket_views_graded_ins AFTER INSERT ON graded_races BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'ticket_views'; END;
CREATE TRIGGER IF NOT EXISTS trg_ticket_views_graded_upd AFTER UPDATE ON graded_races BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'ticket_views'; END;
CREATE TRIGGER IF NOT EXISTS trg_ticket_views_graded_del AFTER DELETE ON graded_races BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'ticket_views'; END;

-- 利用者ごとの購入履歴の版数(2026-10-16。@STEP: user_data_versions)。以前は上の data_versions の1行を全員で共有しており、
-- レースを1件登録・更新しただけで全員の保存分が無効になり、次に開いたときに購入履歴を全件(1人約2,900件)読み直していた。
-- 今は購入・CSV取込の変更はその利用者の版数だけ、レースの着順・払戻・コース等の変更はそのレースを買った利用者の版数だけ上げる。
-- 重賞一覧の変更(全員の重賞判定が変わる)だけは data_versions の ticket_views を上げる(_lib/ticket-view-version.js は両方を ETag に入れる)。
-- レースの追加では上げない(まだ誰も買っていない。CSV取込の紐付けは imported_ticket_groups の更新で上がる)。
-- レースのトリガーが引く imported_ticket_groups(race_id) のインデックスもここで作る。
CREATE TABLE IF NOT EXISTS user_data_versions (
  user_id INTEGER PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_imported_groups_race ON imported_ticket_groups(race_id);
-- 2026-12-29〜(@STEP: user_month_versions): 上の利用者ごとの版数のトリガー(trg_uv_*)をやめ、「利用者×月」の版数(user_month_versions)を上げる。
-- 購入履歴画面・集計画面は月ごとに取り、版数の変わった月だけ読み直す(functions/api/_lib/ticket-view-version.js「月ごとの取得」。
-- docs/design/data-model.md「購入履歴の月ごとの取得」)。以前は1レースの結果が入るたびにその利用者の全購入を読み直していた。
-- 月は購入・取込のレースの日付(race_date)の頭7文字。日付が無い・1900より前(空など)は 'none'。上げる場面・書き込みの行数は以前の trg_uv_* と同じ。
-- user_data_versions の表は残す(もう上がらない。古い版の ETag は月の版数の合計に変わる)
CREATE TABLE IF NOT EXISTS user_month_versions (
  user_id INTEGER NOT NULL,
  ym TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, ym)
);
CREATE TRIGGER IF NOT EXISTS trg_umv_tickets_ins AFTER INSERT ON tickets BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT NEW.user_id, CASE WHEN NEW.race_date >= '1900' THEN substr(NEW.race_date, 1, 7) ELSE 'none' END, 1 WHERE NEW.user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_tickets_upd AFTER UPDATE ON tickets BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT u, m, 1 FROM (SELECT NEW.user_id AS u, CASE WHEN NEW.race_date >= '1900' THEN substr(NEW.race_date, 1, 7) ELSE 'none' END AS m UNION SELECT OLD.user_id, CASE WHEN OLD.race_date >= '1900' THEN substr(OLD.race_date, 1, 7) ELSE 'none' END) WHERE u IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_tickets_del AFTER DELETE ON tickets BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT OLD.user_id, CASE WHEN OLD.race_date >= '1900' THEN substr(OLD.race_date, 1, 7) ELSE 'none' END, 1 WHERE OLD.user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_igroups_ins AFTER INSERT ON imported_ticket_groups BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT NEW.user_id, CASE WHEN NEW.race_date >= '1900' THEN substr(NEW.race_date, 1, 7) ELSE 'none' END, 1 WHERE NEW.user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_igroups_upd AFTER UPDATE ON imported_ticket_groups BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT u, m, 1 FROM (SELECT NEW.user_id AS u, CASE WHEN NEW.race_date >= '1900' THEN substr(NEW.race_date, 1, 7) ELSE 'none' END AS m UNION SELECT OLD.user_id, CASE WHEN OLD.race_date >= '1900' THEN substr(OLD.race_date, 1, 7) ELSE 'none' END) WHERE u IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_igroups_del AFTER DELETE ON imported_ticket_groups BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT OLD.user_id, CASE WHEN OLD.race_date >= '1900' THEN substr(OLD.race_date, 1, 7) ELSE 'none' END, 1 WHERE OLD.user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_iitems_ins AFTER INSERT ON imported_ticket_items BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT DISTINCT user_id, CASE WHEN race_date >= '1900' THEN substr(race_date, 1, 7) ELSE 'none' END, 1 FROM imported_ticket_groups WHERE id = NEW.group_id AND user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_iitems_upd AFTER UPDATE ON imported_ticket_items BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT DISTINCT user_id, CASE WHEN race_date >= '1900' THEN substr(race_date, 1, 7) ELSE 'none' END, 1 FROM imported_ticket_groups WHERE id IN (NEW.group_id, OLD.group_id) AND user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_iitems_del AFTER DELETE ON imported_ticket_items BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT DISTINCT user_id, CASE WHEN race_date >= '1900' THEN substr(race_date, 1, 7) ELSE 'none' END, 1 FROM imported_ticket_groups WHERE id = OLD.group_id AND user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_itickets_ins AFTER INSERT ON imported_tickets BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT NEW.user_id, CASE WHEN NEW.race_date >= '1900' THEN substr(NEW.race_date, 1, 7) ELSE 'none' END, 1 WHERE NEW.user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_itickets_upd AFTER UPDATE ON imported_tickets BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT u, m, 1 FROM (SELECT NEW.user_id AS u, CASE WHEN NEW.race_date >= '1900' THEN substr(NEW.race_date, 1, 7) ELSE 'none' END AS m UNION SELECT OLD.user_id, CASE WHEN OLD.race_date >= '1900' THEN substr(OLD.race_date, 1, 7) ELSE 'none' END) WHERE u IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_itickets_del AFTER DELETE ON imported_tickets BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT OLD.user_id, CASE WHEN OLD.race_date >= '1900' THEN substr(OLD.race_date, 1, 7) ELSE 'none' END, 1 WHERE OLD.user_id IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_races_upd AFTER UPDATE OF finish_order, payouts, course_type, distance, race_name, class_flags, race_base_name ON races
WHEN OLD.finish_order IS NOT NEW.finish_order OR OLD.payouts IS NOT NEW.payouts OR OLD.course_type IS NOT NEW.course_type
  OR OLD.distance IS NOT NEW.distance OR OLD.race_name IS NOT NEW.race_name OR OLD.class_flags IS NOT NEW.class_flags
  OR OLD.race_base_name IS NOT NEW.race_base_name
BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT u, m, 1 FROM (SELECT user_id AS u, CASE WHEN race_date >= '1900' THEN substr(race_date, 1, 7) ELSE 'none' END AS m FROM tickets WHERE race_id = NEW.id UNION SELECT user_id, CASE WHEN race_date >= '1900' THEN substr(race_date, 1, 7) ELSE 'none' END FROM imported_ticket_groups WHERE race_id = NEW.id) WHERE u IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_umv_races_del AFTER DELETE ON races BEGIN
  INSERT INTO user_month_versions (user_id, ym, version)
    SELECT u, m, 1 FROM (SELECT user_id AS u, CASE WHEN race_date >= '1900' THEN substr(race_date, 1, 7) ELSE 'none' END AS m FROM tickets WHERE race_id = OLD.id UNION SELECT user_id, CASE WHEN race_date >= '1900' THEN substr(race_date, 1, 7) ELSE 'none' END FROM imported_ticket_groups WHERE race_id = OLD.id) WHERE u IS NOT NULL
    ON CONFLICT(user_id, ym) DO UPDATE SET version = version + 1;
END;

-- ============================================================
-- 15. 馬名ごとのレース数のキャッシュ(horse_names_cache)
-- ============================================================

-- 2026-10-08追加(@STEP: range_chunk_caches)。データ検索「馬情報検索」の候補・管理画面の登録馬一覧用(_lib/horse-names-cache.js)。
-- races.id の範囲(200件)ごとの行で、表記ごとの「出走表に載ったレース数」「結果に載ったレース数」を持つ。トリガーは変わった範囲の行だけ消す
-- (docs/design/data-model.md「キャッシュを範囲ごとに作り直す」)。
CREATE TABLE IF NOT EXISTS horse_names_cache (
  chunk_index INTEGER PRIMARY KEY,
  payload TEXT,
  updated_at TEXT
);

-- ============================================================
-- 15b. キャッシュの控え(cache_dirty)
-- ============================================================

-- 2026-10-16(@STEP: cache_dirty)。範囲ごとのキャッシュ4つ(races_index_cache・race_lineup_cache・race_time_cache・horse_names_cache)の
-- 「どのレースが変わったか」の控え(_lib/range-chunk-cache.js「変わったレースだけ差し替える」)。以前のトリガーは変わったレースの範囲の行
-- (200レース分)を消して作り直させていた。今は控えるだけで、読むときにそのレースだけ読み直して差し替える。
-- 値が本当に変わったときだけ控える(OLD と NEW を比べる。同じ値の UPDATE では控えない)。すでに控えてあれば書かない
-- (処理中〈claimed=1〉のときだけ印を0に戻す = 処理し終えても消さず、次回もう一度差し替える)。
-- 以前の race_lineup_cache のトリガーは結果のタイム・性齢・馬体重・通過順の変更では消していなかった(集計用の中身に入っているのに)。今は控える。
CREATE TABLE IF NOT EXISTS cache_dirty (
  tbl TEXT NOT NULL,
  race_id INTEGER NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tbl, race_id)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS trg_cache_dirty_races_ins AFTER INSERT ON races
BEGIN
  INSERT INTO cache_dirty (tbl, race_id)
    VALUES ('races_index_cache', NEW.id), ('race_lineup_cache', NEW.id), ('race_time_cache', NEW.id), ('horse_names_cache', NEW.id)
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_cache_dirty_races_del AFTER DELETE ON races
BEGIN
  INSERT INTO cache_dirty (tbl, race_id)
    VALUES ('races_index_cache', OLD.id), ('race_lineup_cache', OLD.id), ('race_time_cache', OLD.id), ('horse_names_cache', OLD.id)
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_cache_dirty_races_upd AFTER UPDATE ON races
BEGIN
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'races_index_cache', NEW.id
     WHERE OLD.race_date IS NOT NEW.race_date OR OLD.track IS NOT NEW.track OR OLD.race_number IS NOT NEW.race_number
        OR OLD.race_name IS NOT NEW.race_name OR OLD.race_base_name IS NOT NEW.race_base_name
        OR OLD.course_type IS NOT NEW.course_type OR OLD.distance IS NOT NEW.distance OR OLD.class_flags IS NOT NEW.class_flags
        OR OLD.weight_type IS NOT NEW.weight_type OR OLD.weather IS NOT NEW.weather OR OLD.track_condition IS NOT NEW.track_condition
        OR OLD.post_time IS NOT NEW.post_time OR OLD.finish_order IS NOT NEW.finish_order OR OLD.payouts IS NOT NEW.payouts
        OR OLD.entries IS NOT NEW.entries
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'race_lineup_cache', NEW.id
     WHERE OLD.race_date IS NOT NEW.race_date OR OLD.track IS NOT NEW.track OR OLD.course_type IS NOT NEW.course_type
        OR OLD.distance IS NOT NEW.distance OR OLD.finish_order IS NOT NEW.finish_order OR OLD.track_condition IS NOT NEW.track_condition
        OR OLD.class_flags IS NOT NEW.class_flags OR OLD.race_name IS NOT NEW.race_name OR OLD.payouts IS NOT NEW.payouts
        OR OLD.entries IS NOT NEW.entries
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'race_time_cache', NEW.id
     WHERE OLD.track IS NOT NEW.track OR OLD.course_type IS NOT NEW.course_type OR OLD.distance IS NOT NEW.distance
        OR OLD.track_condition IS NOT NEW.track_condition OR OLD.class_flags IS NOT NEW.class_flags OR OLD.race_name IS NOT NEW.race_name
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'horse_names_cache', NEW.id WHERE OLD.entries IS NOT NEW.entries
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_cache_dirty_rr_ins AFTER INSERT ON race_results
BEGIN
  INSERT INTO cache_dirty (tbl, race_id)
    VALUES ('race_lineup_cache', NEW.race_id), ('race_time_cache', NEW.race_id), ('horse_names_cache', NEW.race_id)
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_cache_dirty_rr_del AFTER DELETE ON race_results
BEGIN
  INSERT INTO cache_dirty (tbl, race_id)
    VALUES ('race_lineup_cache', OLD.race_id), ('race_time_cache', OLD.race_id), ('horse_names_cache', OLD.race_id)
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_cache_dirty_rr_upd AFTER UPDATE ON race_results
BEGIN
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'race_lineup_cache', r FROM (SELECT NEW.race_id AS r UNION SELECT OLD.race_id)
     WHERE OLD.race_id IS NOT NEW.race_id OR OLD.horse_number IS NOT NEW.horse_number OR OLD.jockey IS NOT NEW.jockey
        OR OLD.status IS NOT NEW.status OR OLD.finish_position IS NOT NEW.finish_position OR OLD.time_text IS NOT NEW.time_text
        OR OLD.sex_age IS NOT NEW.sex_age OR OLD.body_weight IS NOT NEW.body_weight OR OLD.corner_positions IS NOT NEW.corner_positions
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'race_time_cache', r FROM (SELECT NEW.race_id AS r UNION SELECT OLD.race_id)
     WHERE OLD.race_id IS NOT NEW.race_id OR OLD.status IS NOT NEW.status OR OLD.finish_position IS NOT NEW.finish_position
        OR OLD.time_text IS NOT NEW.time_text
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'horse_names_cache', r FROM (SELECT NEW.race_id AS r UNION SELECT OLD.race_id)
     WHERE OLD.race_id IS NOT NEW.race_id OR OLD.horse_name IS NOT NEW.horse_name
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed = 1;
END;
-- 2026-12-21(@STEP: nightly_snapshot_dirty)。夜間の計算の races・race_results の写し(scripts/lib/d1-snapshot.mjs。docs/design/ops.md「夜間の計算の写し」)の
-- 「前回から変わったレース」の控え(tbl='nightly_snapshot')。写しに入れる列が本当に変わったときだけ控える。すでに控えてあれば書かない
-- (書き込みは変わったレース1件につき1行。取り込みの1行ごとには増えない)。claimed は夜間の計算の回の token(0 = まだ写しに入れていない)。
-- 処理中(claimed <> 0)に変わったら 0 に戻し、次の回にもう一度読ませる。印の付け替え・消すのは POST /api/cron/snapshot-dirty
CREATE TRIGGER IF NOT EXISTS trg_nsnap_races_ins AFTER INSERT ON races
BEGIN
  INSERT INTO cache_dirty (tbl, race_id) VALUES ('nightly_snapshot', NEW.id)
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed <> 0;
END;
CREATE TRIGGER IF NOT EXISTS trg_nsnap_races_del AFTER DELETE ON races
BEGIN
  INSERT INTO cache_dirty (tbl, race_id) VALUES ('nightly_snapshot', OLD.id)
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed <> 0;
END;
CREATE TRIGGER IF NOT EXISTS trg_nsnap_races_upd AFTER UPDATE ON races
BEGIN
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'nightly_snapshot', NEW.id
     WHERE OLD.id IS NOT NEW.id OR OLD.race_date IS NOT NEW.race_date OR OLD.race_number IS NOT NEW.race_number OR OLD.track IS NOT NEW.track
        OR OLD.course_type IS NOT NEW.course_type OR OLD.distance IS NOT NEW.distance OR OLD.track_condition IS NOT NEW.track_condition OR OLD.weather IS NOT NEW.weather
        OR OLD.finish_order IS NOT NEW.finish_order OR OLD.race_name IS NOT NEW.race_name OR OLD.class_flags IS NOT NEW.class_flags OR OLD.payouts IS NOT NEW.payouts
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed <> 0;
END;
CREATE TRIGGER IF NOT EXISTS trg_nsnap_rr_ins AFTER INSERT ON race_results
BEGIN
  INSERT INTO cache_dirty (tbl, race_id) VALUES ('nightly_snapshot', NEW.race_id)
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed <> 0;
END;
CREATE TRIGGER IF NOT EXISTS trg_nsnap_rr_del AFTER DELETE ON race_results
BEGIN
  INSERT INTO cache_dirty (tbl, race_id) VALUES ('nightly_snapshot', OLD.race_id)
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed <> 0;
END;
CREATE TRIGGER IF NOT EXISTS trg_nsnap_rr_upd AFTER UPDATE ON race_results
BEGIN
  INSERT INTO cache_dirty (tbl, race_id)
    SELECT 'nightly_snapshot', r FROM (SELECT NEW.race_id AS r UNION SELECT OLD.race_id)
     WHERE OLD.id IS NOT NEW.id OR OLD.race_id IS NOT NEW.race_id OR OLD.horse_key IS NOT NEW.horse_key OR OLD.horse_name IS NOT NEW.horse_name
        OR OLD.status IS NOT NEW.status OR OLD.finish_position IS NOT NEW.finish_position OR OLD.time_text IS NOT NEW.time_text OR OLD.corner_positions IS NOT NEW.corner_positions
        OR OLD.final_furlong_time IS NOT NEW.final_furlong_time OR OLD.horse_number IS NOT NEW.horse_number OR OLD.jockey IS NOT NEW.jockey OR OLD.sex_age IS NOT NEW.sex_age
        OR OLD.weight_carried IS NOT NEW.weight_carried OR OLD.body_weight IS NOT NEW.body_weight OR OLD.body_weight_change IS NOT NEW.body_weight_change OR OLD.win_popularity IS NOT NEW.win_popularity
        OR OLD.win_odds IS NOT NEW.win_odds
    ON CONFLICT(tbl, race_id) DO UPDATE SET claimed = 0 WHERE claimed <> 0;
END;

-- ============================================================
-- 16. アプリの設定(app_settings)
-- ============================================================

-- 2026-10-08追加(@STEP: service_guard)。キーと JSON の値。key='service_guard' は重い機能の自動一時停止の設定
-- (_lib/service-guard.js。docs/design/ops.md「重い機能の自動一時停止」)。
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT
);

-- ============================================================
-- 17. ゲスト閲覧(2026-10-14追加。@STEP: guest_access。docs/design/guest.md)
-- ============================================================
-- ゲスト用URL(/g/<合言葉>)を開いた端末。端末IDは署名つきCookie(kbg)に入れて渡す。
-- 最終アクセス・回数の更新は1端末につき10分に1回まで(_lib/guest.js の recordGuestAccess)。
-- blocked=1 の端末はゲストのAPIを使えない。
CREATE TABLE IF NOT EXISTS guest_devices (
  device_id TEXT PRIMARY KEY,
  first_seen TEXT,
  last_seen TEXT,
  ip TEXT,          -- 最後にアクセスしたIP(CF-Connecting-IP)
  user_agent TEXT,  -- 最後のブラウザ(先頭200文字)
  hits INTEGER NOT NULL DEFAULT 0, -- APIへのアクセス回数(おおよそ)
  blocked INTEGER NOT NULL DEFAULT 0,
  note TEXT,        -- 管理者のメモ(誰の端末か等)
  nickname TEXT,     -- ゲストが登録したニックネーム(2026-10-16追加。@STEP: guest_nickname。未登録は NULL)
  nickname_key TEXT  -- 重複を比べるキー(NFKC・小文字・空白除去。UNIQUE)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_guest_devices_nickname_key ON guest_devices(nickname_key);
-- ブロックしたIP(Cookieを消して端末IDを変えられても止めるため)
CREATE TABLE IF NOT EXISTS guest_ip_blocks (
  ip TEXT PRIMARY KEY,
  created_at TEXT,
  note TEXT
);

-- ============================================================
-- 15c. 設定表の写し(table_snapshots)
-- ============================================================
-- 2026-10-18(@STEP: table_snapshots。_lib/table-snapshot.js・docs/design/data-model.md「設定表の写し」)。
-- 騎手名エイリアス・重賞一覧の全件を JSON にした写し。2,000件ごとに1行(part。total は全体の行数)。
-- version は作ったときの data_versions の 'snap:<表名>' の版数で、今の版数と同じ行だけを使う。元の表のトリガーが版数を上げる。
CREATE TABLE IF NOT EXISTS table_snapshots (
  name TEXT NOT NULL,
  part INTEGER NOT NULL,
  total INTEGER NOT NULL,
  version INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (name, part)
) WITHOUT ROWID;
INSERT OR IGNORE INTO data_versions (name, version) VALUES ('snap:jockey_aliases', 1), ('snap:graded_races', 1);
CREATE TRIGGER IF NOT EXISTS trg_snap_jockey_aliases_ins AFTER INSERT ON jockey_aliases BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'snap:jockey_aliases'; END;
CREATE TRIGGER IF NOT EXISTS trg_snap_jockey_aliases_upd AFTER UPDATE ON jockey_aliases BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'snap:jockey_aliases'; END;
CREATE TRIGGER IF NOT EXISTS trg_snap_jockey_aliases_del AFTER DELETE ON jockey_aliases BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'snap:jockey_aliases'; END;
CREATE TRIGGER IF NOT EXISTS trg_snap_graded_races_ins AFTER INSERT ON graded_races BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'snap:graded_races'; END;
CREATE TRIGGER IF NOT EXISTS trg_snap_graded_races_upd AFTER UPDATE ON graded_races BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'snap:graded_races'; END;
CREATE TRIGGER IF NOT EXISTS trg_snap_graded_races_del AFTER DELETE ON graded_races BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'snap:graded_races'; END;

-- 馬メモの「変更なし(304)」のための版数(2026-11-18追加。@STEP: horse_notes_versions)。functions/api/horse-notes/index.js。
-- 利用者ごとの馬メモの版(user_note_versions)と、馬名エイリアスの版(data_versions の 'horse_aliases')をトリガーで上げる。
-- 書き込み: 馬メモ・馬名エイリアスの1行の変更ごとに1行。
CREATE TABLE IF NOT EXISTS user_note_versions (
  user_id INTEGER PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS trg_unv_notes_ins AFTER INSERT ON horse_notes BEGIN
  INSERT INTO user_note_versions (user_id, version) SELECT NEW.user_id, 1 WHERE NEW.user_id IS NOT NULL
    ON CONFLICT(user_id) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_unv_notes_upd AFTER UPDATE ON horse_notes BEGIN
  INSERT INTO user_note_versions (user_id, version) SELECT u, 1 FROM (SELECT NEW.user_id AS u UNION SELECT OLD.user_id) WHERE u IS NOT NULL
    ON CONFLICT(user_id) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_unv_notes_del AFTER DELETE ON horse_notes BEGIN
  INSERT INTO user_note_versions (user_id, version) SELECT OLD.user_id, 1 WHERE OLD.user_id IS NOT NULL
    ON CONFLICT(user_id) DO UPDATE SET version = version + 1;
END;
INSERT OR IGNORE INTO data_versions (name, version) VALUES ('horse_aliases', 1);
CREATE TRIGGER IF NOT EXISTS trg_ver_horse_aliases_ins AFTER INSERT ON horse_aliases BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'horse_aliases'; END;
CREATE TRIGGER IF NOT EXISTS trg_ver_horse_aliases_upd AFTER UPDATE ON horse_aliases BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'horse_aliases'; END;
CREATE TRIGGER IF NOT EXISTS trg_ver_horse_aliases_del AFTER DELETE ON horse_aliases BEGIN UPDATE data_versions SET version = version + 1 WHERE name = 'horse_aliases'; END;

-- 展開・時計の点数の保存(2026-11-18追加。@STEP: race_factors_cache)。_lib/race-signals.js の getRaceFactorsBody。
-- レースごとに1行(約15KB)。fp(出走馬表・比率・設定・換算の比・物差し・エイリアスの版の指紋)が同じ間は計算せずに body を使う。
CREATE TABLE IF NOT EXISTS race_factors_cache (
  race_id INTEGER PRIMARY KEY,
  fp TEXT NOT NULL,
  body TEXT NOT NULL,
  computed_at TEXT NOT NULL
);
-- 重い計算を1か所だけでする印(2026-12-29。@STEP: compute_leases。_lib/compute-lease.js)。name は「factors:<レースid>」など、until は期限(ミリ秒)。
-- 計算が終われば行を消す(残るのは計算中・失敗して期限切れ待ちの数行だけ)
CREATE TABLE IF NOT EXISTS compute_leases (
  name TEXT PRIMARY KEY,
  until INTEGER NOT NULL
);
