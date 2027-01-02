# 馬券帳 - 開発ガイド(Claude用)

Cloudflare Pages + Pages Functions + D1 で動く、疑似馬券購入・収支管理アプリ。
アプリ概要は `README.md`、詳細仕様は `docs/design/<機能>.md`(索引は `docs/DESIGN.md`)、
テスト観点は `docs/testing/<機能>.md`(索引は `docs/TESTING.md`)。

## トークンを無駄にしないための読み方

- **ドキュメントは全文を読まない**。まずこのファイルと `docs/INDEX.md` の索引で当たりをつける。
- 仕様は `docs/DESIGN.md`(索引)→ `docs/design/<機能>.md` の**対象1ファイルだけ** Read する。
  機能↔ファイルの対応は `docs/DESIGN.md` / `docs/INDEX.md` の「design/ ファイル索引」。
  節をまたぐ「〜」参照は見出し名 → `grep -rn "見出し" docs/design/`。
- テスト観点は `docs/TESTING.md`(索引)→ `docs/testing/<機能>.md` の**対象1ファイルだけ** Read する。
- design ファイルには「以前は〜だったが2026-08-XXに変更」という経緯記述が
  ロールバック防止のため本文に残っている。仕様の把握には読み飛ばしてよい。
- `archive/` 配下は「過去の経緯を明示的に聞かれた場合のみ」読む。通常は不要。
- 次にやるタスクは `docs/BACKLOG.md` 冒頭の「🔰次のチャットで最初に読むこと」だけで足りることが多い。
- 広い探索が必要なときは Explore サブエージェント(抜粋読み)を使う。

## 機能 → 触るファイル

