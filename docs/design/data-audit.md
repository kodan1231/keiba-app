# データ点検(2026-12-12)

過去の初期に取り込んだデータの不整合・不足を見つけて補う仕組み。夜間に数え、管理画面「取り込み」タブの「データ点検」に件数と
開催(日付×競馬場)ごとの netkeiba のレース一覧へのリンクを出す。管理者はブックマークレットの「まとめて取り込み」で取り直す。

## 点検の項目(`functions/api/_lib/data-audit.js` の `AUDIT_CHECKS`)

対象は**今日(日本時間)より前のレース**。海外(競馬場名に括弧があるもの)は除く。

| code | 内容 | 直し方 |
|---|---|---|
| no_result | 結果(着順・払戻・全着順)が何も無い | netkeiba から取り直す |
| no_full_result | 着順か払戻はあるが全着順(race_results)が無い | 同上 |
| no_payout / no_finish | 着順と払戻の片方だけ | 同上 |
| missing_jockey | 全着順に騎手が空の馬がいる(全馬) | 同上 |
| missing_time / missing_corner / missing_last3f / missing_popularity / missing_body | 完走した馬(status=finished)のタイム・通過順・上がり3F・人気・馬体重が空 | 同上 |
| missing_course / missing_condition / missing_weather | レースの芝ダ・距離 / 馬場 / 天候が無い | 同上 |
| missing_odds | 完走した馬の単勝オッズが空 | 同上(下記) |
| pending_payout | レースの払戻があるのに購入(tickets)の払戻が未確定 | 管理画面の「払戻を計算し直す」 |

- 騎手名の頭の ▲☆△★◇(減量の印)は仕様どおり残しているもので、点検の対象ではない(エイリアスで直さない)。
- **単勝オッズ・血統(馬情報)は「これから取り込む分で埋まればよい」方針**(2026-12-12 ユーザー判断)。単勝オッズは netkeiba の結果だけが持ち、
  JRA 公式の結果には無いので、JRA 公式で取り込んだ分は増え続ける。一覧は参考で、必要な開催だけ netkeiba で取り直す。
- 馬情報(horses)の不足は数えない(方針どおり今後の取り込みで埋める)。

## 数え方・保存

- レースの点検: 夜間の計算 `scripts/pace-nightly.mjs` の 2a が、もともと読んでいる races・race_results(全件)のついでに `computeRaceAudit` で数える。
  races の SELECT に `weather`・`finish_order` を足しただけで、**読む行は増えない**。2a が読まない晩(換算の比が新しい・他の保存も済み)は数えない。
  まだ一度も保存していなければ、2a の読み取りを起こす(`auditMissing`)。
  2a が読むのは換算の比を計算し直す晩(前回から新しい結果があり20時間たった回)なので、結果を取り込んだ日はだいたい1日1回数え直される。
- **毎朝 7:47(日本時間)に数え直す**(2026-12-16 ユーザー要望。D1 の1日の上限が戻る朝9時の前に、その日の最新の状況を数える)。
  `.github/workflows/pace-nightly.yml` の定時起動 `47 22 * * *`(UTC)。管理画面の「点検し直す」と同じ「点検だけの回」(`FORCE_AUDIT=1`。下記)で
  レースと購入の点検だけを数え直す。D1 は1回で約22万行読む(上限の約4〜5%)。夜間の計算の使用量による打ち切りはそのまま効く。
  GitHub の定時起動は混むと遅れる(10/20 に3〜4時間遅れた実績)ので、混み合う0分を避けて 8時より少し前にした。遅れて9時を過ぎた場合は、新しい日の上限から読む。
- 購入の点検: 「3. ランキング」(1晩1回)が読む tickets と、払戻が未確定の購入のレース(90件ずつ。SELECT に race_date・track・race_number を足した)から
  `computeTicketAudit` で数える。追加の読み取りは無い。
- 保存: `POST /api/cron/data-audit`(X-Cron-Secret)`{ part: "races" | "tickets", data: { counts, lists, race_ids? } }` → app_settings の1行(key `data_audit`)に
  部分ごとに重ねて保存(`{ v, races: {..., computed_at}, tickets: {..., computed_at} }`)。
- 1行の大きさ: 一覧は点検ごとに新しい開催から最大 `AUDIT_LIST_MAX`(400)件。各要素は `[日付, 競馬場, 地方0/1, [R...]]`。件数(races / jra / local / kaisai)は全部数える。
  手元の写しで約27KB。

## 画面(管理画面「取り込み」タブ)

- `GET /api/admin/data-audit`(管理者)→ `{ checks, audit }`。
- 点検ごとの件数の表(レース・中央・地方・開催)。「一覧」で開催の一覧(新しい順。表示を すべて/中央/地方 で切り替え)。
- 各開催に netkeiba のレース一覧へのリンク:
  - 中央 `https://race.netkeiba.com/top/race_list.html?kaisai_date=YYYYMMDD`
  - 地方 `https://nar.netkeiba.com/top/race_list.html?kaisai_date=YYYYMMDD&kaisai_id=YYYY{競馬場コード}MMDD`(コードが分からない競馬場は kaisai_id なし)
