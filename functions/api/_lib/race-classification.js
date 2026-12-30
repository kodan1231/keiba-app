// レースを「重賞／条件戦／その他」に分類するための共通ロジック。
// 集計画面(stats.html)の「総合成績」「レース別」タブの「すべて／重賞のみ／条件戦のみ」
// フィルタで使う。詳細・経緯は docs/design/graded-races.md 参照。
//
// 判定方針(2026-09-19):
//   - 条件戦: races.class_flags に「新馬」「未勝利」「1勝クラス」のいずれかを含む
//     (メイクデビュー系のレースもclass_flagsは「新馬」表記になるため自動的に含まれる)。
//     2勝クラス以上・オープン(特別・重賞含む)は対象外(「すべて」にのみ表示される)。
//   - 重賞: races.race_name を graded_races マスタ(name_key)と突き合わせて判定する。
//     条件戦の判定を先に行うため、条件戦とグレードマスタの両方に一致することは
//     実質発生しない。
//   - どちらにも該当しないレース(特別・無名の2勝クラス以上等)は「other」とし、
//     「すべて」にのみ表示される(「重賞のみ」「条件戦のみ」には出てこない)。

import { runBatchInChunks } from "./http.js";
import { narGradeByName } from "../../../public/race-class.js";
import { memoized, MEMO_GRADED_RACES } from "./memo-cache.js";
import { loadTableSnapshot } from "./table-snapshot.js";

const CONDITION_KEYWORDS = ["新馬", "未勝利", "1勝クラス"];

// races.race_name から「回次(第N回)」表記を除いたベース名を計算する。
// races.race_base_name 列に保存し、将来のレース名検索(同じレースの年をまたいだ
// 過去履歴一覧化。docs/design/data-model.md「races.race_base_name」参照)で使う。
// gradedRaceNameKey() と異なり、末尾の「ステークス/カップ/トロフィー」略記化は
// しない(表示・検索用になるべく正式表記を保つため)。
//
// 先頭に誤って混入したグレードバッジ表記(「GⅠ」「J・GⅢ」等)も除去する
// (2026-09-19以前にインポートされた一部のrace_nameに、結果PDF解析のズレで
// グレードバッジが誤って先頭に付いたまま保存されているケースがある。これにより、
// race_base_nameは既に混入済みの過去データに対しても正しいベース名を返せる)。
export function raceBaseNameOf(rawName) {
  let s = String(rawName ?? "").normalize("NFKC").trim();
  if (!s) return null;
  // 回次・混入グレードバッジのどちらが先に来ても(あるいは両方あっても)確実に
  // 除去できるよう、どちらにもマッチしなくなるまで繰り返し剥がす。
  // NFKC正規化でローマ数字(Ⅰ/Ⅱ/Ⅲ)がI/II/IIIへ分解された後の形も許容する。
  let prev;
  do {
    prev = s;
    s = s.replace(/^第\d+回\s*/, "");
    s = s.replace(/^(?:J・)?G(?:[ⅠⅡⅢ]|I{1,3})\s*/, "");
    s = s.trim();
  } while (s !== prev && s);
  return s || null;
}

// PDFのテキスト抽出で、通常の漢字の代わりに「CJK部首補助」の字形(見た目は同じ別の文字)が
// 入ることがある(例: 「テレビ⻄日本賞」の ⻄ U+2EC4、「⻘葉賞」の ⻘ U+2EC9)。NFKC では
// 通常の漢字にならないため、重賞名の突き合わせ用に個別に置き換える(2026-10-06)。
const CJK_RADICAL_VARIANTS = new Map([
  ["⻄", "西"], ["⻉", "青"], ["⻑", "長"], ["⻝", "食"], ["⻤", "鬼"],
  ["⻩", "黄"], ["⻨", "麦"], ["⻆", "角"], ["⻏", "邑"], ["⻘", "青"],
]);
// 異体字(2026-10-22): JRA公式は「神戶新聞杯」(戶 U+6236)と書き、netkeiba・過去の取り込みは「神戸新聞杯」(戸 U+6238)。
// 重賞一覧が「神戶」で登録され、過去10年(2016〜2025)の神戸新聞杯が結び付いていなかった。NFKC でもそろわないため個別に置き換える。
// 「目黑記念」(黑 U+9ED1)も同じ(過去の「目黒記念」が結び付いていなかった)
const KANJI_VARIANTS = new Map([["戶", "戸"], ["髙", "高"], ["﨑", "崎"], ["德", "徳"], ["黑", "黒"]]);
function normalizeCjkRadicals(s) {
  return s.replace(/[⺀-⻿]/g, (c) => CJK_RADICAL_VARIANTS.get(c) || c).replace(/[戶髙﨑德黑]/g, (c) => KANJI_VARIANTS.get(c));
}

