import {
  requireAdmin,
  mergeEntriesByHorseName,
  recomputeTicketPayoutsForRace,
  loadJockeyAliasMap,
  applyJockeyAliasMap,
  loadHorseAliasMap,
  applyHorseAliasMap,
  readJsonBody,
  jsonError,
  raceBaseNameOf,
  applyImportedTrainerNames,
  enqueuePaceRecompute,
  changedPairs,
  runBatchInChunks,
  raceCourseTypeOf,
  courseTypeToUpdate,
  classFlagsToSave,
  prizeOf,
} from "../_shared.js";

// 出走馬一覧PDF(枠番・馬番なし/あり 共通)からの一括登録・更新。管理者専用。
// 詳細な設計方針は docs/design/entries-import.md「出走馬一覧PDFインポート」参照。
//
// 重要: 既存レースがある場合、レース行(races.id)は絶対に削除・再作成しない。
// DELETE→INSERTしてしまうと、prediction_marks/prediction_notesがON DELETE CASCADEで
// 一緒に消えてしまうため、既存レースは常にUPDATEで対応する。
//
// 2026-08-30: レースごとに逐次await(SELECT/INSERT/UPDATE/バックフィル等)していた
// 実装を、Cloudflare Pages Functionsの1リクエストあたりのサブリクエスト数上限
// (無料プランは50)に抵触して「一括登録に失敗しました」となる不具合が報告されたため、
// 「1回のSELECTでまとめて取得→メモリ上で判定→db.batch()でまとめて書き込む」方式へ
// 書き直した。functions/api/ticket-imports/index.js(CSVインポート)で既に採用している
// パターンを踏襲している。レース件数が増えても、このAPI呼び出し全体のクエリ回数は
// ほぼ一定(十数回程度)に収まる。業務ロジック(馬名マージ・競合検出・騎手名エイリアス
// 正規化・CSV未登録データの紐付け・馬名バックフィル・払戻保険再計算)自体は変更していない。

function normalizeHorseName(v) {
  return String(v ?? "").replace(/[\u3000\s]+/g, " ").trim();
}

// 取消・除外の馬の報告用。既に出走馬表(entries)に同名の馬が残っている場合は
// in_entries=true(自動では取り除かない。購入済みの馬券・予想印が参照しているため)。
function scratchedReport(scratched, entries) {
  const names = new Set((entries || []).map((e) => normalizeHorseName(e.horse_name)));
  return scratched.map((x) => ({ ...x, in_entries: names.has(x.horse_name) }));
}

