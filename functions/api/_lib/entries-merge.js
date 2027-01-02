// races.entries(出走馬情報)のマージ・バックフィル・CSV未登録データの紐付けに関するヘルパー。
// 2026-09-01: functions/api/_shared.js から分割(リファクタリング。詳細は_lib/auth.js冒頭の注記参照)。

// 出走馬表の馬番の重複(2026-11-13): レース管理画面の出走馬表の保存(POST /api/races・PUT /api/races/:id)で、
// 同じ馬番が2頭以上にあれば保存せずにエラーにする。馬番未確定(null・空)の馬は見ない。取り込み(entries-import 等)は対象外。
// 戻り値: エラーの文言(重複なしなら null)。画面側(public/races-entries-modal.js)にも同じ確認がある
export function duplicateHorseNumberError(entries) {
  const byNumber = new Map();
  for (const e of Array.isArray(entries) ? entries : []) {
    const n = Number(e && e.horse_number);
    if (!e || e.horse_number == null || e.horse_number === "" || !Number.isInteger(n)) continue;
    if (!byNumber.has(n)) byNumber.set(n, []);
    byNumber.get(n).push(String(e.horse_name || "").trim() || "(馬名なし)");
  }
  const dups = [...byNumber.entries()].filter(([, names]) => names.length > 1).sort((a, b) => a[0] - b[0]);
  if (!dups.length) return null;
  return `馬番が重複しています: ${dups.map(([n, names]) => `${n}番(${names.join("・")})`).join("、")}`;
}

// レースが未登録の間にインポートされた imported_ticket_groups / imported_ticket_items は
// race_id が NULL のまま保存されている。管理者がそのレースを登録(または編集)したタイミングで、
// 日付・競馬場・レース番号が一致する未紐付けデータを探してレースに紐付ける。
export async function linkUnregisteredImportsToRace(db, raceId, raceDate, track, raceNumber) {
  if (!db || !raceId || !raceDate || !track || !raceNumber) return { linkedGroups: 0 };
  const { results: groups } = await db.prepare(
    `SELECT id FROM imported_ticket_groups WHERE race_id IS NULL AND race_date = ? AND track = ? AND race_number = ?`
  ).bind(raceDate, track, raceNumber).all();
  if (!groups || !groups.length) return { linkedGroups: 0 };
  const groupIds = groups.map((g) => g.id);
  const placeholders = groupIds.map(() => "?").join(",");
  await db.batch([
    db.prepare(`UPDATE imported_ticket_groups SET race_id = ? WHERE id IN (${placeholders})`).bind(raceId, ...groupIds),
    db.prepare(`UPDATE imported_ticket_items SET race_id = ? WHERE group_id IN (${placeholders})`).bind(raceId, ...groupIds),
  ]);
  return { linkedGroups: groupIds.length };
}