- まとめて取り込みの画面は、すでに結果があるレースのチェックを最初は外しているので、一覧の R を見て手でチェックする(画面に注記)。
- 「払戻を計算し直す」: `POST /api/admin/data-audit/recompute`。点検が控えたレース(`tickets.race_ids`。最大500)を90件ずつ読み、
  `recomputeTicketPayoutsForRaces` で購入の払戻を計算し直し、点検の購入の部分を空にする(次の晩に数え直す)。
- 取り直した結果は、次に 2a が読む晩に点検から消える。
- 「点検し直す」(2026-12-14): `POST /api/admin/pace-dispatch { job: "audit" }` が夜間の計算を手動実行する(入力 `skip_distance=true`・`force_audit=true`)。
  `FORCE_AUDIT=1` のとき、2a は skip_distance でも races・race_results を読んで点検を数え直し(換算の比の計算はしない。
  同じ読み取りのついでに出走回数トップ10・物差し・推奨馬比較も保存し直す)、「3.」は12時間を待たずにランキングと購入の点検を数え直す。
  D1 の読み取りは約27万行(1日の上限 500万行)。画面は確認のダイアログを出し、終わったら一覧を読み直す(`refreshDataAudit`)。
  **2026-12-16〜 下の「点検だけの回」に変えた**(ユーザー指摘「不足しているデータの点検だけなのになぜ計算しているのか」)。

## 点検だけの回(2026-12-16〜。ユーザー要望)

「点検し直す」と毎朝 7:47 の定時起動は、夜間の計算(`scripts/pace-nightly.mjs`)を `FORCE_AUDIT=1` で動かし、**データ点検だけを数えて終わる**。
以前(12/14〜12/16)は 2a の読み取りに乗せていたため、比率の計算待ち(12/15 は130件・約5分半)・推奨馬比較・ランキング等も一緒に計算し、
数分〜10分以上かかっていた。

- 読むのは点検に要る列だけ: races 全件(約2万行。1回1000行)→ race_results 全件(約20万行。1回5000行)→ tickets 全件(id・race_id・payout)
  → 払戻が未確定の購入のレース(90件ずつ)。計約22万行。2〜3分の見込み。
- 段: 1/3 レースを読んでいます → 2/3 全着順を読んでいます(ここでレースの点検を保存)→ 3/3 購入を読んでいます(購入の点検を保存)。
- 使用量が多い(夜間の計算の打ち切りの基準)ときは見送る(失敗にしない。日本時間8時台は判定しない)。
- **途中経過**: 段が変わったときと、読み進めるごとに5秒に1回まで、`POST /api/cron/data-audit` の `part: "progress"` で
  `{ run_id(GITHUB_RUN_ID), stage, stages, label, done(読んだ id), total(最大の id), started_at, finished }` を送り、app_settings の1行
  (key `data_audit_progress`。`saveAuditProgress`)に書く。終わったときは所要時間を `last_ms` に残す。書き込みは1回の実行で数十行。
- 画面: 「点検し直す」の待っている間、手動実行の状況(`GET /api/admin/pace-dispatch?since=…&progress=audit`。この1行を読む)から
  「点検中 2/3: 全着順を読んでいます 45%(経過 50秒・残り約1分40秒)」のように出す(`dataAuditProgressText`)。残りは前回の所要時間(`last_ms`)−経過。
  途中経過の run_id が GitHub の自分の実行の id と同じときだけ使う(前の回の途中経過を出さない)。準備中・順番待ちの間は「前回は全部で約○分」を添える。


## まとめて取り込みの選ぶ画面の「結果」の欄(2026-12-16)

レース管理画面の netkeiba まとめて取り込み(ブックマークレットでレース一覧から開く)の選ぶ画面で、登録済みのレースの「結果」の欄に、
上の点検と同じ項目の不足を出す(2026-12-16 ユーザー要望。以前は着順の有無だけで「結果あり / 結果なし」)。

- 表を開いたときに `POST /api/admin/data-audit/races` { race_ids }(最大120件)でその場で調べる。夜間の点検の結果は使わない
  (取り込み直した直後に「結果OK」へ変わるように)。規則は夜間と同じ関数(`raceAuditCodes`。中身は `computeRaceAudit` と共用)。
  開催日・海外の除外はしない(当日の結果の取り込みにも使うため)。
- 表示: 不足なし →「結果OK」(緑)。着順・払戻・全着順が何も無い →「結果なし」。それ以外 →「再取込(馬体重・天候 など)」(赤。足りない項目の短い名前)。
  確かめている間・失敗したときは今までどおり「結果あり / 結果なし」に「(確認中…)」「(不足の確認に失敗)」を添える。
- 結果を選んだときのチェックの初期値: 「結果OK」だけ外し、それ以外は入れる。
- 単勝オッズは JRA 公式の結果に無いので、JRA 公式で取り込んだレースは「再取込(単勝オッズ)」になる(点検と同じ扱い)。
- D1 の読み取り: races は主キー、race_results は一意制約 (race_id, horse_number) の索引で、表のレースの分だけ
  (本番で3レース: 6行 + 49行。1日の一覧で多くて約1,000行)。開くのは1日に数回。