// 結果・出走馬PDFの正式名 → 重賞一覧(JRA公式の略称)の名前(2026-10-06)。
// 末尾の略記化や冠の除去では吸収できない、名前そのものが異なるもの。
const GRADED_NAME_SYNONYMS = new Map([
  ["東京優駿", "日本ダービー"],
  ["優駿牝馬", "オークス"],
  ["弥生賞ディープインパクト記念", "弥生賞"],
  // 10月の東京芝1800の牝馬重賞。2023年まで「アイルランドトロフィー府中牝馬ステークス」、2024年に
  // 「アイルランドトロフィー」へ改称(回次継続)。6月の「府中牝馬ステークス」(2024年〜)は別のレースなので
  // 府中牝馬S ではなくアイルランドT の過去開催として扱う(2026-10-06追加)。
  ["アイルランドトロフィー府中牝馬S", "アイルランドT"],
  // 地方の結果で名前が途中で切れて保存されている(2016〜2021・2025年の7回。2026-11-02追加)
  ["JBCレディスクラシ", "JBCレディスクラシック"],
  // 重賞一覧(JRA公式)の略称と、結果・出走馬の正式名(2026-11-14追加。管理画面の「過去10年の登録状況」で0件だった)
  ["阪神ジュベナイルフィリーズ", "阪神ジュベナイルF"],
  ["アメリカジョッキークラブC", "アメリカJCC"],
  ["東京スポーツ杯2歳S", "東スポ杯2歳S"],
  // 2016年まで「産経大阪杯」(G2)、2017年から「大阪杯」(G1)。同じレース(2026-11-17。ユーザー指摘)
  ["産経大阪杯", "大阪杯"],
  // 冠「夕刊フジ賞」の「賞」が抜けた表記(2026-11-17。ユーザー指摘。「夕刊フジ賞オーシャンS」は冠の除去で解決済み)
  ["夕刊フジオーシャンS", "オーシャンS"],
  // 2023年までの結果は「ダービー卿チャレンジ」(末尾の「トロフィー」が無い。2016〜2023年の8回)。2024年〜「ダービー卿チャレンジトロフィー」(2026-11-18。ユーザー指摘)
  ["ダービー卿チャレンジ", "ダービー卿チャレンジT"],
  // 2024年まで「アーリントンカップ」、2025年に「チャーチルダウンズカップ」へ改称(同じレース。2026-11-18。ユーザー指摘)
  ["アーリントンC", "チャーチルダウンズC"],
  // 2016〜2023年の結果は「阪神スプリングJ」(「ジャンプ」の略記。8回。2026-11-18。ユーザー指摘)
  ["阪神スプリングJ", "阪神スプリングジャンプ"],
  // 6月の牝馬重賞は2024年まで「マーメイドS」(阪神・京都芝2000)、2025年に「府中牝馬S」(東京芝1800)へ(2026-11-18。ユーザー指摘)。
  // 10月の「府中牝馬S」(2016年)の付け替えは GRADED_KEY_BY_DATE(10月だけ)
  ["マーメイドS", "府中牝馬S"],
]);

