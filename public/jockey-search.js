// データ検索画面「騎手検索」タブ(2026-10-03追加)。仕様は docs/design/data-search.md「騎手検索タブ」。
//   GET /api/data-search/jockeys             … 騎手の全件一覧(タブを初めて開いたときに1回だけ取得)
//   GET /api/data-search/jockey-stats?name=  … 通算・脚質別・年度別・距離別・コース別の成績
// 候補の絞り込み(部分一致)は取得済みの一覧から画面側で行う(入力のたびにAPIを呼ばない)。
// escapeHtml / escapeAttr / formatCourseText は utils.js のものを使う。
// data-search.js のタブ切り替えから jsInit() が1回だけ呼ばれる。

const jsEls = {};
let jsJockeys = null; // [{ name, rides }](騎乗数の降順)。読み込み失敗時は null のまま
let jsLoadToken = 0; // 別の騎手を選び直したら、進行中の取得結果を捨てるための世代番号

const JS_MAX_CANDIDATES = 50;
const JS_YEAR_TABLE_YEARS = 5; // 年度別成績に出す年数(今年を含む)

// 絞り込み用の正規化: NFKC・空白除去・見習い減量記号の除去(サーバー側の名寄せと同じ考え方)。
function jsNorm(s) {
  return String(s ?? "").normalize("NFKC").replace(/^[☆▲△★◇]/, "").replace(/[\s　]+/g, "");
}

function jsPct(v) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : `${(Number(v) * 100).toFixed(1)}%`;
}

// コース別の並び順(2026-10-03): 競馬場(中央→ローカル→南関東→地方。utils.js の
// TRACK_DISPLAY_ORDER)→ 芝/ダート/障害(芝優先)→ 距離(短い順。不明は最後)。
// 当初はAPIが返す騎乗数の降順のまま表示していた。同じ競馬場で一覧に無いもの同士は名前順。
function jsSortCourses(rows) {
  return [...rows].sort((a, b) =>
    trackDisplayOrderIndex(a.track) - trackDisplayOrderIndex(b.track) ||
    String(a.track ?? "").localeCompare(String(b.track ?? ""), "ja") ||
    courseTypeOrderIndex(a.course_type) - courseTypeOrderIndex(b.course_type) ||
    (a.distance ?? Infinity) - (b.distance ?? Infinity)
  );
}

// 通算・脚質別・年度別・コース別で共通の表。labelHead が null なら先頭の見出し列を出さない(通算)。
// 列の並び(2026-10-27変更): 単勝率・連対率・複勝率 → 騎乗数・1着・2着・3着・着外(以前は騎乗数が先で率が後ろ)。
// 2026-12-18: 単勝率・複勝率の後ろに「見込み/差」(単勝人気から見込む率と、実際との差。ポイント)
function jsTableHeadHtml(labelHead) {
  return `
    <thead><tr>
      ${labelHead ? `<th class="js-label-cell">${escapeHtml(labelHead)}</th>` : ""}
      <th>単勝率</th><th title="単勝人気から見込む単勝率と、実際との差(ポイント)">見込み/差</th><th>連対率</th><th>複勝率</th><th title="単勝人気から見込む複勝率と、実際との差(ポイント)">見込み/差</th>
      <th>騎乗数</th><th>1着</th><th>2着</th><th>3着</th><th>着外</th>
    </tr></thead>`;
}

// 見込みと差のセル(上に見込み、下に差。プラスは緑・マイナスは赤)
function jsExpCellHtml(exp, diff) {
  if (exp === null || exp === undefined || diff === null || diff === undefined) return "—";
  const d = diff * 100;
  const cls = d > 0.05 ? "profit-plus" : d < -0.05 ? "profit-minus" : "";
  return `${jsPct(exp)}<br><span class="${cls}">${d > 0 ? "+" : ""}${d.toFixed(1)}</span>`;
}

function jsRowHtml(r, label, attrs = "") {
  return `
      <tr${attrs}>
        ${label !== null ? `<td class="js-label-cell">${escapeHtml(label)}</td>` : ""}
        <td>${jsPct(r.winRate)}</td><td class="js-exp-cell">${jsExpCellHtml(r.expWinRate, r.winDiff)}</td><td>${jsPct(r.quinellaRate)}</td><td>${jsPct(r.showRate)}</td><td class="js-exp-cell">${jsExpCellHtml(r.expShowRate, r.showDiff)}</td>
        <td>${r.rides}</td><td>${r.first}</td><td>${r.second}</td><td>${r.third}</td><td>${r.other}</td>
      </tr>`;
}