| 機能 | ファイル |
|---|---|
| 馬券購入画面(UI/組み合わせ生成) | `public/buy.js`, `public/combos.js`, `public/bettypes.js`, `public/index.html` |
| 馬券購入画面のレース一覧の目印(2026-11-01。表 race_signals。2026-12-01〜「複」「ワ」→自信度「高」「低」。2026-12-22〜 推奨馬の印と仮想着順の重なりで「硬」「荒」〈`roughnessOf`〉) | `public/buy.js`(`showRaceSignals`), `functions/api/_lib/race-confidence.js`(◎の複勝の見込みの式。夜間の計算が作る。今は予想登録画面の自信度だけ), `functions/api/data-search/race-signals.js`(その日の保存済み), `functions/api/data-search/race-signal.js`(1レース計算・保存), `functions/api/_lib/bet-advice-marks.js`(2026-12-25〜 おすすめの買い目の組に当たるレースに「推」。2026-12-29〜 管理画面で選んだ利用者の実際の購入の回収率が90%以上の組〈`functions/api/_lib/bet-advice-actual.js`・夜間の「3.」〉。80%未満は予想登録画面で非推奨。**2027-01-01〜 中央の「推」は1日1競馬場で最大2レース・買い目は馬連 仮想1位→仮想2〜4位〈`ADVICE_PUSH_KIND`・`functions/api/_lib/push-pick.js`・列 push_p〉。回収率で決めるのは地方だけ**。自信度は race_signals.conf), `functions/api/_lib/race-signals.js`(判定 `signalsOfBody`・race-factors の計算本体 `getRaceFactorsBody`。2026-11-18〜 点数は表 race_factors_cache に保存して使い回す。**点数の規則・応答の形を変えたら `FACTOR_BODY_VERSION` を上げる**) |
| 馬券かご(カート) | `public/cart.js`, `public/buy-purchase-modal.js` |
| 購入履歴画面 | `public/app.js`, `public/history.html` |
| 予想登録画面(予想印・馬メモ・過去成績・馬柱/持ちタイム) | `public/prediction.js`, `public/prediction-recommend.js`(2026-12-23 分割。展開・時計タブ〜仮想着順。prediction.js より先に読む。prediction.html・guest.html), `public/prediction.html`, `functions/api/races/[id]/horse-history.js`, `functions/api/races/[id]/horse-best.js`, `functions/api/data-search/jockey-course.js`(展開・時計タブの騎手の同コース成績), `functions/api/pace-weights/*`(比率の取得・裏での計算し直し)・`functions/api/admin/pace-weights/*`・`functions/api/_lib/pace-score.js`(総合推奨馬の比率・自動算出)・`functions/api/_lib/race-factors.js`+`functions/api/data-search/race-factors.js`(総合推奨馬・推奨馬の8要素の点数。規則はここ1か所)・`public/recommend-marks.js`(指数と、推奨馬の4つの役割〈◎単勝・〇相手・▲展開・☆穴馬。`pickRoles`。2026-12-31〉・裏で使う4頭〈総合・爆走・安定・展開。`pickRecommended`。硬・荒と重賞の表〉の選び方。画面とサーバーで共用の1か所。2026-11-24)・`public/bet-advice.js`(推奨馬の「おすすめの買い目」〈2026-12-31〜 中央は「単勝 ◎+3連単 ◎1着→仮想上位4頭」・地方は「単勝 ◎+馬単 ◎→〇▲☆」固定〈`ADVICE_MAIN`〉。中央の重賞だけ仮想1位軸の表から選ぶ〉と硬・荒の判定 `roughnessOf`。画面とサーバーで共用。2026-12-22。2026-12-23〜 表は夜間の計算〈今すぐ計算でも〉が `buildAdviceTable` で作り直し app_settings の bet_advice に保存〈`functions/api/_lib/bet-advice-table.js`〉、管理画面は `functions/api/admin/bet-advice.js`。表が無いときは過去の成績なしで同じ買い目)・`public/race-sim.js`(推奨馬タブ・仮想着順の下のレースシミュレーション。脚質・予想ペース・仮想着順から位置取りを推定し canvas で動かす。2026-12-22)・`public/finish-calc.js`(仮想着順の並び・タイム。その日の傾向で調整した点で画面が並べ直す。サーバーの `predictFinish` と共用。2026-12-22)・`functions/api/_lib/popularity.js`(予想人気・予想オッズの目安。式は夜間の計算〈2a〉が作り app_settings の popularity_model に保存、race-factors が当てる。2026-12-07。予想と実際の人気・確定オッズの差の検証 `analyzePopularity` → 管理画面 `functions/api/admin/popularity-review.js`。仮想着順タブ〈着順・ゴールタイム〉も同じファイルの `buildFinishModel` `predictFinish`。2026-12-07)・`public/pace-search.js`(比率〈軸・相手〉を選ぶ計算。2026-10-18〜総当たり。ブラウザと夜間の Node で共用。サーバーでは計算しない)・`functions/api/_lib/pace-queue.js`(出馬表の取り込みで計算待ちに積む)・`functions/api/admin/pace-backtest.js`・`functions/api/admin/pace-queue.js`・`functions/api/admin/pace-weights/auto-result.js`・`public/pace-runner.js`(管理画面の「今すぐ計算」。取り込み直後の自動の計算は2026-10-18にやめた)・`scripts/pace-nightly.mjs`+`scripts/lib/d1-rest.mjs`+`.github/workflows/pace-nightly.yml`(2026-10-18〜 GitHub Actions で毎晩22:17・0:47・3:17〈2026-10-20〜〉に、D1 を API で読んで Node で採点・総当たり、距離の換算の比を進める。2026-10-25〜 管理画面の「今すぐ計算」も `functions/api/admin/pace-dispatch.js` でこれを手動実行する)・`functions/api/_lib/pace-job.js`+`functions/api/cron/pace-step.js`(距離の換算の比を1歩ずつ。Cloudflare の定時起動 `workers/pace-cron/` は2026-10-18に削除) |
| 購入馬券グループ表示の共通部品(履歴・予想の両画面) | `public/ticket-view.js`(`groupTicketsByGroupId` `ticketMoneyText` `ticketGroupStatus` `selectionCellHtml` 等。history/prediction のみ読込) |
| 集計画面(総合成績/レース別に「重賞のみ/条件戦のみ」フィルタあり。上の段「個人成績」「ランキング」2026-12-12) | `public/stats.js`, `public/stats.html`。総括(個人成績の先頭。本人の買い方・当たり外れ・こうしていればの試算。2026-12-29)は `public/stats-summary.js`・`functions/api/_lib/user-summary.js`・`functions/api/stats/summary.js`・`functions/api/cron/user-summary.js`(夜間の「3.」で数える)。ランキング(登録者全員の的中率・回収率の順位。夜間に数える)は `functions/api/_lib/user-ranking.js`・`functions/api/stats/ranking.js`・`functions/api/cron/user-ranking.js`・`scripts/pace-nightly.mjs` の「3.」 |
| データ検索画面(レース成績集計・馬情報検索) | `public/data-search.js`, `public/data-search.html`, `functions/api/data-search/race-stats.js`, `functions/api/data-search/horse-search.js`, `functions/api/data-search/horse-info.js`, `functions/api/_lib/horse-master.js`(netkeibaへの自動取得は2026-10-08廃止)。出走回数・勝利回数トップ10(2026-11-05)は `functions/api/_lib/horse-ranking.js`・`functions/api/data-search/horse-ranking.js`・`functions/api/cron/horse-ranking.js`(夜間の `scripts/pace-nightly.mjs` 2a で数えて保存) |
| データ検索画面「騎手検索」タブ(通算・年度別・コース別成績) | `public/jockey-search.js`, `public/data-search.html`, `functions/api/data-search/jockeys.js`, `functions/api/data-search/jockey-stats.js`, `functions/api/_lib/jockey-stats.js`, `functions/api/_lib/race-lineup.js` |
| データ検索「競馬場傾向」タブ(芝ダ・距離ごとの競馬場別・馬場別の勝ちタイム平均と補正値。予想登録画面の補正タイムにも使う) | `public/track-trends.js`, `public/data-search.html`, `functions/api/data-search/track-trends.js`, `functions/api/_lib/track-trends.js`, `functions/api/_lib/race-lineup-cache.js`(勝ちタイム・馬場・クラスを持つ) |
| コースメモ(競馬場×芝ダ障×距離ごとの特徴。管理者だけ書け全員が読む。予想登録画面・競馬場傾向タブ。2026-12-04) | `public/course-notes.js`(ダイアログの共通部品), `public/prediction.js`, `public/track-trends.js`, `functions/api/_lib/course-notes.js`, `functions/api/data-search/course-notes.js`(読み取り), `functions/api/course-notes/index.js`(保存) |
| データ検索「推奨馬比較」タブ(競馬場ごとの ◎〇▲☆ 別の単勝・複勝の的中率・回収率。2026-11-10) | `public/pick-stats.js`, `public/data-search.html`, `functions/api/data-search/pick-stats.js`, `functions/api/_lib/pick-stats.js`(採点・集計), `functions/api/cron/pick-stats.js`(夜間の `scripts/pace-nightly.mjs` 2a で数えて保存)。印は結果登録の直前のもの(`_lib/race-signals.js` が race_signals.marks に保存し、トリガーが race_pick_records へ写す)、記録の無い過去のレースは今の比率で採点し直し |
| データ検索「重賞検索」タブ(今年の出走馬・過去10年成績) | `public/graded-race-search.js`, `public/data-search.html`, `functions/api/data-search/graded-races.js`, `functions/api/data-search/graded-race.js`, `functions/api/data-search/graded-race-horses.js`, `functions/api/_lib/graded-race-search.js`, `functions/api/data-search/graded-race-picks.js`(総合推奨馬の検証。採点は `_lib/pace-score.js` の `loadGradedBacktest`) |
| 重賞メモ(重賞×年ごと・自分だけ。重賞検索タブと予想登録画面) | `public/graded-race-notes.js`(入力欄の共通部品), `functions/api/graded-race-notes/index.js`, `public/graded-race-search.js`, `public/prediction.js` |
| 重賞管理(管理画面)・レース分類(重賞/条件戦/その他) | `public/jra-graded-races-pdf.js`, `functions/api/admin/graded-races/*`, `functions/api/_lib/race-classification.js` |
| レース管理画面(手動編集) | `public/races.js`, `public/races.html`, `public/races-entries-modal.js`, `public/races-payout-modal.js` |
| 出走馬一覧の取り込みAPI(画面のPDF一括登録は2026-10-16削除。ブックマークレットが使う) | `functions/api/races/entries-import.js` |
| レース結果の取り込みAPI(画面のPDF一括登録は2026-10-16削除。ブックマークレット・ユーザースクリプトが使う) | `functions/api/races/results-import.js` |
| JRAユーザースクリプト取込み(HTML。結果〈accessS〉と、2026-10-17〜出走馬一覧〈accessD〉) | `public/jra-result-importer.user.js`(公開URLから直接インストール), `public/jra-result-html.js`, `public/jra-entries-html.js`(出走馬一覧。ブックマークレットと共用), `functions/api/races/results-import.js`・`functions/api/races/entries-import.js`(共用), `functions/api/admin/api-token.js` |
| PDF解析の共通処理(今は重賞一覧PDFだけ) | `public/jra-pdf-common.js`, `public/jra-graded-races-pdf.js` |
| CSVインポート | `functions/api/ticket-imports/index.js`, `functions/api/_lib/ticket-csv.js`(解析の関数。DB不使用。2026-11-30 切り出し・`tests/ticket-csv.test.mjs`) |
| 払戻計算ロジック | `public/payout.js`, `functions/api/_lib/ticket-payout.js` |
| 認証・ユーザー管理 | `functions/api/auth/*`, `functions/api/_lib/auth.js`, `public/auth.js` |
| ゲスト閲覧(ログイン不要。次の開催週末の中央のレース+データ検索だけ。2026-10-14) | `public/guest.html`, `public/guest.js`, `public/prediction.js`(`GUEST_VIEW`), `functions/api/_lib/guest.js`(使えるAPI・期間・ブロック・ニックネーム), `functions/api/guest/nickname.js`(ニックネーム登録。2026-10-16), `functions/_middleware.js`, `functions/api/admin/guest/index.js` |
| アプリの入口の分離(予想・擬似購入用 keiba-yosou-app / データ検索用 keiba-search / 管理者用 keiba-admin。同じ D1。2026-10-14。**APIや画面を足したら、どのアプリで使うかを `_lib/app-role.js` に反映**) | `functions/api/_lib/app-role.js`(判定・画面の振り分け・main で使えないAPI), `functions/_middleware.js`, `public/utils.js`(`currentAppRole` `appUrl`), `public/shell.js`(アプリごとのナビ), `docs/design/app-split.md` |
| 全画面共通のヘッダー/ナビ/ログイン画面 | `public/shell.js`(6HTMLへ実行時注入。ナビ項目は `NAV_ITEMS`、ページ固有ヘッダーボタンは `PAGE_ACTIONS`) |
| 騎手名エイリアス(管理API) | `functions/api/admin/jockey-aliases/*` |
| 騎手名エイリアス(正規化本体) | `functions/api/_lib/jockey-alias.js` |
| netkeiba馬柱の取り込み(血統・調教師等。テキストの貼り付けの入口は2026-10-16削除、ブックマークレットの馬柱5走が使う)・調教師名エイリアス | `public/parse.js`(`parseNetkeibaUmabashira`), `public/races-entries-modal.js`, `functions/api/admin/horses/paste-import.js`, `functions/api/admin/trainer-aliases/*`, `functions/api/_lib/trainer-alias.js` |
| ブックマークレット取り込み(netkeiba 馬柱5走・結果〈中央/地方〉、JRA公式 出走馬一覧・結果〈2026-10-10〜〉、netkeiba 地方のレース一覧からの一括〈2026-11-30〜〉・中央も〈2026-12-07〜〉。PCのChrome) | `public/netkeiba-html.js`(netkeiba読み取り), `public/jra-entries-html.js`(JRA出走馬一覧読み取り), `public/jra-result-html.js`(JRA結果読み取り。既存), `public/races-netkeiba-import.js`(受け取り・結果の確認画面), `public/races.html`, `public/admin.js`(`setupNetkeibaBookmarklet`) |
| 馬名エイリアス(管理API・登録馬一覧) | `functions/api/admin/horse-aliases/*`, `functions/api/admin/horses/index.js` |
| 馬名エイリアス(正規化本体) | `functions/api/_lib/horse-alias.js` |
| 出走馬entriesマージ・バックフィル・枠番自動計算 | `functions/api/_lib/entries-merge.js` |
| race_results 詳細記録 | `functions/api/_lib/race-results.js` |
| 管理画面(先頭に「D1の使用量(今日)」。`functions/api/admin/d1-usage.js`。秘密情報 `CF_ANALYTICS_TOKEN` が必要) | `public/admin.js`, `public/admin-aliases.js`(騎手・馬・調教師のエイリアス), `public/admin-pace.js`(重賞管理・比率・自動計算), `public/admin-review.js`(ゲスト・おすすめの買い目・予想人気の検証・データ点検)(2026-12-23 分割。admin.js より先に読む), `public/admin-course-bias.js`(「予想管理」タブ〈2026-12-28 までは「競馬場」タブ〉のコースの傾向。2026-12-25。本体 `functions/api/_lib/course-bias.js`・保存 `functions/api/cron/course-bias.js`・手動 `functions/api/admin/course-bias.js`。軸指数・相手指数に足す), `public/admin.html`, `functions/api/admin/*` |
| レースの格と昇級・降級(中央・地方。予想登録画面の馬柱の格・昇級/降級。2026-12-15。`docs/design/race-class.md`) | `public/race-class.js`(読み取りの規則。画面と夜間で共用), `public/prediction.js`(`raceClassLabelHtml` `raceClassChangeHtml`), `functions/api/races/[id]/horse-history.js`(各走の class_flags), `public/netkeiba-html.js`(地方の重賞の格・1着の本賞金 `prize_1st`) |
| 海外の成績(管理者が馬ごとに海外の1走を手で入れる。国内のレースと同じく推奨馬・予想人気・仮想着順・馬柱の材料。補正タイムには使わない。2026-12-28。`docs/design/overseas-runs.md`) | `public/admin-overseas.js`, `functions/api/admin/overseas-runs.js`, `functions/api/_lib/overseas-runs.js`, `public/race-class.js`(`isOverseasTrack`・海外の格), `functions/api/_lib/race-lineup-cache.js`(頭数 `races.field_size`), `functions/api/_lib/race-factors.js`・`horse-best.js`(補正タイムから外す) |
| 地方の重賞の格(管理画面「重賞管理」タブの重賞の一覧〈中央・地方・海外を1つの表。オンオフで出し分け〉。どのレースがどの格かの一覧と、予想人気・仮想着順の格の段〈夜間に過去の結果から自動・手動で上書き〉。2026-12-28。`docs/design/race-class.md`「地方の重賞の格」)。重賞の格付け(中央・地方・海外の格の段を1つの表で。中央・海外の手動の段 `grade_levels_manual`。中央を直すと地方の自動・既定も換算。自動の段は `computeGradeLevels` で中央・地方・海外をまとめて毎晩と「自動で計算し直す」〈手動実行の grades_only〉。2026-12-29。同「重賞の格付け」)・海外の重賞の一覧(2026-12-29。`docs/design/overseas-runs.md`「海外の重賞の一覧」) | `functions/api/_lib/nar-grades.js`(`remapOpenStep` `toCentralScale`), `functions/api/admin/nar-grades.js`, `functions/api/admin/grade-levels.js`, `functions/api/admin/overseas-graded-races.js`, `functions/api/_lib/overseas-runs.js`(海外の重賞の一覧), `functions/api/cron/nar-grade-levels.js`, `public/admin-grades.js`(重賞管理タブの中央・地方・海外の重賞の1つの表・格付けの表。中央の一覧の読み込みは `admin-pace.js` の `loadGradedRaces`), `functions/api/_lib/popularity.js`(`ctx.remapOg`), `functions/api/_lib/race-factors.js`(`createFactorContext` の `nar`), `scripts/pace-nightly.mjs`(2a) |
| データ点検(過去のレース・全着順の不足を夜間に数え、管理画面「取り込み」タブで開催ごとの netkeiba のリンクと払戻の再計算。2026-12-12。`docs/design/data-audit.md`) | `functions/api/_lib/data-audit.js`(点検の項目・数え方), `functions/api/cron/data-audit.js`(保存), `functions/api/admin/data-audit/*`(読み取り・払戻の再計算), `public/admin-review.js`(`loadDataAudit`), `scripts/pace-nightly.mjs`(2a と「3.」で数える) |
| 条件戦の格付け(中央の条件戦と地方の A・B・C級の対照表)・前走中央の加点(地方のレースで前走が中央の馬の指数に足す点。どちらも夜間に自動・管理画面「重賞管理」タブで手動。2026-12-30。`docs/design/race-class.md`) | `functions/api/_lib/class-levels.js`(区分・段), `functions/api/_lib/nar-grades.js`(`computeGradeLevels` の cond), `functions/api/_lib/jra-transfer.js`(加点の自動の算出・使う点), `functions/api/admin/jra-transfer.js`・`functions/api/cron/jra-transfer.js`, `functions/api/_lib/race-factors.js`(`transfer`), `public/admin-grades.js`, `scripts/pace-nightly.mjs`(2a), `tests/jra-transfer.test.mjs` |
| DBスキーマ変更 | `schema.sql`, `migration.sql`(`archive/migrations` は不要) |
| 夜間の計算の races・race_results の写し(GitHub Actions のキャッシュ。変わったレースだけ D1 から読む。2026-12-21。2026-12-29〜 ランキングの購入も暗号にした写し `scripts/lib/ticket-snapshot.mjs`〈利用者×月の版数が変わった月だけ読む。**購入・ユーザーの情報をキャッシュに置くときは必ず暗号にする**〉。`docs/design/ops.md`「夜間の計算の写し」。**写しに入れる列を変えたら `SNAPSHOT_VERSION` を上げ、トリガー `trg_nsnap_*` の比べる列も直す**) | `scripts/lib/d1-snapshot.mjs`, `functions/api/cron/snapshot-dirty.js`, `scripts/pace-nightly.mjs`(`getNightlyData`), `.github/workflows/pace-nightly.yml` |
| 自動テスト・push 時のチェック・週1回のバックアップ(2026-11-27。`docs/design/ops.md`) | `tests/*.test.mjs`, `scripts/check-syntax.mjs`, `.github/workflows/ci.yml`, `scripts/backup.mjs`(**作り直せない表を足したら `BACKUP_TABLES` に足す**), `scripts/backup-restore-sql.mjs`, `.github/workflows/backup.yml` |

