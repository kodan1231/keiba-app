// 共通ユーティリティ関数

// GET /api/ticket-imports?compact=1 の応答(グループごとにまとめた形。2026-11-18)を、以前の明細ごとの items の配列へ戻す。
// 以前の形(items だけ)の応答もそのまま受け付ける。購入履歴画面・集計画面の全期間の取得で使う
function expandTicketImports(payload) {
  if (Array.isArray(payload)) return payload;
  const out = [];
  for (const g of Array.isArray(payload?.groups) ? payload.groups : []) {
    const { it, ...common } = g;
    for (const [id, selections, amount, payout, isHit, inferred] of it || []) {
      out.push({ ...common, id: `import-${id}`, selections, amount, payout, is_hit: Boolean(isHit), result_inferred: Boolean(inferred) });
    }
  }
  for (const x of Array.isArray(payload?.items) ? payload.items : []) out.push(x);
  return out;
}

// 購入履歴の全期間(購入履歴画面・集計画面。2026-12-29)。先に GET /api/tickets/months で月の一覧と月ごとの鍵を取り、
// 月ごとに購入・取込を取ってつなげる。鍵が変わっていない月はブラウザに保存した分を使い、サーバーへ問い合わせもしない
// (functions/api/_lib/ticket-view-version.js「月ごとの取得」。docs/design/data-model.md「購入履歴の月ごとの取得」)。
// 月の一覧が取れない(マイグレーション前など)ときは以前の全件の取得に戻る。
// 返り値 { tickets, imported }(imported は expandTicketImports で明細ごとに戻した形)。購入が取れなければ null。
// 取込が取れなかった月は以前の全件の取得と同じく取込なしで続ける
const TICKET_MONTH_PARALLEL = 4;
async function fetchTicketHistory() {
  let months = null;
  try {
    const r = await authedFetch("/api/tickets/months");
    if (r.ok) months = (await r.json()).months;
  } catch { months = null; }
  if (!Array.isArray(months)) {
    const [t, i] = await Promise.all([authedFetch("/api/tickets"), authedFetch("/api/ticket-imports?compact=1")]);
    if (!t.ok) return null;
    const items = await t.json();
    return { tickets: Array.isArray(items) ? items : [], imported: expandTicketImports(i.ok ? await i.json().catch(() => null) : null) };
  }
  const parts = new Array(months.length);
  let next = 0, failed = false;
  const worker = async () => {
    while (!failed && next < months.length) {
      const idx = next++;
      const m = months[idx];
      const q = `month=${encodeURIComponent(m.ym)}&k=${encodeURIComponent(m.k)}`;
      const [t, i] = await Promise.all([authedFetch(`/api/tickets?${q}`), authedFetch(`/api/ticket-imports?compact=1&${q}`)]);
      const items = t.ok ? await t.json().catch(() => null) : null;
      if (!Array.isArray(items)) { failed = true; return; }
      parts[idx] = [items, expandTicketImports(i.ok ? await i.json().catch(() => null) : null)];
    }
  };
  await Promise.all(Array.from({ length: Math.min(TICKET_MONTH_PARALLEL, months.length) }, worker));
  if (failed) return null;
  return { tickets: parts.flatMap((p) => p[0]), imported: parts.flatMap((p) => p[1]) };
}

/**
 * HTML特殊文字をエスケープ
 * @param {string} str - エスケープ対象文字列
 * @returns {string} エスケープ済み文字列
 */
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? "";
  return div.innerHTML;
}

/**
 * HTML属性用のエスケープ（シングルクォートも対応）
 * @param {string} str - エスケープ対象文字列
 * @returns {string} エスケープ済み文字列
 */
