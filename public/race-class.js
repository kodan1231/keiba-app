// レースの格(クラス)の読み取りと昇級・降級(2026-12-15 ユーザー要望。docs/design/race-class.md)。ES モジュール・依存なし。
// 予想登録画面(prediction.js が動的 import)と、これから作る夜間の計算(格の強さの推定)で共用する。
// 格は races の条件(class_flags)の文字の中の語で持つ(新しい列は作らない)。条件に無ければレース名から読む(古い取り込みの地方のレース)。
//
// 戻り値 raceClassInfo(race) = { sys: "jra"|"nar", label, level, fine } | null
//   label … 画面に出す短い表記(中央「未勝利」「2勝」「OP」「L」「G1」、地方「Jpn1」「S2」「重賞」「A1」「C2」「B」「2歳」「3歳」)
//   level … 競馬場をまたいで比べる段(大きいほど上)。中央: 新馬・未勝利 1 / 1勝 2 / 2勝 3 / 3勝 4 / OP 5 / L 6 / G3 7 / G2 8 / G1 9。
//           地方: C級 10 / B級 20 / A級 30 / 地区の重賞(S・M・H・SP 等・「重賞」) 40〜43 / 交流重賞(Jpn・G) 50〜53。
//           2歳・3歳の限定戦(A・B・C の無いもの)・新馬・未格付は null(比べない)
//   fine  … 同じ競馬場の中だけで比べる細かい段(地方の A1>A2>…、C1>C2>…)。数字の無い格は null
// 地方の格の付け方は競馬場ごとに違う(南関東 C1〜C3・組、名古屋・笠松・佐賀・高知は A・B・C だけ、門別 A1〜A4・C1〜C4 等)ので、
// 競馬場をまたぐ比較は A・B・C の段だけにする(賞金の水準の違いは反映しない)。

// 牝馬限定戦か(2026-12-23 ユーザー要望・仕様確認済み。docs/design/race-class.md「牝馬限定の重賞」)。
// 条件(class_flags)に「牝」がある(「牡・牝」〈せん馬を除くだけ〉は牝馬限定ではないので除く)、またはレース名に「牝馬」「レディス」(地方の古い取り込み)
export function isFillyOnlyRace(race) {
  const f = String(race?.class_flags ?? "").normalize("NFKC").replace(/牡\s*[・･]?\s*牝/g, "");
  if (/牝/.test(f)) return true;
  return /牝馬|レディス/.test(String(race?.race_name ?? "").normalize("NFKC"));
}
// 牝馬限定のオープン以上(中央 OP・L・G1〜G3、地方の重賞)は予想人気・仮想着順の式でクラスを FILLY_LEVEL_DOWN 下げる(_lib/popularity.js)
export const FILLY_LEVEL_DOWN = 0.5;
const isOpenLevel = (info) => info && info.level != null && (info.sys === "jra" ? info.level >= 5 : info.level >= 40);

export const JRA_TRACKS = ["札幌", "函館", "福島", "新潟", "東京", "中山", "中京", "京都", "阪神", "小倉"];