## 共有ヘルパーの構成(重要)

サーバー側の横断ヘルパーは `functions/api/_lib/` 配下に機能別に分割されている。
`functions/api/_shared.js` は**それらを re-export するだけの薄い窓口**(全文でも22行)。
既存の `import { X } from "../_shared.js"` はそのまま動く。**新しい関数は `_lib/` の該当ファイルに追記する。**

| ファイル | 主な関数 |
|---|---|
| `_lib/app-settings.js` | `readSetting(db,key)`(無い・壊れていれば null) `writeSetting(db,key,value,now?)` `saveComputedSetting(db,key,payload)`(computed_at を付けて保存)。app_settings の1行に JSON を置く夜間の結果の読み書きはこれを使う(2026-12-23) |
| `_lib/http.js` | `parseJsonSafe(text,fallback=null)`(2026-12-23。JSON の読み取りはこれで統一) `jsonError(msg,status,extra?)` `readJsonBody(request)`→`{data}`\|`{error}` `parsePositiveIntId(raw,label?)`→`{id}`\|`{error}`。ハンドラは `const {data,error}=await readJsonBody(request); if(error) return error;` の形で使う。`runBatchInChunks(db,statements,chunkSize=200)`(2026-09-19追加。`db.batch()`に積む文が大きくなりうる箇所は必ずこれを使う。下記不変条件参照) |
| `_lib/auth.js` | `hashPassword` `verifyPassword` `isAdminUsername` `requireAdmin` `createSessionToken` `verifySessionToken` `generateApiToken` `hashApiToken` `verifyApiToken`(個人用アクセストークン。2026-09-13追加) |
| `_lib/entries-merge.js` | `mergeEntriesByHorseName` `backfillHorseNamesForRace` `linkUnregisteredImportsToRace` `computeWakuNumberFromHorseNumber`(非export・内部) |
| `_lib/jockey-alias.js` | `jockeyAliasKeyOf` `loadJockeyAliasMap` `applyJockeyAliasMap` `applyJockeyAliasesToEntries` `normalizeExistingJockeyNames` |
| `_lib/horse-alias.js` | `horseAliasKeyOf`(NFKC+空白除去) `loadHorseAliasMap` `applyHorseAliasMap` `buildHorseSearchKeys`(複数馬名→race_results.horse_key検索キー集合〈逆引きエイリアス込み〉。2026-10-02切り出し) `applyHorseAliasesToEntries` `normalizeExistingHorseNames` |
| `_lib/race-results.js` | `upsertRaceResultsBulk` `rowWouldChange`(1レース版 `upsertRaceResults` は2026-12-19削除) |
| `_lib/ticket-payout.js` | `recomputeTicketPayoutsForRace` `recomputeTicketPayoutsForRaces` `findStoredRateServer`(非export・内部) |
| `_lib/race-classification.js` | `gradedRaceNameKey` `resolveGradedKey`(冠付きのレース名を重賞一覧のキーへ解決。2026-10-06追加) `isConditionRace` `classifyRace` `gradedRaceOf`(当たる重賞の id・name・grade。2026-10-08) `loadGradedRaceMap`(重賞/条件戦/その他の判定。2026-09-19追加) `normalizeScheduleMd`(重賞の開催月日"MM-DD"。2026-10-02追加) `isJumpRace` `raceCourseTypeOf` `courseTypeToUpdate`(障害レースの芝ダ障を「障害」にする。**レースを書き込む API は必ず通す**。2026-10-22) |
| `_lib/graded-race-search.js` | `runningStyleOf` `dominantRunningStyle` `timeTextToSeconds` `addPlacing` `fieldSizeOf` `findRacesByGradedKey` `raceSummaryOf` `gradedJockeyKey` `jstYear`(重賞検索タブ用。DB不使用。2026-10-02追加) |
| `_lib/horse-master.js` | `getHorseMasterRow` `saveManualHorseInfo` `applyImportedTrainerNames`(馬情報マスタ`horses`テーブルの読み書き。2026-09-28追加。netkeibaへの自動取得〈getOrFetchHorseMaster等〉は2026-10-08廃止。血統等は馬柱の取り込みで登録) |
| `_lib/trainer-alias.js` | `trainerAliasKeyOf`(NFKC+全空白除去) `loadTrainerAliasMap` `resolveTrainerAlias`(調教師名エイリアス。2026-10-06追加) `loadTrainerAliasMapCached`(2分) `loadKnownTrainersCached`(保存済みの調教師名。10分。2026-11-18) |
| `_lib/race-lineup.js` | `buildRaceLineup`(レース1件の出走馬・着順配列。race_results全頭→無ければentries+finish_order) `jockeyDisplayName`(2026-10-03。レース成績タブと騎手検索タブで共用) |
| `_lib/range-chunk-cache.js` | `loadRangeChunks` `rangeCondition` `rangeIndexOf` `RANGE_SIZE`(races.id の範囲〈200件〉ごとの行で持ち、変わった範囲だけ作り直すキャッシュの共通処理。2026-10-08追加。2026-10-16〜トリガーは `cache_dirty` に変わったレースを控え、読むときにそのレースだけ差し替える〈`patch`。`patchRowsById`〉。**新しい範囲キャッシュを足すときは、cache_dirty のトリガーに表名を足し、差し替えの関数を渡す**。2026-11-18〜 各行の版〈updated_at〉だけ先に読み、版が変わった行の中身だけ読んで解析する〈同じ実行環境で使い回し〉。`chunksSignature` で後処理を使い回せる。**返す payload は書き換えない**。2026-12-21〜 結果を同じ実行環境で3秒使い回す。2026-12-28〜 版の違う行は範囲ごとに20範囲ずつ作り直してすぐ保存し、大きな作り直しは印〈app_settings の rebuild_lease:<表>〉を取れた1か所だけ。`staleOk` の表は古い版を使って少しずつ進める〈docs/design/ops.md「範囲キャッシュの作り直し」〉) |
| `_lib/horse-names-cache.js` | `getHorseNameCounts`(馬名ごとのレース数のキャッシュ horse_names_cache。馬情報検索の候補・登録馬一覧用。範囲ごと。2026-10-08追加。2026-11-02〜レースごとの表記で持ち、変わったレースだけ差し替える。読み込みが約38ミリ秒と重いため同じ実行環境で60秒使い回す〈2026-10-13〉) |
| `_lib/races-index-cache.js` | `getRaceIndexRows` `getRaceIndex` `RACE_INDEX_FIELDS`(レース一覧用の軽いキャッシュ races_index_cache。予想登録・レース管理・購入履歴のコース付与・重賞検索用。2026-10-07追加。2026-10-08から範囲ごと) |
| `_lib/race-lineup-cache.js` | `getRaceLineups`(集計用の小さいキャッシュ race_lineup_cache。レース成績・騎手検索用。2026-10-07追加。2026-10-08から範囲ごと) |
| `_lib/memo-cache.js` | `memoized` `invalidateMemo`(小さな設定表を同じ実行環境で2分間使い回す。2026-10-07追加)。`memoizedKeyed` `textFingerprint`(レースごとの応答の使い回し。最大60件。名前に出走馬表の指紋を入れる。2026-10-16)。**画面表示用の読み取りAPIは `loadJockeyAliasMapCached` `loadHorseAliasMapCached` `loadGradedRaceMapCached` を使い、DBへ書き込む処理は毎回読む版を使う**。エイリアス・重賞を変える管理APIは `invalidateMemo` を呼ぶ |
| `_lib/compute-lease.js` | `tryComputeLease` `releaseComputeLease` `waitForComputed`(重い計算を1か所だけでする印。表 compute_leases。同じレースの点数〈`_lib/race-signals.js`〉を別の実行環境で同時に計算しない。取れなければ保存を短く待つ。2026-12-29。**レースごとなど数の多い重い計算を足すときはこれを使う**。`memoizedKeyed` も2026-12-29〜計算中の分を共有) |
| `_lib/table-snapshot.js` | `loadTableSnapshot`(設定表〈騎手エイリアス・重賞一覧〉の全件の写し。表 table_snapshots に2,000件ごとの行で持ち、元の表のトリガーが data_versions の `snap:<表名>` を上げて古い写しを無効にする。`loadJockeyAliasMapCached`・`loadGradedRaceMapCached` が使う。2026-10-18追加。**写しにする表を足すときは、その表のトリガーと data_versions の行をマイグレーションで足す**) |
| `_lib/ticket-view-version.js` | `ticketViewEtag` `notModifiedResponse` `jsonWithEtag`(購入履歴APIの「変更なし(304)」。`data_versions` の版数をDBトリガーで更新。**応答の項目や重賞判定を変えたら `TICKET_VIEW_SHAPE` を変える**。2026-10-07追加) |
| `_lib/d1-usage.js` | `getD1Usage` `loadD1Usage` `d1UsageRatio`(今日の D1 使用量を Cloudflare の分析APIで取る。秘密情報 `CF_ANALYTICS_TOKEN`。2026-10-08追加) |
| `_lib/service-guard.js` | `serviceGuardResponse`(`_middleware.js` から。使用量がしきい値を超えたら選んだ重い機能だけ 503。2026-11-02〜 読み取り〈`targets`〉と書き込み〈`writeTargets`。既定は取り込み・一括補正〉で別々に判定) `getServiceGuardSettings` `saveServiceGuardSettings` `getServiceGuardState` `SERVICE_GUARD_FEATURES`(止められる機能の一覧。重い機能を新しく足したらここに加える。2026-10-08追加) |
| `_lib/race-time-cache.js` | `getRaceTimes`(勝ちタイムの小さいキャッシュ race_time_cache。競馬場・芝ダ障・距離・馬場・クラス・勝ちタイムだけ。範囲ごと。60秒使い回し。競馬場傾向タブ・補正タイム用。2026-10-13追加。集計用キャッシュは読み込みが約9.7ミリ秒と重いため分けた) |
| `_lib/course-history.js` | `computeCourseHistory` `getCourseHistory` `saveCourseHistory`(総合推奨馬の展開・同コースの物差し。夜間の `pace-nightly.mjs` 2a が数えて `POST /api/cron/course-history` で app_settings の1行に保存、採点が読む。2026-11-07) |
| `_lib/race-pace.js` | `computeRacePace` `racePaceOf` `loadRacePace`(終わったレースのペースの目安。馬情報検索タブの出走履歴。コースごとの境目を夜間の 2a が `POST /api/cron/race-pace` で保存。2027-01-02) |
| `_lib/pick-stats.js` | `computePickStats` `savePickStats` `loadPickStats`(推奨馬比較タブ。夜間の 2a がメモリ上の結果の表で全レースを採点し直し、印ごとの的中・払戻を「年×競馬場×芝ダ」で app_settings の1行に保存。2026-11-10。比率は `_lib/pace-score.js` の `loadPaceWeightsResolver`〈`getPaceWeights` のメモリ版〉・`gradedPastResolver`) |
| `_lib/distance-ratios.js` | `getDistanceRatios` `pairDistanceRatioOf` `distanceRatiosStep` `distanceRatiosState`(同じ馬の組から出す、同じ競馬場の中の距離の換算の比。夜間に1歩ずつ計算し app_settings に1行。2026-10-16追加) |
| `_lib/track-trends.js` | `buildTrackTrends` `trendDistanceOptions` `trackTimeOffsets` `correctRunTime` `TREND_MIN_RACES`(競馬場傾向タブ・補正タイム。DB不使用。2026-10-12追加。クラス判定は `_lib/race-classification.js` の `raceClassOf`) |
| `_lib/guest.js` | `resolveGuest`(ミドルウェアから。ゲストのCookie〈kbg〉を確かめ、使えるAPI・期間内の中央のレースだけ通す) `guestRaceWindow` `isGuestRace` `getGuestSettings` `getGuestBlocks` `recordGuestAccess`(10分に1回まで書く)。**ゲストに新しいAPIを見せるときは `GUEST_API_RULES` に足す**(2026-10-14追加。docs/design/guest.md) |
| `_lib/jockey-stats.js` | `forEachJockeyRide`(集計用の小さいキャッシュ race_lineup_cache から全騎乗を走査) `emptyRideCounts` `addRide` `finalizeRideCounts`(騎手検索タブ。2026-10-03追加) |