// races.race_name → graded_races.name_key と同じ形へ正規化する。
//   1. raceBaseNameOf() で回次・混入グレードバッジを除去
//   2. CJK部首補助の字形・異体字(戶→戸 等。2026-10-22)を通常の漢字に置き換え(2026-10-06追加)、全角/半角空白を除去
//   3. 末尾の「ステークス/カップ/トロフィー/ハンデキャップ」を「S/C/T/H」に統一する
//      (重賞一覧ページのレース名は略記、結果・出走馬PDFのレース名は正式表記のため。
//      ハンデキャップ→H は2026-10-06追加。「京成杯オータムハンデキャップ」→「京成杯オータムH」)
//   4. 正式名と通称の対応(GRADED_NAME_SYNONYMS)を当てる(2026-10-06追加)
// 冠(スポンサー名。「産経賞」「読売」等)は、ここでは除去しない(冠と重賞名の区別が名前だけでは
// つかないため)。冠付きの名前は resolveGradedKey() で重賞一覧のキーと照らして判定する。
export function gradedRaceNameKey(rawName) {
  const base = raceBaseNameOf(rawName);
  if (!base) return "";
  let s = normalizeCjkRadicals(base).replace(/[　\s]+/g, "");
  // 末尾の「(ハンデ)」・グレードのかっこ書きを外す(2026-10-22。「GⅢCBC賞(ハンデ)」が CBC賞 に結び付いていなかった)。
  // かっこ全般は外さない(「天皇賞(秋)」「天皇賞(春)」が同じキーになる)
  // 「(重賞)」も外す(2026-11-17。2018〜2021年の「第1回葵S(重賞)」。格付け前の重賞の表記)
  s = s.replace(/[(（](?:重賞|ハンデ|ハンデキャップ|(?:J・?)?G(?:I{1,3}|[ⅠⅡⅢ123])|Jpn(?:I{1,3}|[ⅠⅡⅢ123])|L|OP)[)）]$/, "");
  // 末尾の「競走」を外す(2026-11-02。大井の「JBCクラシック競走」等が JBCクラシック に結び付いていなかった)
  s = s.replace(/競走$/, "");
  s = s
    .replace(/ステークス$/, "S")
    .replace(/カップ$/, "C")
    .replace(/トロフィー$/, "T")
    .replace(/ハンデキャップ$/, "H");
  return GRADED_NAME_SYNONYMS.get(s) || s;
}

// 冠(スポンサー名)として先頭から外してよい部分の形。「◯◯賞」「◯◯杯」「◯◯賞典」、または「読売」。
// 例: 産経賞セントウルS / サンケイスポーツ杯阪神牝馬S / 農林水産省賞典新潟記念 / 読売マイラーズC
// 2026-10-18: 「◯◯TV」「◯◯テレビ」を追加。netkeiba は「関西テレビ放送賞ローズS」を「関西TVローズS」と略しており
// (2016〜2024年の9回)、ローズSに結び付かず重賞検索の過去10年に1年しか出ていなかった
const SPONSOR_PREFIX_RE = /(?:賞|杯|賞典|読売|TV|ＴＶ|テレビ)$/;

// レース名のキー(gradedRaceNameKey の結果)を、重賞一覧のキーへ解決する(2026-10-06追加)。
//   1. そのまま一覧にあればそのキー
//   2. 無ければ、先頭の冠(SPONSOR_PREFIX_RE で終わる部分)を外した残りが一覧にあればそのキー
//      (外す部分が短いものから試す=残りが長い一覧のキーを優先する)
// 単純な後方一致にしないのは、リステッド「白富士S」が重賞「富士S」に誤って一致しないようにするため
// (冠の形で終わる部分を外したときだけ一致とみなす)。
// hasKey: (key) => boolean(重賞一覧にそのキーがあるか)。一致しなければ null。
export function resolveGradedKey(raceKey, hasKey) {
  if (!raceKey) return null;
  if (hasKey(raceKey)) return raceKey;
  for (let i = 2; i <= raceKey.length - 2; i++) {
    const prefix = raceKey.slice(0, i);
    if (!SPONSOR_PREFIX_RE.test(prefix)) continue;
    const rest = GRADED_NAME_SYNONYMS.get(raceKey.slice(i)) || raceKey.slice(i);
    if (hasKey(rest)) return rest;
  }
  return null;
}