// 海外の競馬場か(2026-12-28。競馬場名に括弧〈「メイダン（UAE）」等〉。docs/design/overseas-runs.md)。
// 補正タイムの材料から外す(_lib/race-factors.js・horse-best.js)。格は中央と同じ読み方(G1〜G3・L・OP)
export function isOverseasTrack(track) {
  return /[（(]/.test(String(track ?? ""));
}

// 地方の大きな交流重賞の格をレース名から補う(2026-12-28 ユーザー要望。地方の取り込みは条件に格が入らないことが多く、東京大賞典も空欄だった)。
// 2026年時点の G1・Jpn1 だけ(Jpn2・Jpn3 は年ごとの入れ替わりが多いので持たない)。「トライアル」の付くレースは当てない
export const NAR_GRADE_BY_NAME = [
  ["東京大賞典", "G1"],
  ["帝王賞", "Jpn1"], ["JBCクラシック", "Jpn1"], ["JBCスプリント", "Jpn1"], ["JBCレディスクラシック", "Jpn1"], ["JBC2歳優駿", "Jpn1"],
  ["ジャパンダートクラシック", "Jpn1"], ["ジャパンダートダービー", "Jpn1"], ["かしわ記念", "Jpn1"], ["川崎記念", "Jpn1"], ["南部杯", "Jpn1"],
  ["全日本2歳優駿", "Jpn1"], ["羽田盃", "Jpn1"], ["東京ダービー", "Jpn1"], ["さきたま杯", "Jpn1"],
];
// classFlags(2026-12-30): 条件。A・B・C の級があるレース(「来年も門別でJBC2歳優駿(C1)」)は重賞名を含んでいても当てない
export function narGradeByName(name, classFlags = "") {
  const hit = NAR_GRADE_BY_NAME.find(([k]) => narRaceNameMatches(name, k, classFlags));
  if (!hit || hasNarLetterClass({ race_name: name, class_flags: classFlags })) return null;
  return { label: hit[1], level: 53 };
}

// 地方のレース名が重賞の一覧の名前に当たるか(2026-12-30 ユーザー指摘「C1クラスなのに Jpn1 のバッジが付く」で「含む」から変更)。
// 回次・空白と、末尾の括弧・格の語・「競走」・年を除いた名前の**末尾が一致**するときだけ当てる(「農林水産大臣賞典 帝王賞」は当たり、
// 「帝王賞ウィーク特別」「東京盃(JBCスプリント指定競走)」は当たらない)。
//   - 「トライアル」の付くレースは当てない
//   - 名前が2歳の重賞なのに、条件が3歳以上・4歳以上・3歳ならば当てない
//   - truncated: 地方の取り込みで途中で切れた名前(「第26回名古屋グラン」)が、一覧の名前の頭と同じ(4文字以上)ときも当てる
export function narRaceNameKey(name) {
  let s = String(name ?? "").normalize("NFKC").replace(/\s/g, "").replace(/^第\d+回/, "");
  for (let prev = null; prev !== s && s;) {
    prev = s;
    s = s.replace(/[(〔【][^()〔〕【】]*[)〕】]?$/, "").replace(/(?:Jpn|J・?G|G)(?:[1-3]|I{1,3})$/i, "").replace(/競走$/, "").replace(/20\d\d$/, "")
      .replace(/(.)(?:農林水産|総務|経済産業)大臣賞典?$/, "$1");
  }
  return s;
}
export function narRaceNameMatches(raceName, listName, classFlags = "", { truncated = false } = {}) {
  if (/トライアル/.test(String(raceName ?? "").normalize("NFKC"))) return false;
  const nk = narRaceNameKey(raceName);
  const rk = narRaceNameKey(listName);
  if (!nk || !rk) return false;
  if (/2歳/.test(rk) && /[34]歳/.test(String(classFlags ?? "").normalize("NFKC"))) return false;
  return nk.endsWith(rk) || (truncated && nk.length >= 4 && rk.startsWith(nk));
}

// 地方のレースの A・B・C の級(2026-12-30。条件が先、無ければレース名の括弧の中・頭)→ { letter: "A"|"B"|"C", num: 1〜4 | null } | null。
// Jpn・G・S1 等の格の語があれば null(級ではなく重賞として扱う)
export function narLetterClassOf(race) {
  const flags = String(race?.class_flags ?? "").normalize("NFKC");
  const name = String(race?.race_name ?? "").normalize("NFKC");
  if (narGradeInfo(flags) || narGradeInfo(name)) return null;
  const l = narLetterInfo(flags) || narLetterInfo(narNameText(name));
  return l ? { letter: l.label[0], num: l.label[1] ? Number(l.label[1]) : null } : null;
}
// 重賞の一覧の名前より級を優先するレースか。条件に「オープン」があれば重賞のことがあるので優先しない
export function hasNarLetterClass(race) {
  return !/オープン|\bOP\b/.test(String(race?.class_flags ?? "").normalize("NFKC")) && narLetterClassOf(race) !== null;
}

const romanToNum = (s) => (/^\d$/.test(s) ? Number(s) : String(s).length);

function jraClassInfo(s) {
  let m = s.match(/(J・)?G([1-3])(?![0-9])/);
  if (m) return { label: `${m[1] ? "J・" : ""}G${m[2]}`, level: 10 - Number(m[2]) };
  if (/リステッド|\(L\)/.test(s)) return { label: "L", level: 6 };
  if (/新馬/.test(s)) return { label: "新馬", level: 1 };
  if (/未勝利|未出走/.test(s)) return { label: "未勝利", level: 1 };
  if (/1勝クラス|500万/.test(s)) return { label: "1勝", level: 2 };
  if (/2勝クラス|1000万/.test(s)) return { label: "2勝", level: 3 };
  if (/3勝クラス|1600万/.test(s)) return { label: "3勝", level: 4 };
  if (/オープン|\bOP\b/.test(s)) return { label: "OP", level: 5 };
  return null;
}

// 地方の重賞の格。Jpn・G は交流重賞、S(南関東)・M(岩手)・H(北海道)・SP(東海)等は地区の重賞
function narGradeInfo(s) {
  let m = s.match(/Jpn\s*([1-3]|I{1,3})(?![0-9I])/i);
  if (m) { const n = romanToNum(m[1]); return { label: `Jpn${n}`, level: 54 - n }; }
  m = s.match(/(?:^|[^A-Za-z])G([1-3]|I{1,3})(?![0-9I])/);
  if (m) { const n = romanToNum(m[1]); return { label: `G${n}`, level: 54 - n }; }
  m = s.match(/(?:^|[^A-Za-z])(SP|S|M|H)([1-3])(?![0-9])/);
  if (m) return { label: `${m[1]}${m[2]}`, level: 44 - Number(m[2]) };
  if (/重賞/.test(s)) return { label: "重賞", level: 40 };
  return null;
}

// 地方の A・B・C。いちばん上の級を取る(「A2B1」は A2、「B2B3」は B2、「C213」〈C2 の13組〉は C2)
function narLetterInfo(s) {
  const t = s.replace(/Jpn\s*\S*|(?:^|[^A-Za-z])(?:SP|S|M|H|G)[1-3]/gi, " ");
  const m = t.match(/(?:^|[^A-Za-z])([ABC])(?:級)?\s*[ー\-－]?\s*([1-4])?/);
  if (!m) return null;
  const base = { A: 30, B: 20, C: 10 }[m[1]];
  const num = m[2] ? Number(m[2]) : null;
  return { label: `${m[1]}${num ?? ""}`, level: base, fine: num ? base + 10 - num : null };
}

function narClassInfo(s) {
  const g = narGradeInfo(s);
  if (g) return { ...g, fine: null };
  const l = narLetterInfo(s);
  if (l) return l;
  if (/新馬/.test(s)) return { label: "新馬", level: null, fine: null };
  const age = s.match(/([23])歳(?!以上)/);
  if (age) return { label: `${age[1]}歳`, level: null, fine: null };
  return null;
}

function narNameText(name) {
  // 「かわさきジャズ2026開催記念(B1B2)」の括弧の中・「C1六 七」「Bー3」のように頭にある格・「〔H1(重賞)」
  // 括弧の中の英字の並び(「(ABC杯)」)は級と読まない(2026-12-30)
  const s = String(name || "").replace(/[A-Za-z]{3,}/g, " ");
  const paren = [...s.matchAll(/[(（〔]([^)）〕]*)[)）〕]?/g)].map((m) => m[1]).join(" ");
  const head = (s.match(/^\s*([ABC][ー\-－]?[1-4]?)/) || [])[1] || "";
  return `${paren} ${head}`;
}