function escapeAttr(str) {
  // 2026-10-16: ダブルクォートもエスケープする。escapeHtml(textContent → innerHTML)は & < > しか変えないため、
  // 以前は属性値の " で属性が切れていた(出走馬表の編集画面の data-extra='{"sex_age":…}' が「{」だけになり、
  // 保存のたびに性齢・斤量が消えていた。2026-10-06〜10-16)
  return escapeHtml(str).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * 日付文字列を「2026/08/24(日)」形式へ。全画面共通の標準日付表示。
 *
 * 2026-09-07統合: 以前は utils.js・prediction.js・races.js がそれぞれ
 * `formatDate` という同名関数をグローバルスコープに定義しており、
 * HTMLのscript読込順によって「2026/08/24(日)」(月日2桁)と
 * 「2026/8/24(日)」(月日1桁)のどちらが有効になるかが変わっていた。
 * その結果、全画面共通の cart.js の日付表示が画面ごとに1桁/2桁で
 * 揺れる不具合があった。月日2桁ゼロ埋め表記へ統一し、各画面固有だった
 * 「年なし(8/24(日))」「年・曜日なし(8/24)」表記は用途別の
 * formatDateMdW / formatDateMd に分けて残す。
 * @param {string} dateStr - YYYY-MM-DD形式(先頭10文字のみ使用)
 * @returns {string} 例: "2026/08/24(日)"。パース不能時は入力をそのまま返す
 */
function formatDate(dateStr) {
  const d = new Date(`${String(dateStr ?? "").slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return String(dateStr ?? "");
  return d.toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short"
  });
}

/**
 * レース条件の「牝馬限定」「ハンデ戦」(2026-11-13 に prediction.js から共通化。予想登録画面の見出し・馬券購入画面と
 * レース管理画面のレース一覧で使う)。class_flags・weight_type は構造化されていない生テキストのため部分一致で見る
 * (docs/design/data-model.md「レース条件の詳細カラム」)。「牡・牝」(牡馬・牝馬とも出られる)は牝馬限定ではない(2026-10-25)。
 * @param {{class_flags?: string, weight_type?: string}} race
 * @returns {{fillyOnly: boolean, handicap: boolean}}
 */
function raceConditionFlags(race) {
  const classFlags = String((race && race.class_flags) || "");
  return {
    fillyOnly: classFlags.includes("牝") && !classFlags.includes("牡"),
    handicap: String((race && race.weight_type) || "").includes("ハンデ") || classFlags.includes("ハンデ"),
  };
}

/** 牝馬限定「牝」・ハンデ戦「H」の印の HTML(どちらでもなければ空文字) */
function raceConditionBadgesHtml(race) {
  const f = raceConditionFlags(race);
  return (
    (f.fillyOnly ? `<span class="race-cond-badge race-cond-filly" title="牝馬限定">牝</span>` : "") +
    (f.handicap ? `<span class="race-cond-badge race-cond-handi" title="ハンデ戦">H</span>` : "")
  );
}

/**
 * 日付文字列を「8/24(日)」形式(年なし)へ。admin.html「未登録レース一覧」用。
 * @param {string} dateStr - YYYY-MM-DD形式(先頭10文字のみ使用)
 * @returns {string} 例: "8/24(日)"。パース不能時は入力をそのまま返す
 */
function formatDateMdW(dateStr) {
  const d = new Date(`${String(dateStr ?? "").slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return String(dateStr ?? "");
  return `${d.getMonth() + 1}/${d.getDate()}(${"日月火水木金土"[d.getDay()]})`;
}

/**
 * 日付文字列を「8/24」形式(年・曜日なし)へ。集計画面のレース別集計名用。
 * @param {string} dateStr - YYYY-MM-DD形式(先頭10文字のみ使用)
 * @returns {string} 例: "8/24"。パース不能時は入力をそのまま返す
 */
function formatDateMd(dateStr) {
  const d = new Date(`${String(dateStr ?? "").slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return String(dateStr ?? "");
  return d.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
}

/**
 * 金額を「¥1,234」形式へ。数値以外・null・undefined は 0 扱い。
 *
 * 2026-09-07追加: `¥${n.toLocaleString()}` の直書きが約35箇所に散在しており、
 * 表記統一と桁区切りの一貫性のため集約した。文字列が渡ってきた場合でも
 * Number() で数値化してから桁区切りするため、"1234" → "¥1,234" になる。
 * @param {number|string|null} n
 * @returns {string} 例: "¥1,234" / "¥-500"
 */
function formatYen(n) {
  return `¥${Number(n || 0).toLocaleString()}`;
}

/**
 * 収支など符号付き金額を「+¥1,234」「¥-500」形式へ。
 * 従来コード(`${v>=0?"+":""}¥${v.toLocaleString()}`)の見た目を維持しており、
 * 負値の「-」は ¥ の後ろに出る(toLocaleString由来)。
 * @param {number|string|null} n
 * @returns {string} 例: "+¥1,234" / "¥-500" / "+¥0"
 */
function formatSignedYen(n) {
  const v = Number(n || 0);
  return `${v >= 0 ? "+" : ""}${formatYen(v)}`;
}

/**
 * 符号付き数値(¥記号なし)を「+1,234」「-500」形式へ。
 * 購入履歴カレンダーの日別収支セル表示用。
 * @param {number|string|null} n
 * @returns {string} 例: "+1,234" / "-500" / "+0"
 */
function formatSignedNum(n) {
  const v = Number(n || 0);
  return `${v >= 0 ? "+" : ""}${v.toLocaleString()}`;
}

/**
 * コース種別(芝/ダート/障害)を1〜2文字に短縮する。
 * @param {string} courseType - "芝"/"ダート"/"障害"のいずれか(またはnull/未入力)
 * @returns {string} "芝"/"ダ"/"障"、該当しなければ空文字
 */
function courseTypeShort(courseType) {
  if (courseType === "芝") return "芝";
  if (courseType === "ダート") return "ダ";
  if (courseType === "障害") return "障";
  return "";
}

/**
 * コース種別・距離のいずれか一方のみ入力の場合でも、入力済みの方だけを表示する
 * 共通関数(2026-08-14・クラスタN-2)。races.js(レース一覧・払戻モーダル)・
 * buy.js(購入画面のレース選択グリッド)の両方から利用する。
 * @param {string} courseType - "芝"/"ダート"/"障害"(またはnull)
 * @param {number} distance - 距離(m。またはnull)
 * @returns {string} 例: "ダ1800m" / "1800m" / "芝" / ""
 */
function formatCourseText(courseType, distance) {
  const parts = [];
  const label = courseTypeShort(courseType);
  if (label) parts.push(label);
  if (distance) parts.push(`${distance}m`);
  return parts.join("");
}

// GET /api/races?index=1(レース一覧用の軽いキャッシュ。2026-10-07追加)の表形式
// { fields: [...], rows: [[...], ...] } をオブジェクトの配列にする。出走馬・払戻は含まれない
// (has_finish_order / has_payout_rates / entry_count / has_unconfirmed_numbers の印だけ)。
// 出走馬等が要るときはレース1件ぶんを GET /api/races/:id で取る。
// guestView: ゲスト画面(guest.html)から呼ぶとき true。ログイン中に開いても、ゲストと同じ一覧(次の開催週末の中央のレース)に
// サーバーが絞る(2026-10-14 ユーザー要望。管理者がゲスト画面を確認したとき全レースが並んでいた)
async function fetchRaceIndex({ guestView = false } = {}) {
  const res = await authedFetch(`/api/races?index=1${guestView ? "&guest=1" : ""}`);
  if (!res.ok) return null;
  const data = await res.json();
  const fields = data.fields || [];
  return (data.rows || []).map((row) => {
    const o = {};
    fields.forEach((f, i) => { o[f] = row[i]; });
    return o;
  });
}

// アプリの入口の分離(2026-10-14。docs/design/app-split.md。サーバー側は functions/api/_lib/app-role.js と同じURL・判定)。
// 予想・擬似購入用(main)・データ検索用(search)・管理者用(admin)。手元(localhost 等)は分けない("all")
const APP_URLS = {
  main: "https://keiba-yosou-app.pages.dev",
  search: "https://keiba-search.pages.dev",
  admin: "https://keiba-admin.pages.dev",
};
function currentAppRole() {
  const h = location.hostname;
  const is = (name) => h === `${name}.pages.dev` || h.endsWith(`.${name}.pages.dev`);
  if (is("keiba-search")) return "search";
  if (is("keiba-admin")) return "admin";
  if (is("keiba-yosou-app")) return "main";
  return "all";
}
// 別のアプリの画面へのリンク。同じアプリ(または手元)ならそのままの相対パス
function appUrl(app, path) {
  const role = currentAppRole();
  return role === "all" || role === app ? path : `${APP_URLS[app]}/${path}`;
}

// 競馬場の表示順(中央4場 → 中央ローカル6場 → 南関東4場 → その他地方。いずれも東から)。
// buy.js の RACE_TRACK_ORDER と同じ並び(buy.js はデータ検索画面で読み込まれないため、
// 全画面共通の utils.js にも置いた。名前の衝突を避けて別名にしている。2026-10-03)。
const TRACK_DISPLAY_ORDER = [
  "東京", "中山", "京都", "阪神",
  "札幌", "函館", "福島", "新潟", "中京", "小倉",
  "船橋", "大井", "川崎", "浦和",
  "門別", "盛岡", "水沢", "名古屋", "笠松", "金沢", "園田", "姫路", "高知", "佐賀",
];
// 百円単位の金額欄(値 = 金額 ÷ 100。後ろに「00円」を固定表示)のキー操作(2026-12-23 リファクタリング。かご・馬券購入画面・おすすめの買い目の予算で共用)。
// 小数点・指数・符号は打てない。↑↓で1ずつ増減(1未満にしない。空欄なら placeholder の数〈無ければ emptyBase〉から)し、onStep(新しい値の文字列) を呼ぶ。
// onEnter を渡せば Enter で呼ぶ
function setupHundredsInputKeys(input, { onStep, onEnter, emptyBase = 1 } = {}) {
  if (!input) return;
  input.addEventListener("keydown", (e) => {
    if ([".", ",", "e", "E", "+", "-"].includes(e.key)) { e.preventDefault(); return; }
    if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); return; }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const cur = input.value.trim() === "" ? Number(input.placeholder) || emptyBase : Number(input.value) || emptyBase;
    input.value = String(Math.max(1, Math.round(cur) + (e.key === "ArrowUp" ? 1 : -1)));
    if (onStep) onStep(input.value);
  });
}

// 中央10場(先頭10個)と、中央かどうか(2026-12-23 リファクタリング。以前は buy.js・data-search.js・stats.js に同じ一覧があった)。
// ES モジュール側の一覧は public/race-class.js の JRA_TRACKS(サーバー・race-sim.js が使う)。並びは違うが同じ10場
const JRA_TRACK_LIST = TRACK_DISPLAY_ORDER.slice(0, 10);
function isJraTrack(track) {
  return JRA_TRACK_LIST.includes(String(track || "").trim());
}
// 一覧に無い競馬場(帯広等)・競馬場不明は末尾。
function trackDisplayOrderIndex(track) {
  const i = TRACK_DISPLAY_ORDER.indexOf(track);
  return i >= 0 ? i : TRACK_DISPLAY_ORDER.length + (track ? 0 : 1);
}
// 中央・地方の絞り込み(2026-10-28 ユーザー要望。馬券購入・購入履歴のカレンダーとその下の一覧)。
// 中央 = JRA の10場(TRACK_DISPLAY_ORDER の先頭10)、地方 = それ以外。競馬場が分からないものはどちらでも出す。
// チェックの状態は両画面で共通にし、この端末のブラウザに覚える(読めない・書けないときは両方入りのまま)。
// 両方を外すことはできない(最後の1つを外そうとしたらチェックを戻す)
const CENTRAL_TRACKS = new Set(TRACK_DISPLAY_ORDER.slice(0, 10));
const REGION_FILTER_STORAGE_KEY = "kb_region_filter";
function loadRegionFilter() {
  try {
    const v = JSON.parse(localStorage.getItem(REGION_FILTER_STORAGE_KEY) || "null");
    if (v && (v.central || v.local)) return { central: Boolean(v.central), local: Boolean(v.local) };
  } catch (_) {
    // 読めなければ両方入り
  }
  return { central: true, local: true };
}
function saveRegionFilter(f) {
  try {
    localStorage.setItem(REGION_FILTER_STORAGE_KEY, JSON.stringify(f));
  } catch (_) {
    // 覚えられなくても、この画面の絞り込みは効く
  }
}
function trackPassesRegionFilter(track, f) {
  if (!track) return true;
  return CENTRAL_TRACKS.has(track) ? f.central : f.local;
}
// container に「中央」「地方」のチェックボックスを置く。変えるたびに onChange(新しい状態) を呼ぶ
function setupRegionFilter(container, onChange) {
  if (!container) return loadRegionFilter();
  const f = loadRegionFilter();
  container.innerHTML = `
    <label class="region-filter-item"><input type="checkbox" data-region="central" ${f.central ? "checked" : ""} />中央</label>
    <label class="region-filter-item"><input type="checkbox" data-region="local" ${f.local ? "checked" : ""} />地方</label>`;
  container.querySelectorAll("input[data-region]").forEach((input) => {
    input.addEventListener("change", () => {
      const next = { ...f, [input.dataset.region]: input.checked };
      if (!next.central && !next.local) {
        input.checked = true; // 両方は外せない
        return;
      }
      Object.assign(f, next);
      saveRegionFilter(f);
      onChange({ ...f });
    });
  });
  return { ...f };
}

// コース種別の表示順(芝 → ダート → 障害 → 不明)。
function courseTypeOrderIndex(courseType) {
  const i = ["芝", "ダート", "障害"].indexOf(courseType);
  return i >= 0 ? i : 3;
}

/**
 * races.payouts に、実際の払戻レート(式別ごとの的中組み合わせ・レートのデータ)が
 * 1件以上含まれているかどうかを判定する共通関数(2026-08-23追加)。
 *
 * races.payouts は式別ごとの払戻レート({tan:[...], fuku:[...], ...})に加えて、
 * JRAレース結果PDFインポートが取消・除外・中止馬を検出した際に
 * `payouts.refunds`(返還対象の馬番・枠番の記録。払戻レートそのものではない)を
 * 保持することがある。以前は `Object.keys(payouts).length > 0` によって
 * 「確定済」を判定していたため、返還対象馬がいるだけで実際の払戻レートが
 * 1件も登録されていないレースでも「確定済」と誤判定される不具合があった
 * (docs/design/payout-refund.md「払戻確定バッジの判定」参照)。
 *
 * この関数は refunds キーを判定対象から除外し、他の式別キーに実際のレート配列
 * (要素数1以上)があるかどうかだけを見る。
 *
 * @param {object|null} payouts - races.payouts (パース済みオブジェクト。null/undefined可)
 * @returns {boolean} 実際の払戻レートが1件以上あればtrue
 */
function hasSettledPayoutRates(payouts) {
  if (!payouts || typeof payouts !== "object") return false;
  // レースの取りやめ(2026-10-23。payouts.race_cancelled。docs/design/payout-refund.md「レースの取りやめ」)も確定とみなす
  if (payouts.race_cancelled === true) return true;
  return Object.keys(payouts).some(
    (k) => k !== "refunds" && Array.isArray(payouts[k]) && payouts[k].length > 0
  );
}

/**
 * 「今日」の日付をローカルタイムゾーン基準でYYYY-MM-DD形式の文字列として返す
 * 共通関数(2026-08-24追加)。
 *
 * 以前は public/app.js(馬券履歴画面)だけがこのロジック(getFullYear/getMonth/getDate
 * によるローカル基準の組み立て)を持っており、public/buy.js(馬券購入画面)は
 * `Date.prototype.toISOString().slice(0,10)`(UTC基準)を使っていた。日本(JST=UTC+9)
 * では日付が変わってから午前9時頃までの間、toISOString()は前日の日付を返してしまうため、
 * この時間帯に「今日」ボタンを押すと画面によって選択される日付がずれる不具合があった。
 * 両画面から本関数を共有することで、「今日」の判定基準を統一する。
 *
 * @param {Date} [date] - 基準にするDateオブジェクト(省略時は現在時刻)
 * @returns {string} 例: "2026-08-24"
 */
function todayDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * 「今日からNヶ月前」の日付をYYYY-MM-DD形式で返す共通関数(2026-09-13追加)。
 * GET /api/races?since= に渡す下限値の算出用(買い目画面・履歴画面の初期表示を
 * 「直近Nヶ月+未来レース全部」に絞るため。docs/design/data-model.md
 * 「GET /api/races の範囲限定」参照)。
 *
 * @param {number} months - 何ヶ月前か
 * @param {Date} [date] - 基準にするDateオブジェクト(省略時は現在時刻)
 * @returns {string} 例: "2026-08-13"
 */
function monthsAgoDateKey(months, date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth() - months, date.getDate());
  return todayDateKey(d);
}

/**
 * モーダル/ダイアログ共通: ESCキー押下時に「キャンセル」ボタンと同じ扱いで
 * (保存せず)閉じるようにする(docs/BACKLOG.md クラスタK対応・2026-08-12)。
 *
 * closeFn には、そのモーダルの既存の「キャンセル/閉じる」ボタンが呼んでいる
 * 処理をそのまま渡すこと(フォーム送信・API呼び出しは行わず、モーダルを
 * hidden にするだけの関数)。modalEl が既に hidden の場合は何もしない。
 *
 * 複数のモーダルが同時に登録されていても、実際に表示中(hidden でない)の
 * ものだけが閉じられるため、通常のUIフロー上想定していない「複数モーダル
 * 同時オープン」が万一発生しても安全に動作する。
 *
 * @param {HTMLElement} modalEl - モーダルのルート要素(hidden属性で表示制御されるもの)
 * @param {Function} closeFn - キャンセル相当の「保存せず閉じる」処理
 */
function registerEscToClose(modalEl, closeFn) {
  if (!modalEl || typeof closeFn !== "function") return;
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (modalEl.hidden) return;
    closeFn();
  });
}

// ---------- iOS Safari の入力欄フォーカス時の自動ズーム抑止(2026-10-01) ----------
// iOS Safari は入力欄をタップすると画面全体を自動ズームする(iPhone SE3で馬券かごの
// 「1点あたり」欄で発生)。viewport に maximum-scale=1.0 を常時付けると自動ズームは止まるが、
// ホーム画面から開いた場合等にピンチズームまで効かなくなった(予想登録画面・馬券購入画面で
// 指摘)ため、入力欄をタップした瞬間だけ maximum-scale=1.0 を付け、フォーカスが外れたら
// 元の viewport に戻す。自動ズームはフォーカス時に判定されるため、focus より前に発火する
// touchstart で付ける。ピンチで拡大した状態で入力欄をタップした場合は等倍に戻る。
(function preventInputAutoZoom() {
  const meta = document.querySelector('meta[name="viewport"]');
  if (!meta) return;
  const baseContent = meta.getAttribute("content") || "width=device-width, initial-scale=1.0";
  const lockedContent = `${baseContent}, maximum-scale=1.0`;
  const FIELD_SELECTOR = 'input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="button"]):not([type="submit"]), select, textarea';
  let restoreTimer = null;

  // ラベル内の文字をタップして入力欄にフォーカスが移る場合も対象にする。
  function fieldFromTarget(target) {
    if (!(target instanceof Element)) return null;
    const direct = target.closest(FIELD_SELECTOR);
    if (direct) return direct;
    const label = target.closest("label");
    return label ? label.querySelector(FIELD_SELECTOR) : null;
  }

  document.addEventListener("touchstart", (e) => {
    if (!fieldFromTarget(e.target)) return;
    clearTimeout(restoreTimer);
    meta.setAttribute("content", lockedContent);
  }, { capture: true, passive: true });

  function isFieldFocused() {
    const el = document.activeElement;
    return !!(el && el.matches && el.matches(FIELD_SELECTOR));
  }

  // 入力欄の上から始めたスクロール等でフォーカスが移らなかった場合は、固定したままに
  // しない(ピンチズームが効かないままになるため)。
  document.addEventListener("touchend", () => {
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(() => {
      if (!isFieldFocused()) meta.setAttribute("content", baseContent);
    }, 500);
  }, { capture: true, passive: true });

  document.addEventListener("focusout", (e) => {
    if (!fieldFromTarget(e.target)) return;
    // 別の入力欄へ続けてフォーカスが移る場合に一瞬解除されて自動ズームが走らないよう、
    // 少し待ってから、どの入力欄にもフォーカスが無ければ戻す。
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(() => {
      if (!isFieldFocused()) meta.setAttribute("content", baseContent);
    }, 300);
  }, true);
})();