## 絶対に破ってはいけない不変条件

- **`races` 行(`races.id`)を削除して作り直さない**。必ず「あればUPDATE、なければINSERT」。
  `prediction_marks` / `prediction_notes` が `ON DELETE CASCADE` で消える。
- **着順(`finish_order`)や払戻(`payouts`)を書き換えるコードパスでは、必ず
  `recomputeTicketPayoutsForRace` / `recomputeTicketPayoutsForRaces` を呼ぶ**
  (そのレースを購入した全ユーザーの `tickets.payout` 再計算)。
- **レース単位のループで1件ずつ DB へ問い合わせない**。Cloudflare Pages Functions の
  サブリクエスト数上限に抵触する。「まとめてSELECT → メモリ上で判定 → `db.batch()` でまとめて書き込む」方式にする。
- **`WHERE ... IN (?,?,…)` に渡す `?` の数は D1 の「1クエリ100バインドパラメータ」上限に注意**。
  件数が「1レースの出走馬」「1回の取込PDFのレース」等で自然にバウンドされるなら可。
  ユーザーの全履歴・全レース等、使い込むと増える集合を渡す場合は、対象テーブルが小さければ
  全件SELECTしてメモリ照合、大きければ90件ずつチャンク分割する
  (2026-09-08にこの上限超過で `GET /api/ticket-imports` が落ちる障害があった。
  2026-09-19には重賞マスタ一括インポート〈年間約140件〉で同じ上限超過による
  登録失敗が発生。**「自然にバウンドされる」という判断自体を書いた本人が見誤った
  実績があるため、IN句に渡す配列を書いたら必ずその場で件数の上限〈最大何件になり得るか〉を
  コメントで具体的に書き出し、100に近い/超えうるなら機械的にチャンク分割する**。
  「年1回」「管理者操作」等の頻度の低さは免除理由にならない)。