function jsTableHtml(labelHead, rows, labelOf) {
  const body = rows.map((r) => jsRowHtml(r, labelHead ? labelOf(r) : null)).join("");
  return `${jsTableHeadHtml(labelHead)}<tbody>${body}</tbody>`;
}

// コース別は競馬場ごとに開閉する(2026-10-28 ユーザー要望)。最初は全部閉じ、閉じている間は競馬場名の行だけ
// (競馬場の集計は出さない)。競馬場名の行を押すとその競馬場のコースの行を出し入れする。1つの表のまま列をそろえる
function jsCourseTableHtml(rows) {
  const groups = [];
  for (const r of jsSortCourses(rows)) {
    const track = r.track || "競馬場不明";
    if (!groups.length || groups[groups.length - 1].track !== track) groups.push({ track, rows: [] });
    groups[groups.length - 1].rows.push(r);
  }
  const body = groups
    .map((g, i) => {
      const head = `
      <tr class="js-track-row"><td colspan="11" class="js-label-cell">
        <button type="button" class="js-track-toggle" data-group="${i}" aria-expanded="false">${escapeHtml(g.track)}</button>
      </td></tr>`;
      const course = (r) => (r.course_type || r.distance ? formatCourseText(r.course_type, r.distance) || "コース不明" : "コース不明");
      return head + g.rows.map((r) => jsRowHtml(r, course(r), ` class="js-course-row" data-group="${i}" hidden`)).join("");
    })
    .join("");
  return `${jsTableHeadHtml("コース")}<tbody>${body}</tbody>`;
}

function jsSetupCourseToggles(table) {
  table.querySelectorAll(".js-track-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const open = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", String(open));
      table.querySelectorAll(`.js-course-row[data-group="${btn.dataset.group}"]`).forEach((tr) => { tr.hidden = !open; });
    });
  });
}

function jsRenderDetail(data) {
  jsEls.detailName.textContent = data.name;
  const p = data.period || {};
  jsEls.detailSub.textContent = p.from && p.to ? `対象期間 ${formatDate(p.from)} 〜 ${formatDate(p.to)}` : "";
  jsEls.totalTable.innerHTML = jsTableHtml(null, [data.total], null);
  // 脚質別(2026-10-27。全期間の通算。その騎乗での最初のコーナーの位置取り)
  jsEls.styleTable.innerHTML = jsTableHtml("脚質", data.byStyle || [], (r) => r.style);
  // 年度別は今年を含む過去5年ぶんだけ出す(2026-10-03。例: 2026年なら2022〜2026年)。
  // 通算・コース別は全期間のまま。今年は端末の日付(日本時間で使う前提)で判定する。
  const fromYear = new Date().getFullYear() - (JS_YEAR_TABLE_YEARS - 1);
  const years = (data.byYear || []).filter((r) => r.year >= fromYear);
  jsEls.yearTable.innerHTML = years.length
    ? jsTableHtml("年度", years, (r) => `${r.year}年`)
    : `<tbody><tr><td>過去${JS_YEAR_TABLE_YEARS}年(${fromYear}年以降)の騎乗データはありません</td></tr></tbody>`;
  // 距離別(2026-12-22。全競馬場の通算。芝 → ダート → 障害、その中は短距離 → 長距離。API が距離帯の順で返す)
  const distRows = [...(data.byDistance || [])].sort((a, b) => courseTypeOrderIndex(a.course_type) - courseTypeOrderIndex(b.course_type));
  jsEls.distanceTable.innerHTML = distRows.length
    ? jsTableHtml("距離", distRows, (r) => `${r.course_type || "不明"} ${r.band}`)
    : "<tbody><tr><td>騎乗データがありません</td></tr></tbody>";
  jsEls.courseTable.innerHTML = jsCourseTableHtml(data.byCourse || []);
  jsSetupCourseToggles(jsEls.courseTable);
  jsEls.detail.hidden = false;
}