// CSVインポート時点では馬名・騎手が分からず、購入履歴(imported_ticket_items / tickets)の
// selections には馬番だけが入っている場合がある。レース管理画面で出走馬表(馬名・騎手)を
// 登録・更新したタイミングで、同じレース・馬番を参照している購入履歴の selections に
// 馬名・騎手を書き戻す(バックフィルする)。
//
// 対象は race_id で紐付く imported_ticket_items と tickets のみ。
// (レース登録より前にインポートされ、まだ race_id と紐付いていない旧形式の
//  imported_tickets 生データは対象外。CSV再取込で自然に解消される想定)
export async function backfillHorseNamesForRace(db, raceId, entries) {
  if (!db || !raceId || !Array.isArray(entries) || entries.length === 0) return { updated: 0 };

  const nameByNumber = new Map();
  for (const e of entries) {
    const horseNumber = Number(e?.horse_number);
    if (!Number.isInteger(horseNumber)) continue;
    const horse_name = e?.horse_name ? String(e.horse_name).trim() : "";
    const jockey = e?.jockey ? String(e.jockey).trim() : "";
    if (!horse_name && !jockey) continue;
    nameByNumber.set(horseNumber, { horse_name: horse_name || null, jockey: jockey || null });
  }
  if (nameByNumber.size === 0) return { updated: 0 };

  let updated = 0;
  for (const table of ["imported_ticket_items", "tickets"]) {
    const { results } = await db.prepare(`SELECT id, bet_type, selections FROM ${table} WHERE race_id = ?`).bind(raceId).all();
    const statements = [];
    for (const row of results || []) {
      // 枠連は selections の horse_number に枠番が入っている(馬番ではない)ため、
      // 馬番として馬名・騎手を引くと別の馬の名前を書き込んでしまう。対象外にする。
      if (row.bet_type === "wakuren") continue;
      let selections;
      try {
        selections = JSON.parse(row.selections || "[]");
      } catch {
        continue;
      }
      if (!Array.isArray(selections) || selections.length === 0) continue;

      let changed = false;
      const next = selections.map((s) => {
        const info = nameByNumber.get(Number(s?.horse_number));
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
        statements.push(db.prepare(`UPDATE ${table} SET selections = ? WHERE id = ?`).bind(JSON.stringify(next), row.id));
        updated++;
      }
    }
    if (statements.length) await db.batch(statements);
  }

  return { updated };
}

// ---- 出走馬情報(entries)の共通マージロジック ----
// 出走馬一覧PDFインポート(entries-import.js)・JRAレース結果PDFインポート(results-import.js)の
// 両方から呼び出す共通ヘルパー。馬名(horse_name)をキーに1頭ずつマージする。
// 詳細仕様は docs/design/import-flow.md「出走馬情報(entries)のマージルールは共通」参照。
//
// マージルール:
//   - 新しい馬名 → entries に追加
//   - 既存の馬名で、取込側の waku_number/horse_number が null → 何もしない
//     (未確定情報で既存の確定情報を誤って消さない)
//   - 既存の馬名で、取込側が値あり・既存が null → 更新(未確定→確定の一方向更新)
//   - 既存の馬名に既に確定済みの値があり、取込側が異なる値(waku_number/horse_numberのみ対象)
//     → 自動上書きしない。「競合」として報告するのみ
//   - sex_age(性齢)・weight_carried(負担重量)は競合の概念を設けず、取込側に値があれば
//     無条件で上書きする(レース確定に伴い変わりうる値のため)
//   - jockey(騎手名)も競合の概念を設けず、取込側に値があれば無条件で上書きする
//     (騎手変更の可能性を考慮するため)。見習い減量記号(☆▲△★◇)は先頭に残したまま保存する。
//     呼び出し元(entries-import.js/results-import.js)が、この関数に渡す前に jockey名を
//     jockey_aliases テーブルで正規化する(applyJockeyAliasMap)。この関数自体は正規化を
//     行わず、渡された値をそのまま使う(責務を分離するため)。
//
// マージ前に、既存entries側の馬名が空の項目を除去してからマージする(空行が
// どの馬とも一致せず残り続けるのを防ぐため)。
//
// 戻り値: { entries: マージ後の配列(馬番順。未確定間は馬名順にソート済み), conflicts: [...] }
function normalizeHorseNameForMerge(v) {
  return String(v ?? "").replace(/[\u3000\s]+/g, " ").trim();
}

// 馬番から枠番を計算する。JRAでは馬番の抽選後、出走頭数に応じて機械的に枠番が割り当てられる
// (枠自体は抽選対象ではなく頭数から一意に決まる)ため、馬番が確定していれば枠番も確定させて
// よい。races-entries-modal.js の defaultWakuNumber() と同じアルゴリズム。
// 8頭以下は1頭1枠(馬番=枠番)、9頭以上は余りを大きい枠番(7・8枠)側から順に1頭ずつ多く割り振る。
//
// 2026-09-08修正: 以前は8頭以下でも下のループを回していたが、horseCount<=7 のとき
// base=Math.floor(horseCount/8)=0 になり、若い枠から順に「0頭」が割り当たって枠番が
// 全体的に後ろへずれる不具合があった(例: 5頭立てで馬番1が枠4になる)。8頭以下は
// 例外なく「枠番=馬番」なので早期リターンする。
function computeWakuNumberFromHorseNumber(horseNumber, horseCount) {
  if (horseCount <= 8) return horseNumber;
  const base = Math.floor(horseCount / 8);
  const remainder = horseCount % 8;
  let n = horseNumber;
  for (let waku = 1; waku <= 8; waku++) {
    const size = waku > (8 - remainder) ? base + 1 : base;
    if (n <= size) return waku;
    n -= size;
  }
  return 8;
}

// scratchedNames(省略可): 出走馬一覧PDFで取消・除外と印字されていた馬の馬名。これらは
// entriesに含めないが、JRAは取消・除外の後も枠番を割り当て直さないため、枠番の自動計算では
// 頭数に数える(2026-09-27。含めないと、取消馬の後ろの馬の枠番が全てずれる)。
// 既にentriesに同名の馬がいる場合は二重に数えない。
//
// 既存entriesの整理(戻り値のremoved。2026-09-27):
//   - 馬名が「取消 ◯◯」「除外 ◯◯」の項目 … 取消馬の行を通常の馬として解析していた旧バグで
//     作られた壊れた項目。常に取り除く
//   - scratchedNamesと同名で馬番が未確定(null)の項目 … 枠番・馬番の確定前に取り込んだ馬が
//     その後に取消・除外になった場合。取消馬にはPDF上も馬番が付かないため永久にnullのまま
//     残り、馬番未確定の馬が1頭でもいるとレース全体が「枠番・馬番未確定(購入不可)」に
//     なってしまう。馬番がある項目は購入済み馬券・予想印が参照しうるため残す
//
// opts.authoritative(出走馬一覧PDFインポートのみtrueで呼ぶ。2026-09-27追加):
//   取込側の全馬に馬番があれば「馬番確定後の完全な出走馬一覧」として扱い、
//   - 取込側に無い馬名で馬番が未確定(null)の既存項目を取り除く。馬番確定前に取り込んだ後、
//     枠順確定までに除外になった馬はPDFから消える(取消の行も出ない)ため、残っていると
//     頭数が実際より多くなって枠番がずれ、馬番未確定の馬が残ってレース全体が購入不可になる
//   - 枠番を「馬番と頭数からの自動計算値」で振り直す(既存値も上書き)。枠番は馬番確定時の
//     頭数から機械的に決まるため、上記のような頭数の誤りで保存された誤った枠番もここで直る
//   結果PDFインポート(results-import.js)は取消馬の情報を渡さず頭数が不正確になるため
//   このオプションを使わない
//
// opts.fullField(2026-11-19追加。JRA公式の出走馬一覧〈body.source === "jra"〉の取り込みで true):
//   取込側に馬番が無くても(枠順確定前の出馬表)、出走が決まった馬の完全な一覧として扱い、取込側に無い馬名で馬番が未確定の
//   既存項目を取り除く(特別登録を手で入れた後、出走しない〈除外・回避〉馬が残っていた。2026-11-21 福島記念。ユーザー指摘)。
//   枠番の振り直しは今までどおり全馬に馬番があるときだけ(authoritative)
// opts.cancelledNames(2026-10-15追加。出走馬一覧PDFで「取消」と印字されていた馬の馬名。除外は含めない):
//   既存の entries に同名で**馬番がある**項目があれば、出走取消の印 scratched: true を付ける
//   (馬番確定後・レース前の取消。docs/design/entries-import.md「出走取消の印」)。印は外さない(手で外す)
// opts.resultNames(2027-01-02追加。結果の取り込みだけが渡す。全着順にいる馬名の配列):
//   既存の馬のうち、取込側の出走馬にも全着順にもいない馬で、**馬番が取込側の別の馬と重なる**ものを取り除く(removed に入る)。
//   隣のレースの出走馬を間違って入れた・馬名の誤字のあとに結果を取り込むと、馬名が違うため古い馬が残り、同じ馬番が2頭になっていた
//   (8/2 札幌12R・船橋12R、8/17 大井1R)。馬番が重ならない馬は、取消の馬かもしれないので残す
export function mergeEntriesByHorseName(existingEntries, incomingEntries, scratchedNames = [], opts = {}) {
  const scratchedSet = new Set(
    (Array.isArray(scratchedNames) ? scratchedNames : []).map(normalizeHorseNameForMerge).filter(Boolean)
  );
  const incomingList = Array.isArray(incomingEntries) ? incomingEntries : [];
  const authoritative =
    !!opts.authoritative && incomingList.length > 0 && incomingList.every((e) => Number.isInteger(e?.horse_number));
  const incomingNames = new Set(incomingList.map((e) => normalizeHorseNameForMerge(e?.horse_name)).filter(Boolean));
  // 一覧に無い馬番未確定の馬を消すか: 馬番の付いた完全な一覧(authoritative)か、JRA公式の出走馬一覧(fullField。馬番が無くてもよい)
  const dropMissing = authoritative || (!!opts.fullField && incomingNames.size > 0);
  const removed = [];
  const resultNames = new Set((Array.isArray(opts.resultNames) ? opts.resultNames : []).map(normalizeHorseNameForMerge).filter(Boolean));
  const incomingNumbers = new Set(incomingList.filter((e) => normalizeHorseNameForMerge(e?.horse_name)).map((e) => e.horse_number).filter(Number.isInteger));
  const cleanedExisting = (Array.isArray(existingEntries) ? existingEntries : [])
    .filter((e) => normalizeHorseNameForMerge(e?.horse_name))
    .filter((e) => {
      const name = normalizeHorseNameForMerge(e.horse_name);
      const unnumbered = !Number.isInteger(e.horse_number);
      const garbage = /^(取消|除外)\s/.test(name);
      const scratchedUnnumbered = scratchedSet.has(name) && unnumbered;
      const droppedUnnumbered = dropMissing && unnumbered && !incomingNames.has(name);
      const replacedByResult = resultNames.size > 0 && incomingNumbers.has(e.horse_number) && !incomingNames.has(name) && !resultNames.has(name);
      if (garbage || scratchedUnnumbered || droppedUnnumbered || replacedByResult) { removed.push(e.horse_name); return false; }
      return true;
    });
  const merged = cleanedExisting.map((e) => ({ ...e }));
  const byName = new Map(merged.map((e, i) => [normalizeHorseNameForMerge(e.horse_name), i]));
  for (const raw of (Array.isArray(opts.cancelledNames) ? opts.cancelledNames : [])) {
    const idx = byName.get(normalizeHorseNameForMerge(raw));
    if (idx !== undefined && Number.isInteger(merged[idx].horse_number)) merged[idx].scratched = true;
  }
  const conflicts = [];

  for (const incoming of (Array.isArray(incomingEntries) ? incomingEntries : [])) {
    const name = normalizeHorseNameForMerge(incoming?.horse_name);
    if (!name) continue;
    const idx = byName.get(name);

    if (idx === undefined) {
      merged.push({
        horse_name: incoming.horse_name,
        waku_number: incoming.waku_number ?? null,
        horse_number: incoming.horse_number ?? null,
        jockey: incoming.jockey || null,
        sex_age: incoming.sex_age || null,
        weight_carried: incoming.weight_carried ?? null,
      });
      byName.set(name, merged.length - 1);
      continue;
    }

    const existing = merged[idx];

    for (const field of ["waku_number", "horse_number"]) {
      const incomingVal = incoming[field];
      if (incomingVal === null || incomingVal === undefined) continue; // 未確定情報では既存値を消さない
      const existingVal = existing[field];
      if (existingVal === null || existingVal === undefined) {
        existing[field] = incomingVal; // 未確定→確定 の更新
      } else if (existingVal !== incomingVal) {
        conflicts.push({ horse_name: incoming.horse_name, field, existing: existingVal, incoming: incomingVal });
      }
    }

    // sex_age・weight_carried は競合検出の対象外。取込側に値があれば無条件で上書きする。
    if (incoming.sex_age) existing.sex_age = incoming.sex_age;
    if (incoming.weight_carried !== null && incoming.weight_carried !== undefined) {
      existing.weight_carried = incoming.weight_carried;
    }
    // jockey も競合の概念を設けず、取込側に値があれば無条件で上書きする。
    if (incoming.jockey) existing.jockey = incoming.jockey;
  }

  // 馬番が確定している馬は、枠番も自動計算して確定値として埋める(PDFからは枠番をテキスト
  // 抽出できず常にnullで来るため、ここで計算しない限り永久にnullのまま残ってしまう)。
  // 頭数は entries 配列全体の件数を使う(races-entries-modal.js の出走馬表編集画面が
  // 採用しているのと同じ基準)。既に枠番が入っている馬(手動入力等で確定済み)は原則
  // 上書きしないが、「馬番が1〜Nの連番で揃った8頭以下の出走馬表」に限っては枠番=馬番で
  // 一意に決まる(選択の余地が無い)ため、旧アルゴリズムのバグで誤って保存された確定値も
  // ここで補正する(2026-09-08)。
  const scratchedNotInEntries = new Set(
    (Array.isArray(scratchedNames) ? scratchedNames : [])
      .map(normalizeHorseNameForMerge)
      .filter((n) => n && !byName.has(n))
  );
  const horseCount = merged.length + scratchedNotInEntries.size;
  const confirmedHorseNumbers = merged.map((e) => e.horse_number).filter(Number.isInteger);
  const isCompleteSmallField =
    horseCount <= 8 &&
    confirmedHorseNumbers.length === horseCount &&
    Math.max(...confirmedHorseNumbers) === horseCount;
  for (const e of merged) {
    if (!Number.isInteger(e.horse_number)) continue;
    const computed = computeWakuNumberFromHorseNumber(e.horse_number, horseCount);
    if (e.waku_number === null || e.waku_number === undefined) {
      e.waku_number = computed;
    } else if ((isCompleteSmallField || authoritative) && e.waku_number !== computed) {
      e.waku_number = computed;
    }
  }

  return { entries: sortEntriesByHorseNumberForMerge(merged), conflicts, removed };
}

// entries配列を馬番順に並べ替える。races.js の出走馬表編集画面は
// 「entries配列のi番目 ≒ 馬番(i+1)」という前提で行を描画するため、マージ後は
// 必ずソートし直す。枠番・馬番が未確定(null)の間は五十音順(馬名)のままにしておく。
function sortEntriesByHorseNumberForMerge(entries) {
  return [...entries].sort((a, b) => {
    const an = a.horse_number, bn = b.horse_number;
    const aNull = an === null || an === undefined;
    const bNull = bn === null || bn === undefined;
    if (aNull && bNull) {
      return normalizeHorseNameForMerge(a.horse_name).localeCompare(normalizeHorseNameForMerge(b.horse_name), "ja");
    }
    if (aNull) return 1;
    if (bNull) return -1;
    return an - bn;
  });
}