- **`db.batch(statements)` に積む文の数が数百件規模になりうる箇所も、90〜200件ずつ
  チャンク分割する(`_lib/http.js` の `runBatchInChunks(db, statements, chunkSize?)` を使う。
  2026-09-19導入)**。対象行数が「1レースの出走馬」等で自然に数件〜数十件にバウンドされる
  場合は分割不要だが、「CSV1行のボックス買い(組み合わせ数が出走頭数の階乗規模で
  数百件に達しうる)」「PDF1ファイルの全レース×全出走馬」「かご購入に含まれる
  ユニークレース数(かご自体に件数上限が無い)」等、要素数が構造的に大きくなり得る
  ループでは新規実装時から必ずこのヘルパーを使うこと。
- **馬の同一性は `horse_number` ではなく `horse_name`(馬名)をキーに判定する**。
  比較前に必ず空白正規化(全角スペース等を半角1つへ畳み込み・trim)を通す。
  レース横断で突き合わせる場合(予想画面の過去成績等)は `horseAliasKeyOf`
  (NFKC+全空白除去)+ `horse_aliases` を通す(`docs/design/horse-aliases.md`)。
- `prediction_marks` は `horse_number NOT NULL` かつ `UNIQUE(race_id, horse_number, user_id)`。
  馬番未確定の馬には予想印を付けられない(馬メモは馬名キーなので常に可)。
