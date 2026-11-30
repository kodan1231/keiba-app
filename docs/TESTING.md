# 手動テストチェックリスト(索引)

**FIX ver1.0**

機能追加・修正のたびに、関係する項目を確認してください。このファイルは恒久的な
チェックリストです。新しい機能を追加したら、対応する `docs/testing/` のファイルに追記してください。
過去の日付単位の追記履歴は`archive/documents/pre-fix-v1.0/TESTING.md`を参照してください。

## 自動テスト(2026-11-27〜)

このファイルの手動チェックとは別に、壊れるとお金・的中の表示に直接響く規則だけは自動テストがある(`tests/`。追加のライブラリなし)。

- `tests/payout.test.mjs` … 払戻の計算。画面(`public/payout.js`)とサーバー(`_lib/ticket-payout.js`)が同じ答えになるか、同着・返還・レースの取りやめ
- `tests/combos.test.mjs` … 馬券購入画面の買い目の生成(ボックス・フォーメーション・流し・マルチの点数)
- `tests/recommend-marks.test.mjs` … 総合推奨馬の指数と ◎〇▲☆ の選び方
- `tests/ticket-csv.test.mjs` … CSV取り込み(購入履歴)の「馬／組番」の展開(BOX・フォーメーション・ながし・マルチ・着順指定のながし)、
  的中と払戻単価の分解、返還、着順・払戻のマージ(本体 `functions/api/_lib/ticket-csv.js`。2026-11-30)

手元では `node --test "tests/*.test.mjs"`、全ファイルの構文チェックは `node scripts/check-syntax.mjs`。
push のたびに GitHub Actions(`.github/workflows/ci.yml`)が両方を流し、失敗するとメールが届く(公開は止めない)。

## この索引の使い方(トークン節約)

2026-09-07に、肥大化した本ファイル(912行)を`docs/testing/`配下へ**機能単位で分割**しました。
本ファイルは各ファイルへのポインタ(索引)だけを持ちます。

- **全文を読み込まない**。下表で対象ファイルを1つ特定し、そのファイルだけを読む。
- 対応する仕様は各ファイル冒頭に `docs/design/<機能>.md` へのリンクを記載。
- 旧番号(1.7.2・4.5.0 等)は各ファイル内の見出しにそのまま残してある。

## ファイル索引

| ファイル | テスト観点(旧番号) |
|---|---|
| `docs/testing/setup.md` | 0 セットアップ |
| `docs/testing/csv-import.md` | 1 CSVインポート / 1.6 馬名・騎手のバックフィル |
| `docs/testing/race-edit.md` | 1.5 レース登録・編集 / 7・7.1 レース管理画面のレイアウト・コース種別/距離表示 |
| `docs/testing/payout.md` | 1.7〜1.7.2 払戻確定時のticket反映(PDF一括登録・枠番自動計算/枠連判定) / 4.5〜4.5.1 結果確定後の購入表示(誤表示防止・即時反映) |
| `docs/testing/entries-import.md` | 1.8 出走馬一覧PDFインポート(基本・枠番未確定時の影響・木→金更新・予想保護・競合・異体字保持) |
| `docs/testing/race-results.md` | 1.9 レース結果詳細(race_results)・レース条件詳細カラム(取込確認・incident_note編集・削除連動) |
| `docs/testing/prediction.md` | 2 予想印・出走馬表示 / 2.0.1 馬メモの有無 / 2.1 購入馬券欄の開閉 / 2.5 予想登録画面レイアウト / 3 馬メモ |
| `docs/testing/buy.md` | 4 馬券購入(組み合わせ生成) / 4.2 2頭軸UI / 4.4「購入済み」表示 / 4.6 レース選択画面UI改修(タブ・コース情報・メモマーク) |
| `docs/testing/stats.md` | 5 集計(stats) / 6 マイグレーション整合性 |
| `docs/testing/screens.md` | 0.1 トップページ表示・「今日」ボタン / 0.2 カレンダーUI / 9・9.1 全画面共通・モバイルヘッダー / 8・8.1 購入履歴カレンダー・モバイルレースカード / 11 モーダル共通挙動 |
| `docs/testing/multiuser.md` | 10 複数ユーザー対応(ログイン・データ分離・管理者権限・未登録レース・ユーザー一覧・既存データ移行) |
| `docs/testing/jockey-aliases.md` | 12 騎手名エイリアス管理(セットアップ・登録/削除・自動正規化・一括補正・見習い減量記号) |
| `docs/testing/graded-race-search.md` | 13 データ検索「重賞検索」タブ(重賞の選択・今年の出走馬・出走馬詳細・過去10年・管理画面の開催月日) |
| `docs/testing/jockey-search.md` | 14 データ検索「騎手検索」タブ(候補の絞り込み・通算/年度別/コース別成績・名寄せ) |
| `docs/testing/umabashira-paste.md` | 15 netkeiba馬柱テキストの貼り付け取り込み(読み取り・確認画面・不一致の選択・エイリアス登録・出走馬表への反映) |
| `docs/testing/netkeiba-bookmarklet.md` | 16 netkeibaページのブックマークレット取り込み(受け取り・馬柱・結果・騎手の略称) |

アプリ概要は`README.md`、仕様の詳細は`docs/DESIGN.md`(索引)→`docs/design/<機能>.md`、
より詳しい索引は`docs/INDEX.md`を参照。