export async function onRequestPost(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;

  const { request, env } = context;
  const db = env.DB;

  const { data: body, error } = await readJsonBody(request);
  if (error) return error;

  const races = Array.isArray(body?.races) ? body.races : [];
  if (!races.length) {
    return jsonError("インポート対象のレースがありません", 400);
  }

  const aliasMap = await loadJockeyAliasMap(db);
  const horseAliasMap = await loadHorseAliasMap(db);

  const results = [];
  const items = [];

  for (const item of races) {
    const raceDate = item?.race_date;
    const track = item?.track;
    const raceNumber = Number(item?.race_number);
    const key = `${raceDate} ${track} ${raceNumber}R`;

    if (!raceDate || !track || !raceNumber || !Array.isArray(item?.entries) || item.entries.length === 0) {
      results.push({ status: "invalid", key, message: "開催日・競馬場・レース番号・出走馬情報が不足しています" });
      continue;
    }

    const incomingEntries = item.entries
      .filter((e) => normalizeHorseName(e?.horse_name)) // 念のための防御(空馬名は登録しない)
      .map((e) => ({
        horse_name: applyHorseAliasMap(horseAliasMap, e.horse_name),
        waku_number: e.waku_number ?? null,
        horse_number: e.horse_number ?? null,
        jockey: e.jockey ? applyJockeyAliasMap(aliasMap, e.jockey) : null,
        sex_age: e.sex_age || null,
        weight_carried: e.weight_carried ?? null,
        // trainer(調教師)はraces.entriesには保存しない(mergeEntriesByHorseNameが
        // 保存対象フィールドをホワイトリストしているため、渡しても無視される)。
        // ここではhorsesマスタへの反映(下記6)用に一時的に持ち回るだけ。
        trainer: e.trainer || null,
      }));

    items.push({
      raceDate,
      track,
      raceNumber,
      key,
      incomingEntries,
      // 取消・除外の馬(出走馬には含めない)。枠番計算の頭数にだけ数える。
      scratched: (Array.isArray(item.scratched_horses) ? item.scratched_horses : [])
        .map((x) => ({ label: String(x?.label || "取消"), horse_name: normalizeHorseName(x?.horse_name), horse_number: x?.horse_number ?? null }))
        .filter((x) => x.horse_name),
      race_name: item.race_name || null,
      race_base_name: raceBaseNameOf(item.race_name),
      course_type: raceCourseTypeOf(item.course_type, item), // 障害レースは「障害」(2026-10-22。JRA公式は障害を「芝」と書く)
      distance: item.distance ? Number(item.distance) : null,
      weight_type: item.weight_type || null,
      class_flags: item.class_flags || null,
      prize_1st: prizeOf(item.prize_1st), // 1着の本賞金(万円。2026-12-15)
      course_direction: item.course_direction || null,
      // 発走時刻("HH:MM")。出走馬一覧PDFには無く、JRA公式の出走馬一覧ページ(ブックマークレット。2026-10-10〜)から入る
      post_time: /^\d{2}:\d{2}$/.test(String(item.post_time || "")) ? item.post_time : null,
    });
  }

  if (!items.length) {
    return Response.json({ ok: true, results });
  }

  // 1) 既存レースをまとめて取得する。race_date の IN 句で絞り込み、track/race_number は
  //    メモリ上で照合する(1レースごとに個別SELECTするより大幅にクエリ回数を削減できる。
  //    同一開催日のPDF一括インポートでは全レースが同じrace_dateのため、実質1回で済む)。
  const uniqueDates = [...new Set(items.map((x) => x.raceDate))];
  const datePlaceholders = uniqueDates.map(() => "?").join(",");
  const { results: existingRaceRows } = await db
    .prepare(`SELECT * FROM races WHERE race_date IN (${datePlaceholders})`)
    .bind(...uniqueDates)
    .all();
  const existingByKey = new Map(
    (existingRaceRows || []).map((r) => [`${r.race_date}__${r.track}__${r.race_number}`, r])
  );

  const toInsert = [];
  const toUpdate = [];

  for (const it of items) {
    const rk = `${it.raceDate}__${it.track}__${it.raceNumber}`;
    const existing = existingByKey.get(rk);
    if (!existing) {
      const { entries } = mergeEntriesByHorseName([], it.incomingEntries, it.scratched.map((x) => x.horse_name), { authoritative: true });
      toInsert.push({ ...it, entries });
    } else {
      let currentEntries = [];
      try {
        currentEntries = JSON.parse(existing.entries || "[]");
      } catch {
        currentEntries = [];
      }
      const { entries: mergedEntries, conflicts, removed } = mergeEntriesByHorseName(currentEntries, it.incomingEntries, it.scratched.map((x) => x.horse_name), {
        authoritative: true,
        // JRA公式の出走馬一覧は枠順確定前(馬番なし)でも出走が決まった馬の一覧。無い馬番未確定の馬(特別登録の除外・回避)を消す(2026-11-19)
        fullField: body.source === "jra",
        cancelledNames: it.scratched.filter((x) => x.label === "取消").map((x) => x.horse_name), // 出走取消の印(2026-10-15)
      });
      toUpdate.push({ ...it, existing, mergedEntries, conflicts, removed });
    }
  }

  // 2) 新規レースをまとめてINSERTする(db.batch()で1回のラウンドトリップにまとめる)。
  if (toInsert.length) {
    const stmts = toInsert.map((it) =>
      db
        .prepare(
          `INSERT INTO races (race_date, track, race_number, race_name, race_base_name, course_type, distance,
            weight_type, class_flags, course_direction, post_time, entries, prize_1st)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          it.raceDate,
          it.track,
          it.raceNumber,
          it.race_name,
          it.race_base_name,
          it.course_type,
          it.distance,
          it.weight_type,
          it.class_flags,
          it.course_direction,
          it.post_time,
          JSON.stringify(it.entries),
          it.prize_1st
        )
    );
    const batchResults = await db.batch(stmts);
    batchResults.forEach((res, i) => {
      const id = res.meta.last_row_id;
      toInsert[i].id = id;
      results.push({ status: "created", id, key: toInsert[i].key, conflicts: [], scratched: scratchedReport(toInsert[i].scratched, toInsert[i].entries) });
    });
  }

  // 3) 既存レースをまとめてUPDATEする。
  // 2026-10-16: 今の行と値が違う列だけを更新し、何も変わらないレースは更新しない(_lib/http.js の changedPairs)。
  // 同じ出走馬一覧の取り込み直しでも races の更新が起きると、レース一覧・集計用・馬名ごとのレース数のキャッシュの範囲が消えて
  // 作り直し(数千〜数万行の読み取り)になっていたため
  if (toUpdate.length) {
    const stmts = [];
    for (const it of toUpdate) {
      const pairs = [["entries", JSON.stringify(it.mergedEntries)]];
      const fromJra = body.source === "jra";
      // レース名・コース・距離・重量種別・条件・コースの向き: JRA公式(body.source === "jra"。PCのブックマークレット・スマホのスクリプト)の
      // 取り込みは値が違えば上書きし、それ以外(netkeiba)は今の値が空のときだけ埋める(2026-10-16。ユーザー確認済み。以前はどれも空のときだけで、
      // 最初に間違った値が入ると JRA公式を取り込んでも直らなかった)。手で直した値も JRA公式の取り込みで公式の値に戻る
      const takeRaceInfo = (col, v) => v && (fromJra || !it.existing[col]);
      if (takeRaceInfo("race_name", it.race_name)) pairs.push(["race_name", it.race_name], ["race_base_name", it.race_base_name]);
      // 芝ダ障: 障害レースなのに障害以外で保存されている行は、取り込み元によらず障害に直す(2026-10-22)
      const courseType = courseTypeToUpdate(it.course_type,
        { race_name: it.race_name || it.existing.race_name, class_flags: it.class_flags || it.existing.class_flags },
        it.existing, (v) => takeRaceInfo("course_type", v));
      if (courseType) pairs.push(["course_type", courseType]);
      if (takeRaceInfo("distance", it.distance)) pairs.push(["distance", it.distance]);
      if (takeRaceInfo("weight_type", it.weight_type)) pairs.push(["weight_type", it.weight_type]);
      // 条件: グレード(G1〜G3・リステッド。2026-12-15)は netkeiba の取り込みでも足し、JRA公式の取り込みでグレードの無い値が来ても残す
      const flagsToSave = classFlagsToSave(it.existing.class_flags, it.class_flags, fromJra);
      if (flagsToSave) pairs.push(["class_flags", flagsToSave]);
      if (it.prize_1st != null) pairs.push(["prize_1st", it.prize_1st]); // 賞金は取り込み元によらず値があれば書く(2026-12-15)
      if (takeRaceInfo("course_direction", it.course_direction)) pairs.push(["course_direction", it.course_direction]);
      // 発走時刻は公式ページの値を正とする(繰り下げ等で変わることがあるため、違えば置き換える。2026-10-10)
      if (it.post_time) pairs.push(["post_time", it.post_time]);
      const changed = changedPairs(it.existing, pairs);
      it.changed = changed.length > 0;
      if (!changed.length) continue;
      stmts.push(db.prepare(`UPDATE races SET ${changed.map(([c]) => `${c} = ?`).join(", ")} WHERE id = ?`).bind(...changed.map(([, v]) => v), it.existing.id));
    }
    if (stmts.length) await runBatchInChunks(db, stmts);
    toUpdate.forEach((it) => {
      it.id = it.existing.id;
      results.push({ status: it.changed ? "updated" : "unchanged", id: it.existing.id, key: it.key, conflicts: it.conflicts, scratched: scratchedReport(it.scratched, it.mergedEntries), removed: it.removed || [] });
    });
  }

  const allProcessed = [...toInsert, ...toUpdate];

  // 4) 未登録レースへのCSV取込データの紐付け(linkUnregisteredImportsToRace相当)を
  //    まとめて行う。対象のrace_dateにマッチする未紐付けの imported_ticket_groups を
  //    1回のSELECTでまとめて取得し、race_date/track/race_numberが一致するものだけを
  //    メモリ上で振り分けたうえで、まとめてUPDATEする。
  {
    const { results: pendingGroups } = await db
      .prepare(
        `SELECT id, race_date, track, race_number FROM imported_ticket_groups
         WHERE race_id IS NULL AND race_date IN (${datePlaceholders})`
      )
      .bind(...uniqueDates)
      .all();

    const raceIdByKey = new Map(allProcessed.map((it) => [`${it.raceDate}__${it.track}__${it.raceNumber}`, it.id]));
    const groupIdsByRaceId = new Map();
    for (const g of pendingGroups || []) {
      const rid = raceIdByKey.get(`${g.race_date}__${g.track}__${Number(g.race_number)}`);
      if (!rid) continue;
      if (!groupIdsByRaceId.has(rid)) groupIdsByRaceId.set(rid, []);
      groupIdsByRaceId.get(rid).push(g.id);
    }

    if (groupIdsByRaceId.size) {
      const stmts = [];
      for (const [rid, groupIds] of groupIdsByRaceId) {
        const placeholders = groupIds.map(() => "?").join(",");
        stmts.push(
          db.prepare(`UPDATE imported_ticket_groups SET race_id = ? WHERE id IN (${placeholders})`).bind(rid, ...groupIds)
        );
        stmts.push(
          db.prepare(`UPDATE imported_ticket_items SET race_id = ? WHERE group_id IN (${placeholders})`).bind(rid, ...groupIds)
        );
      }
      if (stmts.length) await db.batch(stmts);
    }
  }

  // 5) 馬名・騎手のバックフィル(backfillHorseNamesForRace相当)をまとめて行う。
  //    horse_numberが確定した馬を1頭以上含むレースだけを対象にする。
  const raceIdsNeedingBackfill = allProcessed
    .filter((it) => (it.entries || it.mergedEntries || []).some((e) => e.horse_number !== null && e.horse_number !== undefined))
    .map((it) => it.id);

  if (raceIdsNeedingBackfill.length) {
    const nameByRaceId = new Map(); // raceId -> Map(horseNumber -> {horse_name, jockey})
    for (const it of allProcessed) {
      const entries = it.entries || it.mergedEntries || [];
      const m = new Map();
      for (const e of entries) {
        const hn = Number(e.horse_number);
        if (!Number.isInteger(hn)) continue;
        const horse_name = e.horse_name ? String(e.horse_name).trim() : "";
        const jockey = e.jockey ? String(e.jockey).trim() : "";
        if (!horse_name && !jockey) continue;
        m.set(hn, { horse_name: horse_name || null, jockey: jockey || null });
      }
      if (m.size) nameByRaceId.set(it.id, m);
    }

    const idPlaceholders = raceIdsNeedingBackfill.map(() => "?").join(",");
    for (const table of ["imported_ticket_items", "tickets"]) {
      const { results: rows } = await db
        .prepare(`SELECT id, race_id, selections FROM ${table} WHERE race_id IN (${idPlaceholders})`)
        .bind(...raceIdsNeedingBackfill)
        .all();

      const stmts = [];
      for (const row of rows || []) {
        const nameMap = nameByRaceId.get(row.race_id);
        if (!nameMap) continue;
        let selections;
        try {
          selections = JSON.parse(row.selections || "[]");
        } catch {
          continue;
        }
        if (!Array.isArray(selections) || !selections.length) continue;

        let changed = false;
        const next = selections.map((s) => {
          const info = nameMap.get(Number(s?.horse_number));
          if (!info) return s;
          const merged = { ...s };
          if (info.horse_name && merged.horse_name !== info.horse_name) {
            merged.horse_name = info.horse_name;
            changed = true;
          }
          if (info.jockey && merged.jockey !== info.jockey) {
            merged.jockey = info.jockey;
            changed = true;
          }
          return merged;
        });

        if (changed) {
          stmts.push(db.prepare(`UPDATE ${table} SET selections = ? WHERE id = ?`).bind(JSON.stringify(next), row.id));
        }
      }
      if (stmts.length) await db.batch(stmts);
    }
  }

  // 6) 払戻の保険再計算(recomputeTicketPayoutsForRace)は、既に着順または払戻が
  //    確定済みだった既存レース(通常の木・金の出走馬インポートではほぼ発生しない)
  //    だけを対象にする。新規作成したレースは、この時点でticketsが存在しえないため
  //    (linkUnregisteredImportsToRaceが紐付けるのはimported_ticket_groups/itemsのみで、
  //    通常購入のticketsテーブルはこの経路では紐付かない)呼び出し自体を省略している。
  const settledExisting = toUpdate.filter((it) => it.existing.finish_order || it.existing.payouts);
  for (const it of settledExisting) {
    const finishOrder = it.existing.finish_order ? JSON.parse(it.existing.finish_order) : null;
    const payoutsObj = it.existing.payouts ? JSON.parse(it.existing.payouts) : null;
    await recomputeTicketPayoutsForRace(db, it.id, finishOrder, payoutsObj, it.mergedEntries);
  }

  // 7) 馬情報マスタ(horses)の調教師欄への反映(best-effort。docs/design/data-search.md
  //    「馬情報検索タブ」参照)。既にhorses行がある馬だけを対象にする(内部でIN句を
  //    チャンク分割している)。
  await applyImportedTrainerNames(db, items.flatMap((it) => it.incomingEntries));

  // 8) 馬番が確定したレースのコース・重賞を、総合推奨馬の比率の計算待ちに積む(2026-10-14。best-effort。
  //    毎晩3時の定時実行が計算する。_lib/pace-queue.js・docs/design/screens.md「比率の計算(夜間・今すぐ計算)」)
  await enqueuePaceRecompute(db, [
    ...toInsert.map((it) => ({ id: it.id, track: it.track, course_type: it.course_type, distance: it.distance, race_name: it.race_name, class_flags: it.class_flags, entries: it.entries })),
    ...toUpdate.map((it) => {
      // 保存した値と同じ選び方(JRA公式は取り込んだ値を優先。2026-10-16)
      const pick = (col) => (body.source === "jra" && it[col]) || it.existing[col] || it[col];
      return {
        id: it.existing.id, track: it.existing.track,
        course_type: raceCourseTypeOf(pick("course_type"), { race_name: pick("race_name"), class_flags: pick("class_flags") }), distance: pick("distance"),
        race_name: pick("race_name"), class_flags: pick("class_flags"), entries: it.mergedEntries,
      };
    }),
  ]);

  return Response.json({ ok: true, results });
}