- `races` / `race_results` は全ユーザー共有(user_idなし)。`tickets` 等はユーザーごとに分離。
  またがる処理では「管理者に見えているデータ」と「更新すべき対象データ」が一致するとは限らない。
- **D1は無料枠(Workers Free)を維持する。有料プランへの切り替えは選択肢に入れない。**
  日次上限は `rows_read 500万/日` `rows_written 10万/日`(毎日UTC 0時=日本時間朝9時にリセット)。
  **どちらか一方でも超えると、読み取りを含むD1への全クエリが失敗する**(公式FAQ: "When your
  account hits the daily read and/or write limits, you will not be able to run queries
  against D1.")。「書き込みが90%」のような偏った警告でも、実際に全画面が真っ白になる
  (2026-09-12に実際に発生。原因は`races_cache`の保存失敗時に例外を投げていたため
  「保存できない→次アクセスでまた全件再計算→また保存失敗」のループに陥り、
  本来1回で済むはずの`races`全件読み取りを繰り返し発生させ、rows_read上限を先に
  使い切ったこと。詳細は`docs/BACKLOG.md`「D1無料枠の日次上限に関する注意」参照)。
  そのため **読み取り高速化のためのキャッシュ書き込み(`*_cache`系テーブルへの保存)は
  必ずbest-effort(try/catchで握りつぶし、失敗しても呼び出し元には読み取り結果を返す)**
  にする。保存の失敗が読み取り自体の失敗に波及してはならない。
- **テーブル全件を集計・グルーピングしたJSONを事前計算キャッシュとして持つ場合、
  「1行固定」で持ってはいけない。必ず最初からチャンク分割(複数行)で設計する**。
  D1には「1行(1カラム値)あたり2,000,000バイト」の上限があり、元テーブルが育つ限り
  1行固定のJSONキャッシュはいずれ必ずこの上限に抵触する。`races_cache`(2026-09-12。
  races全件)・`race_stats_cache`(2026-09-19。race_results全件のrace_id別グルーピング)の
  **2つとも同一パターンで同じ障害(該当画面が軒並み500)を起こしており、片方を1行固定→
  チャンク化で直した際にもう片方への横展開を怠ったために再発した**。新しく同種の
  キャッシュ(テーブル全件走査を避けるための事前計算)を追加する際は、`_lib/range-chunk-cache.js`
  (races.id の範囲ごとの行。1行は最大200レース分で上限に届かない)をそのまま使うこと(2026-10-08〜。
  以前の手本だった `_lib/races-cache.js` は廃止・削除済み)。「今は小さいから1行で
  十分」という判断は禁止(`races`も`race_results`も導入当初は「元々軽いテーブル」という
  前提で1行固定にされ、後から育って破綻した)。
  **さらに、キャッシュの無効化を「表を丸ごと消す」にしない**。1件の変更で全件を作り直すと、編集・取込の多い日に
  作り直しが数十回起き、2026-10-08 に D1 の1日の読み取り上限の92%に達した。races を元にするキャッシュは
  `_lib/range-chunk-cache.js`(races.id の範囲ごとの行+変わった範囲だけ消すトリガー)を使うこと。
  また **`json_each` で展開した要素も D1 の読み取り行数に数えられる**。全レース分の `json_each` を画面操作の
  たびに走らせない。
- **大きな一括処理(複数ファイルのCSV/PDFインポート、管理画面の「一括補正」
  `normalizeExistingHorseNames`/`normalizeExistingJockeyNames`等)は、対象行数分の
  rows_written/rows_readを一度に消費する**(例: `race_results`全件へのNFKC一括補正で
  約4.2万行書き込み、18ファイル分のCSV結果一括インポートで約2.4万行書き込み、
  これらが同日に重なり10万行の大半を消費した実績あり)。**同じUTC日に複数の大きな
  一括処理を重ねない**。直前に日次上限の警告メールが来ている場合や、大きな一括処理を
  行う前に不安がある場合は、事前に `wrangler d1 insights <db名> --time-period 1d
  --sort-by writes` `--sort-by reads` で当日の消費状況を確認してから実行する。
- `migration.sql` の `@STEP` を手動で `wrangler d1 execute` 適用する前に、
  `SELECT name FROM schema_migrations WHERE name='...'` で未適用であることを確認する。
  (適用済みのステップを誤って再実行すると、`CREATE INDEX IF NOT EXISTS` のような
  本来無害なはずの文でも対象テーブルの全行数分のrows_written/readを消費することが
  観測されている。)

## D1の問い合わせを足す・変えるときの必須チェック(2026-10-08〜)

2026-10-08 に、前日に入れた変更が原因で D1 の1日の読み取り上限(500万行)を超え、翌朝9時まで全画面が止まった。
原因はいずれも「読み取り行数を見積もらずに問い合わせを書いた」こと(json_each で展開した要素が行数に数えられる・
URLの文字列のIDを渡してインデックスが使われない・キャッシュを1件の変更で丸ごと作り直す)。
**問い合わせ(SQL)を新しく書く・形を変えるときは、実装と同じ作業の中で必ず次を行い、報告に結果を書く**。

1. **読み取り行数を見積もる**: 1回あたり何行読むか(テーブルの行数・インデックスで絞れる行数)と、1日に何回呼ばれうるか
   (画面を開くたび・入力のたび・取込のたび)を書き出し、掛け算で1日あたりの行数を出す。D1 は次も読み取り行数に数える:
   - `json_each` / `json_tree` で展開した要素(全レースの entries を展開すると1回で約10万行)
   - JOIN で引いた相手の表の行、インデックスの走査、`COUNT(*)` 等の集計で走査した行
   1日あたり数十万行を超えうるなら、キャッシュ(`_lib/range-chunk-cache.js`)・事前計算・使い回し(`_lib/memo-cache.js`)を検討する。
2. **インデックスが効くか確かめる**: 手元の SQLite(`node:sqlite` に `schema.sql` を流したもの)で `EXPLAIN QUERY PLAN` を見て、
   `SCAN <表>`(全件走査)になっていないこと、狙ったインデックスで `SEARCH` していることを確認する。
   **URL・JSON から来たIDは必ず数値にしてから渡す**(文字列のままだと複合インデックスが使われないことがある)。
   **手元の SQLite では本番と違う計画になることがある**(本番 D1 は統計情報を持つ)。特に `ORDER BY` の列を先頭に持つ別の
   インデックスが「並べ替えを省くため」に選ばれ、絞り込みが効かなくなる(2026-10-10: 1レース分の購入の取得が
   `ORDER BY race_date` のせいで (user_id, race_date) を選び、1行で済むところ約2,900行を読んでいた。`+race_date` で解消)。
   新しい問い合わせは、本番で `wrangler d1 execute --remote --command "<数値を埋めたSQL>"` を1回実行し、結果の
   `rows_read` が想定どおりか確かめる(EXPLAIN だけで済ませない)。
3. **画面操作のたびに走る処理で、表の全件を読まない**(入力のたびに走る検索、画面を開くたびの一覧など)。
4. **キャッシュの無効化は「変わった範囲だけ」**(上記「絶対に破ってはいけない不変条件」)。
5. 本番に出した後は、管理画面「D1の使用量(今日)」の「重い問い合わせ」で、想定どおりの行数になっているか確認する。

## 進め方

1. 要望の仕様矛盾・不足を確認 → 承認を得る
2. `docs/design/<機能>.md`(該当ファイル)を新仕様に合わせて更新(経緯記述は削らない)
3. 実装
4. 構文チェック(`node --check <file>`)と自動テスト(`node --test "tests/*.test.mjs"`。2026-11-27〜。払戻・買い目の生成・推奨馬の印。
   これらの規則を変えたらテストの期待値も直す。push のたびに `.github/workflows/ci.yml` が全ファイルの構文チェック〈`scripts/check-syntax.mjs`〉とテストを流す)。
   2026-12-19〜 `node scripts/check-imports.mjs`(functions/ の全ファイルを実際に読み込む)と `npx --yes eslint@9.39.5`(宣言していない変数等)も。
   **`node --check` では宣言していない変数・二重のエクスポートは見つからない**(2026-12-18 に結果の取り込みが HTTP 500 になった)ので、push の前に手元でも流す
5. `docs/BACKLOG.md` のタスク表を更新(完了分は `archive/documents/BACKLOG_HISTORY.md` へ要約移動)

実機(wrangler dev / 本番)での動作確認は基本ユーザー側が行う。検証状況は報告時に明示する。