// graded_races.schedule_md(開催月日 "MM-DD")の入力値を正規化する(2026-10-02追加。
// docs/design/graded-race-search.md 参照)。"MM-DD" / "M/D" / "M月D日" を受け付ける。
// 空ならnull、解釈できない・存在しない月日なら undefined を返す(呼び出し側で400にする)。
export function normalizeScheduleMd(raw) {
  const s = String(raw ?? "").normalize("NFKC").trim();
  if (!s) return null;
  const m = s.match(/^(\d{1,2})\s*(?:-|\/|月)\s*(\d{1,2})\s*日?$/);
  if (!m) return undefined;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return undefined;
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// レースのグレードの語(2026-12-15。取り込みが条件 class_flags の末尾に足す "G1"〜"G3" / "J・G1"〜"J・G3" / "リステッド"。
// docs/design/results-import.md「レースのグレード」)。重賞かどうかは今までどおり重賞一覧で決める(この語は見ない)
const GRADE_TOKEN_RE = /(?:J・)?G[1-3](?![0-9])|リステッド/;
export function gradeTokenOfFlags(classFlags) {
  const m = String(classFlags ?? "").match(GRADE_TOKEN_RE);
  return m ? m[0] : "";
}
// 取り込みで保存する条件(書かないなら null)。
//   JRA公式(fromJra): 取り込んだ値で置き換える。ただし取り込んだ値にグレードが無く今の値にあれば、今のグレードを残す
//     (スマホ版の結果ページ等、グレードのアイコンを持たないページがあるため)
//   それ以外(netkeiba): 今の値が空なら取り込んだ値。今の値にグレードが無く取り込んだ値にあれば、グレードだけ今の値の末尾に足す
export function classFlagsToSave(existing, incoming, fromJra) {
  if (!incoming) return null;
  const cur = String(existing ?? "").trim();
  const inGrade = gradeTokenOfFlags(incoming);
  const curGrade = gradeTokenOfFlags(cur);
  if (fromJra) return !inGrade && curGrade ? `${incoming} ${curGrade}` : incoming;
  if (!cur) return incoming;
  return inGrade && !curGrade ? `${cur} ${inGrade}` : null;
}

// 1着の本賞金(万円。2026-12-15。races.prize_1st)。取り込みで送られた値を数にする。0以下・10万万円以上・数でないものは null
export function prizeOf(v) {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n > 0 && n < 100000 ? Math.round(n * 100) / 100 : null;
}

export function isConditionRace(classFlags) {
  const s = String(classFlags ?? "");
  return CONDITION_KEYWORDS.some((k) => s.includes(k));
}

// 障害レースか(2026-10-22)。race: { race_name, class_flags }。条件(class_flags。例「障害3歳以上 未勝利」)かレース名に「障害」があれば障害。
// JRA公式の結果・出走馬一覧のページは障害のコースを「3,000メートル(芝)」と書き、netkeiba は「障芝3000m」と書くため、読み取りが「芝」にして
// 障害レース197件が芝として保存されていた(芝3000m の勝ちタイムの平均が障害で遅くなり、補正タイムの換算がずれた。docs/design/entries-import.md)
export function isJumpRace(race) {
  return /障害/.test(String(race?.class_flags ?? "")) || /障害/.test(String(race?.race_name ?? ""));
}

// 保存する芝ダ障: 障害レースなら "障害"、それ以外は渡された値。レースを書き込む API(取り込み・登録・保存)は必ずこれを通す
export function raceCourseTypeOf(courseType, race) {
  return isJumpRace(race) ? "障害" : courseType || null;
}

// 既にあるレースの芝ダ障を書き換えるか(取り込み用)。incoming: 取り込んだ値(raceCourseTypeOf を通す前)、
// race: { race_name, class_flags }(取り込んだ値。無い列は今の行の値)、existing: 今の行、take: 取り込み元の決まり(JRA公式は上書き・それ以外は空のときだけ)。
// 障害レースなのに障害以外で保存されている行は、取り込み元によらず障害に直す。戻り値: 書き込む値か null(書き換えない)
export function courseTypeToUpdate(incoming, race, existing, take) {
  const v = raceCourseTypeOf(incoming, race);
  if (v === "障害") return existing?.course_type === "障害" ? null : v;
  return take(v) ? v : null;
}

// 名前だけでは決まらず、開催日で付け替える重賞(2026-11-17)。
// 10月の東京芝1800の牝馬重賞は 2016年まで「府中牝馬S」、2017〜2024年「アイルランドトロフィー府中牝馬S」、2025年〜「アイルランドT」。
// 2025年〜の6月の「府中牝馬S」はマーメイドS の後身で別のレース。JRA もアイルランドT の過去として 2024年以前の府中牝馬S を載せるため、
// 2024年以前の「府中牝馬S」はアイルランドT に数える(以前は名前が同じなので6月の府中牝馬S の2016年になっていた)。
// マーメイドS(阪神芝2000)は条件が違うので6月の府中牝馬S の過去に入れない(ユーザー判断)としていたが、2026-11-18 に
// 「府中牝馬S は2024年までマーメイドS だった」(ユーザー指摘)として GRADED_NAME_SYNONYMS で府中牝馬S に数えるよう変えた。
// マーメイドS は名前の対応で「府中牝馬S」のキーになるため、付け替えは10月の開催だけにする(months。6月のマーメイドS をアイルランドT にしない)
const GRADED_KEY_BY_DATE = [{ key: "府中牝馬S", before: "2025-01-01", months: ["10"], to: "アイルランドT" }];

// レース(race_name・race_date)が当たる重賞一覧のキー。resolveGradedKey に開催日での付け替えを足したもの。当たらなければ null
// hasKey は「探している重賞のキーか」(一覧全体でも、1つの重賞のキーだけでもよい)。付け替え先だけを探しているときも
// 元の名前のキーを解決できるよう、探す途中では付け替え元のキーも当たりとみなし、最後に付け替え後のキーで確かめる
export function resolveGradedKeyOfRace(race, hasKey) {
  const lookup = (k) => hasKey(k) || GRADED_KEY_BY_DATE.some((r) => r.key === k && hasKey(r.to));
  let key = resolveGradedKey(gradedRaceNameKey(race?.race_name), lookup);
  if (!key) return null;
  const date = String(race?.race_date || "");
  for (const r of GRADED_KEY_BY_DATE) {
    if (key === r.key && date && date < r.before && (!r.months || r.months.includes(date.slice(5, 7)))) key = r.to;
  }
  return hasKey(key) ? key : null;
}

// gradedMap: Map<name_key, { grade, is_jump }>(loadGradedRaceMap() の戻り値)
// race: { race_name, class_flags }
// 戻り値: { category: "condition"|"graded"|"other", grade: "G1"|"G2"|"G3"|null }
export function classifyRace(gradedMap, race) {
  if (isConditionRace(race?.class_flags)) return { category: "condition", grade: null };
  // 冠(スポンサー名)付きのレース名も重賞一覧のキーへ解決する(2026-10-06。resolveGradedKey 参照)
  const key = gradedMap ? resolveGradedKeyOfRace(race, (k) => gradedMap.has(k)) : null; // 開催日での付け替え込み(2026-11-17)
  const hit = key ? gradedMap.get(key) : null;
  if (hit) return { category: "graded", grade: hit.grade };
  return { category: "other", grade: null };
}

// レースが当たる重賞一覧の行(graded_races の id・name・grade)を返す。当たらなければ null。
// 判定は classifyRace と同じ(条件戦は対象外、冠付きのレース名も解決する)。予想登録画面の「過去のデータ」ボタン・
// 馬券購入画面の「開催予定の重賞」から、データ検索「重賞検索」を開くために使う(2026-10-08)。
export function gradedRaceOf(gradedMap, race) {
  if (!gradedMap || isConditionRace(race?.class_flags)) return null;
  const key = resolveGradedKeyOfRace(race, (k) => gradedMap.has(k));
  const hit = key ? gradedMap.get(key) : null;
  return hit ? { id: hit.id, name: hit.name, grade: hit.grade, is_jump: hit.is_jump } : null;
}

// 重賞一覧を Map<キー, { id, name, grade, is_jump }> で返す(id・name は2026-10-08追加。gradedRaceOf 用)。キーは保存済みの name_key に加え、名前から
// 今の gradedRaceNameKey() で計算し直したものも入れる(2026-10-06。正規化ルールを変えた後も、
// 保存済みの name_key の計算し直しを待たずに一致させるため)。
const GRADED_MAP_SELECT = "SELECT id, name, name_key, grade, is_jump FROM graded_races";

export async function loadGradedRaceMap(db) {
  const { results } = await db.prepare(GRADED_MAP_SELECT).all();
  return gradedRaceMapOf(results);
}

function gradedRaceMapOf(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const v = { id: r.id, name: r.name, grade: r.grade, is_jump: !!r.is_jump };
    map.set(r.name_key, v);
    const fresh = gradedRaceNameKey(r.name);
    if (fresh && !map.has(fresh)) map.set(fresh, v);
  }
  return map;
}