async function jsLoadDetail(name) {
  const token = ++jsLoadToken;
  jsEls.searchStatus.textContent = "成績を集計中…";
  try {
    const res = await authedFetch(`/api/data-search/jockey-stats?name=${encodeURIComponent(name)}`);
    if (token !== jsLoadToken) return;
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      jsEls.searchStatus.textContent = err.error || "成績の取得に失敗しました。";
      return;
    }
    const data = await res.json();
    if (token !== jsLoadToken) return;
    jsRenderDetail(data);
    jsEls.searchStatus.textContent = "";
  } catch {
    if (token === jsLoadToken) jsEls.searchStatus.textContent = "成績の取得に失敗しました。";
  }
}

// 候補を「中央」→「地方・<競馬場>」(競馬場の並びは utils.js の TRACK_DISPLAY_ORDER。競馬場不明は最後)に分ける(2026-10-29 ユーザー要望)。
// 区分は一覧API(jockeys.js)の region・track(直近1年の騎乗で決める)。各見出しの中は受け取った順(騎乗数の多い順)
function jsGroupCandidates(list) {
  const groups = new Map(); // 見出し -> { label, order, list }
  for (const j of list) {
    const local = j.region === "local";
    const label = local ? `地方・${j.track || "競馬場不明"}` : "中央";
    const order = local ? 1 + (j.track ? trackDisplayOrderIndex(j.track) : TRACK_DISPLAY_ORDER.length + 1) : 0;
    if (!groups.has(label)) groups.set(label, { label, order, list: [] });
    groups.get(label).list.push(j);
  }
  return [...groups.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label, "ja"));
}

function jsRenderCandidates() {
  const q = jsNorm(jsEls.search.value.trim());
  jsEls.detail.hidden = true;
  jsLoadToken++; // 入力し直したら、表示待ちの成績は捨てる
  if (!jsJockeys) return;
  if (!q) {
    jsEls.resultList.hidden = true;
    jsEls.searchStatus.textContent = `騎手名の一部を入力してください(${jsJockeys.length}人)。`;
    return;
  }
  const matches = jsJockeys.filter((j) => jsNorm(j.name).includes(q));
  if (!matches.length) {
    jsEls.resultList.hidden = true;
    jsEls.searchStatus.textContent = `「${jsEls.search.value.trim()}」に該当する騎手がいません。`;
    return;
  }
  const shown = matches.slice(0, JS_MAX_CANDIDATES);
  jsEls.searchStatus.textContent = `${matches.length}件${matches.length > shown.length ? `(上位${shown.length}件を表示。絞り込んでください)` : ""}`;
  jsEls.resultList.hidden = false;
  jsEls.resultList.innerHTML = jsGroupCandidates(shown)
    .map(
      (g) => `
      <li class="js-group-head">${escapeHtml(g.label)}</li>
      ${g.list.map((j) => `
      <li><button type="button" class="hi-result-btn" data-name="${escapeAttr(j.name)}">
        <span class="hi-result-name">${escapeHtml(j.name)}</span>
        <span class="hi-result-count">${j.rides}騎乗</span>
      </button></li>`).join("")}`
    )
    .join("");
  jsEls.resultList.querySelectorAll(".hi-result-btn").forEach((btn) => {
    btn.addEventListener("click", () => jsLoadDetail(btn.dataset.name));
  });
}

async function jsLoadJockeys() {
  try {
    const res = await authedFetch("/api/data-search/jockeys");
    if (!res.ok) {
      jsEls.searchStatus.textContent = "騎手一覧の取得に失敗しました。ページを再読み込みしてください。";
      return;
    }
    const data = await res.json();
    jsJockeys = data.jockeys || [];
    jsRenderCandidates();
  } catch {
    jsEls.searchStatus.textContent = "騎手一覧の取得に失敗しました。ページを再読み込みしてください。";
  }
}

function jsInit() {
  jsEls.search = document.getElementById("js-search");
  jsEls.searchStatus = document.getElementById("js-search-status");
  jsEls.resultList = document.getElementById("js-result-list");
  jsEls.detail = document.getElementById("js-detail");
  jsEls.detailName = document.getElementById("js-detail-name");
  jsEls.detailSub = document.getElementById("js-detail-sub");
  jsEls.totalTable = document.getElementById("js-total-table");
  jsEls.styleTable = document.getElementById("js-style-table");
  jsEls.yearTable = document.getElementById("js-year-table");
  jsEls.distanceTable = document.getElementById("js-distance-table");
  jsEls.courseTable = document.getElementById("js-course-table");

  jsEls.search.addEventListener("input", jsRenderCandidates);
  jsLoadJockeys();
}