// 牝馬限定のオープン以上は label の後ろに「牝」、filly: true を付ける(2026-12-23)
export function raceClassInfo(race) {
  const info = raceClassInfoBase(race);
  if (isOpenLevel(info) && isFillyOnlyRace(race)) return { ...info, label: `${info.label}牝`, filly: true };
  return info;
}

function raceClassInfoBase(race) {
  if (!race) return null;
  const track = String(race.track || "").replace(/[（(].*$/, "").trim();
  const flags = String(race.class_flags || "").normalize("NFKC");
  const name = String(race.race_name || "").normalize("NFKC");
  if (JRA_TRACKS.includes(track)) {
    // 条件・レース名に G の語が無いときは、重賞一覧で当たった格(race.graded = { grade: "G1"〜"G3", is_jump })を使う(2026-12-17。
    // 2026-12-15 より前の取り込みは条件が「オープン」だけで、ジャパンカップ等が「OP」と出ていた)
    const explicitG = /(J・)?G[1-3](?![0-9])/.test(flags) || /(J・)?G[1-3](?![0-9])/.test(name.replace(/\s/g, ""));
    const g = race.graded && /^G[1-3]$/.test(String(race.graded.grade || "")) ? race.graded : null;
    if (!explicitG && g) return { sys: "jra", label: `${g.is_jump ? "J・" : ""}${g.grade}`, level: 10 - Number(g.grade[1]), fine: null };
    const info = jraClassInfo(flags) || jraClassInfo(name.replace(/\s/g, ""));
    return info ? { sys: "jra", ...info, fine: null } : null;
  }
  // 海外(競馬場名に括弧。2026-12-28〜): 管理画面「海外の成績」で入れた条件の G1〜G3・L(リステッド)・OP(オープン)を中央と同じ段で読む。
  // 中央と同じ系統(sys "jra")なので、中央の重賞との昇級・降級も中央どうしと同じに比べる。以前(〜2026-12-27)は海外を扱わず null
  if (isOverseasTrack(race.track)) {
    // 「国内G1より上」(2026-12-28 ユーザー要望。管理画面で1レースずつ選ぶ。アメリカ・サウジ・UAE のダートの大きな G1 等)は段 11。
    // オープンの中の格の段は 6(国内の G1 の2段上)
    if (/国内G1より上/.test(flags)) return { sys: "jra", label: "G1", level: 11, fine: null, top: true };
    const info = jraClassInfo(flags) || jraClassInfo(name.replace(/\s/g, ""));
    return info ? { sys: "jra", ...info, fine: null } : null;
  }
  if (!track) return null;
  // 大きな交流重賞はレース名から格を補う(条件に Jpn・G の語があればそちらを使う)
  const byName = narGradeByName(name, flags);
  if (byName && !narGradeInfo(flags)) return { sys: "nar", fine: null, ...byName };
  // 条件の文字が先、無い・年齢だけのときはレース名も見る
  const a = narClassInfo(flags);
  if (a && a.level != null) return { sys: "nar", ...a };
  const b = narClassInfo(narNameText(name)) || narGradeInfo(name);
  if (b && b.level != null) return { sys: "nar", fine: null, ...b };
  return a ? { sys: "nar", ...a } : b ? { sys: "nar", fine: null, ...b } : null;
}

// 今回のレース cur と過去の走 past の格を比べる。"up"(昇級)| "down"(降級)| null(同じ・比べられない)。
// 中央と地方はまたがない。地方は同じ競馬場で両方に数字があれば細かい段(C1>C2)、それ以外は A・B・C・重賞の段だけで比べる。
// 中央のオープン(OP・L・G3〜G1)は同じ段として比べる(2026-12-17 ユーザー要望。オープン馬になった後は G3→G1 でも昇級ではない)
const JRA_OPEN_LEVEL = 5;

// オープンの中の格の段(2026-12-24 ユーザー要望「G1・G2・G3・L・OP にしっかり差を」。予想人気・仮想着順の式のクラスに足す。
// 馬柱の昇級・降級〈classChange〉は変えない)。OP 0・L 1・G3 2・G2 3・G1 4(障害の J・G も同じ)。
// 地方は Jpn・G の1〜3 を G1〜G3 と同じ段、そのほかの重賞(S1〜S3・M・H 等)は 1、オープン・分からなければ 0。
// race.graded(重賞一覧で当たった格)があれば使う(2026-12-15 より前の取り込みは条件に G の語が無い)
export function openGradeStepOf(race) {
  const info = raceClassInfo(race);
  if (!info || info.level == null) return 0;
  // 海外の「国内G1より上」(段 11)は 6。そのほかは G1 の 4 まで
  if (info.sys === "jra") return Math.max(0, Math.min(info.top ? 6 : 4, info.level - JRA_OPEN_LEVEL));
  if (info.level >= 51) return Math.min(4, info.level - 49); // Jpn1・G1 53 → 4、2 → 3、3 → 2
  return info.level >= 40 ? 1 : 0;
}
export function classChange(cur, past) {
  const a = raceClassInfo(cur);
  const b = raceClassInfo(past);
  if (!a || !b || a.sys !== b.sys || a.level == null || b.level == null) return null;
  const sameTrack = String(cur.track || "") === String(past.track || "");
  // 牝馬限定の重賞でも昇級・降級は付けない(2026-12-23 ユーザー判断。格を落とすのは予想人気・仮想着順の式だけ)
  const cmpLevel = (i) => (i.sys === "jra" ? Math.min(i.level, JRA_OPEN_LEVEL) : i.level);
  const x = sameTrack && a.fine != null && b.fine != null ? a.fine : cmpLevel(a);
  const y = sameTrack && a.fine != null && b.fine != null ? b.fine : cmpLevel(b);
  return x > y ? "up" : x < y ? "down" : null;
}