// 画面表示用の読み取りAPI向け: 同じ実行環境で短時間だけ使い回す版(2026-10-07。_lib/memo-cache.js 参照)。
// 戻り値の Map は共有物なので変更しないこと。
// 2026-10-18: 使い回しが切れたときは、表の全件(約140行)ではなく写し(_lib/table-snapshot.js。1〜2行)を読む
export function loadGradedRaceMapCached(db) {
  return memoized(MEMO_GRADED_RACES, async () => gradedRaceMapOf(await loadTableSnapshot(db, "graded_races", GRADED_MAP_SELECT)));
}

// races全件のrace_base_nameを再計算する一括補正(POST /api/admin/races/recompute-base-names。
// 管理画面のボタンは2026-10-14に削除し、APIトークンで手で呼ぶ)。race_base_name列追加時の
// 初回バックフィル、および将来raceBaseNameOf()の正規化ルールを変更した際の
// 再計算に使う。1回のSELECTで全件取得→メモリ上で判定→変更行だけdb.batch()
// (runBatchInChunks)でまとめてUPDATEする、他の一括補正(jockey-alias.js等)と
// 同じ方式。何度実行しても安全(冪等)。
export async function recomputeAllRaceBaseNames(db) {
  const { results } = await db.prepare("SELECT id, race_name, race_base_name FROM races").all();
  const statements = [];
  for (const row of results || []) {
    const next = raceBaseNameOf(row.race_name);
    if (next !== (row.race_base_name ?? null)) {
      statements.push(db.prepare("UPDATE races SET race_base_name = ? WHERE id = ?").bind(next, row.id));
    }
  }
  if (statements.length) await runBatchInChunks(db, statements);
  return { updated: statements.length };
}

// レースのクラス(2026-10-12追加。データ検索「競馬場傾向」タブのクラス絞り込み用)。
//   "maiden"(新馬・未勝利) / "1win"(1勝クラス・旧500万下) / "2win"(2勝・旧1000万下) /
//   "3win"(3勝・旧1600万下) / "open"(オープン・リステッド・重賞) / null(判定できない)
// 条件の生テキスト class_flags(例 "3歳以上 1勝クラス(混合)[指定]")を先に見て、決まらなければレース名を見る。
export const RACE_CLASSES = ["maiden", "1win", "2win", "3win", "open"];
function raceClassOfText(text) {
  const s = String(text ?? "").normalize("NFKC");
  if (!s.trim()) return null;
  if (/新馬|未勝利|未出走/.test(s)) return "maiden";
  if (/1勝クラス|500万/.test(s)) return "1win";
  if (/2勝クラス|1000万/.test(s)) return "2win";
  if (/3勝クラス|1600万/.test(s)) return "3win";
  if (/オープン|\bOP\b|\(L\)|リステッド|重賞|G[1-3]|GI{1,3}\b|Jpn/.test(s)) return "open";
  return null;
}
export function raceClassOf(race) {
  // 地方の大きな交流重賞(東京大賞典等)は条件・レース名に格の語が無くてもオープン(2026-12-28。public/race-class.js の narGradeByName)
  return raceClassOfText(race?.class_flags) || raceClassOfText(race?.race_name) || (narGradeByName(race?.race_name, race?.class_flags) ? "open" : null);
}
