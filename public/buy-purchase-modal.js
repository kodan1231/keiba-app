// 馬券購入画面: 購入モーダル一式(券種選択・購入方式・馬選択・組み合わせ生成・プレビュー・
// 馬券かごへの追加)。
//
// 2026-09-01: buy.js から分割(トークン消費削減。docs/ROADMAP.md「クラスタI」参照)。
// ESモジュールを使わないクラシックスクリプトのため buy.js とグローバルスコープを
// 共有する。index.html では buy.js の後に読み込む(本ファイルは同期的にbuy.js側の
// 変数を参照しないため厳密な順序依存は無いが、races.js分割との一貫性のためこの順序とする)。
//
// 2026-09-06: 馬券かご機能(docs/ROADMAP.md クラスタF)の導入に伴い、購入ボタンの役割を
// 「即時購入(サーバーへ直接送信)」から「馬券かごへ追加(localStorageへ保存するのみ)」へ
// 変更した。実際の購入確定はカゴ画面(public/cart.js)側で行う。本ファイルは
// public/cart.js が公開するグローバル関数 addToCart() に依存するため、index.html では
// buy-purchase-modal.js より前に cart.js を読み込む必要がある。

let selectedRace = null;
// 買い目欄で個別にチェックを外した組み合わせ(JSON.stringify(combo) のキー)。
// 2026-09-30: 金額入力はかご側へ移したため、以前の組み合わせごとの金額Map
// (comboAmounts)は廃止し、「かごへ入れない買い目」だけを持つ形にした。
let excludedComboKeys = new Set();
// 買い目欄の組み合わせ一覧を展開しているか(初期は要約のみ表示)。
let previewExpanded = false;
// 買い目欄の「1点あたり」の金額(2026-12-08 ユーザー要望。入力欄の値〈百の位以上〉の文字列)。
// 空欄のまま追加してもよい(かご側の既定額 CART_DEFAULT_AMOUNT が入る)。かごへ追加したら空に戻す。
let previewUnitHundreds = "";
let predictionMarks = new Map();

const state = {
  betType: "tan",
  method: "normal",
  normalOrder: [],
  boxSet: new Set(),
  singleSet: new Set(),
  axisSet: new Set(),
  // 三連単2頭軸専用: [1つ目に指定した着順の軸馬, 2つ目に指定した着順の軸馬]。
  // axisSetはチェックした順序(=クリック順)しか分からず着順を特定できないため、
  // 三連単2頭軸(マルチOFF)の組み合わせ生成にはこちらを使う(下記renderPicker/
  // currentCombos参照。2026-09-21、netkeiba実物のUI〈1着軸/2着軸/相手の3列〉との
  // 乖離指摘を受けて追加)。
  axisOrder: [null, null],
  axisPlacement: "12",
  nagashiFixedSlot: 0,
  partnerSet: new Set(),
  axisCount: 1,
  multi: false,
  formationSlots: []
};

const modal = document.getElementById("purchase-modal");
const titleEl = document.getElementById("purchase-dialog-title");
const betButtons = document.getElementById("bet-type-buttons");
const betTypeSection = document.getElementById("bet-type-section");
const raceUnconfirmedBlock = document.getElementById("race-unconfirmed-block");
const methodSection = document.getElementById("method-section");
const methodButtons = document.getElementById("method-buttons");
const methodOptions = document.getElementById("method-options");
const pickerSection = document.getElementById("picker-section");
const pickerArea = document.getElementById("picker-area");
const pickerTitle = document.getElementById("picker-dialog-title");
const previewSection = document.getElementById("preview-section");
const previewArea = document.getElementById("preview-area");
const submitBtn = document.getElementById("submit-btn");
const submitMessage = document.getElementById("submit-message");

const BET_LABELS = {
  tan:"単勝", fuku:"複勝", wakuren:"枠連", umaren:"馬連",
  wide:"ワイド", umatan:"馬単", sanrenpuku:"三連複", sanrentan:"三連単"
};

function resetState() {
  state.betType = "tan";
  state.method = "normal";
  state.normalOrder = [null];
  state.boxSet = new Set();
  state.singleSet = new Set();
  state.axisSet = new Set();
  state.axisOrder = [null, null];
  state.axisPlacement = "12";
  state.nagashiFixedSlot = 0;
  state.partnerSet = new Set();
  state.axisCount = 1;
  state.multi = false;
  state.formationSlots = [];
  excludedComboKeys = new Set();
  previewExpanded = false;
  previewUnitHundreds = "";
}

// 出走馬に枠番・馬番が未確定(null)の馬が1頭でも含まれていれば true。
// 出走馬一覧PDFインポート(枠番なし)の直後はこの状態になりうる(詳細はdocs/DESIGN.md参照)。
// 枠番・馬番が確定するまで、購入(組み合わせの選択)には使えないためガードする。
function hasUnconfirmedEntries(race) {
  return (race.entries || []).length > 0 &&
    race.entries.some((e) => e.horse_number === null || e.horse_number === undefined);
}

async function openPurchase(race) {
  selectedRace = race;
  resetState();

  const unconfirmed = hasUnconfirmedEntries(race);

  // 2026-08-19: ダイアログ見出し(titleEl)と、その下のサマリー行(旧summaryEl)が
  // 全く同じレース情報(競馬場・R番号・レース名)を重複表示していたため、
  // 見出し側のみ残し、冗長だったサマリー行の描画は廃止した(HTML側の
  // #purchase-race-summary要素自体も削除済み)。
  titleEl.textContent = `${race.track} ${race.race_number}R${race.race_name ? ` ${race.race_name}` : ""}`;
  modal.hidden = false;
  document.body.classList.add("modal-open");

  if (raceUnconfirmedBlock) raceUnconfirmedBlock.hidden = !unconfirmed;
  loadPurchasedTickets(race); // 待たない(購入の画面はすぐ出す)

  if (unconfirmed) {
    // 枠番・馬番が未確定のため、購入UI自体を表示しない(案内のみ表示してブロックする)。
    betTypeSection.hidden = true;
    hideDownstream();
    return;
  }

  // 予想印を購入UIへ引き継ぐ。
  predictionMarks = new Map();
  try {
    const res = await authedFetch(`/api/predictions?race_id=${race.id}`);
    if (res.ok) {
      const data = await res.json();
      predictionMarks = new Map();
      for (const x of (data.marks || [])) { const n=Number(x.horse_number); if (!predictionMarks.has(n)) predictionMarks.set(n, []); predictionMarks.get(n).push(x.mark); }
    }
  } catch (_) {}

  // レースの着順 or 払戻が確定済みでも、購入履歴の登録し忘れに対応できるよう
  // 購入自体は引き続きできるようにする(購入UIはブロックしない)。
  // 2026-08-19〜2026-09-30はレース名見出しの横に「確定済」バッジを表示していた
  // (それ以前は案内バナー)が、2026-10-01に不要として廃止した。
  betTypeSection.hidden = false;

  renderBetTypes();
  hideDownstream();

  // B-3: 購入モーダルを開いた直後は単勝を選択済みとし、
  // 通常/ボックス等の方式選択を挟まず馬選択画面まで表示する。
  // 単勝は1頭選択の券種なので、methodSectionは非表示のままにする。
  if (state.betType === "tan") {
    methodSection.hidden = true;
    renderPicker();
  }
}

// このレースの購入済み馬券と取り消し(2026-12-17。docs/design/screens.md「馬券購入画面の購入済み馬券」)。
// 使用量の一時停止で購入履歴画面(全期間の読み込み)が止まっても、ここは1レース分(?race_id=)なので止まらず、取り消せる。
// 買ったレース(purchasedRaceIds。buy.js)のときだけ読む。D1: (user_id, race_id) の索引で、そのレースの購入の行だけ
const purchasedSection = document.getElementById("purchased-section");
async function loadPurchasedTickets(race) {
  if (!purchasedSection) return;
  purchasedSection.hidden = true;
  purchasedSection.innerHTML = "";
  if (!purchasedRaceIds.has(Number(race.id))) return;
  try {
    const [tRes, iRes] = await Promise.all([
      authedFetch(`/api/tickets?race_id=${Number(race.id)}`),
      authedFetch(`/api/ticket-imports?race_id=${Number(race.id)}`),
    ]);
    const tickets = tRes.ok ? await tRes.json().catch(() => []) : [];
    const ip = iRes.ok ? await iRes.json().catch(() => ({})) : {};
    const imported = Array.isArray(ip) ? ip : (ip.items || []);
    if (selectedRace !== race) return; // 読んでいる間に別のレースを開いた
    renderPurchasedTickets(race, [...(Array.isArray(tickets) ? tickets : []), ...imported]);
  } catch (_) {
    // 読めなくても購入はできるようにする
  }
}

function renderPurchasedTickets(race, items) {
  if (!items.length) {
    purchasedSection.hidden = true;
    purchasedSection.innerHTML = "";
    purchasedRaceIds.delete(Number(race.id));
    if (typeof renderGrid === "function") renderGrid();
    return;
  }
  const groups = groupTicketsByGroupId(items);
  purchasedSection.hidden = false;
  purchasedSection.innerHTML = `
    <h3>このレースの購入済み馬券 <span class="group-money">${ticketMoneyText(items)}</span></h3>
    ${groups.map((g, gi) => {
      const first = g[0];
      return `<div class="purchased-group">
        <div class="purchased-group-head">
          <span class="bet-badge">${betTypeLabel(first.bet_type)}</span>
          <span class="method-badge">${methodLabel(first.method)}</span>
          <span class="point-count">${g.length}点</span>
          ${first.imported ? '<span class="import-source-badge">CSV取込</span>' : ""}
          <span class="group-money">${ticketMoneyText(g)}</span>
          <button type="button" class="ghost-btn purchased-cancel-btn" data-gi="${gi}">取り消す</button>
        </div>
        <div class="purchased-group-sels">${g.map((t) => escapeHtml(formatSelections(t.bet_type, t.selections))).join("、")}</div>
      </div>`;
    }).join("")}`;
  purchasedSection.querySelectorAll(".purchased-cancel-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const g = groups[Number(btn.dataset.gi)];
      if (!g) return;
      if (!confirm(`${betTypeLabel(g[0].bet_type)} ${g.length}点(${ticketMoneyText(g)})を取り消しますか？`)) return;
      btn.disabled = true;
      try {
        const normal = g.filter((t) => !t.imported).map((t) => Number(t.id));
        // 通常の購入はまとめて消す(bulk-delete は 90件ずつに分けて消す)。CSV取込分は1件ずつ(1グループは多くて数十点)
        if (normal.length) {
          const res = await authedFetch("/api/tickets/bulk-delete", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: normal }),
          });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "取り消せませんでした");
        }
        for (const t of g.filter((x) => x.imported)) {
          const res = await authedFetch(`/api/ticket-imports/${encodeURIComponent(t.id)}`, { method: "DELETE" });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "取り消せませんでした");
        }
      } catch (e) {
        alert("取り消しに失敗しました: " + (e.message || e));
      }
      await loadPurchasedTickets(race);
    });
  });
}

function hideDownstream() {
  methodSection.hidden = true;
  pickerSection.hidden = true;
  previewSection.hidden = true;
  submitMessage.hidden = true;
}

function closePurchaseModal() {
  // 予想登録画面の「投票」ボタンから来た場合(?from=prediction)は、
  // 購入画面に留まらず元の予想登録画面へ戻す。それ以外は購入画面にとどまる。
  const params = new URLSearchParams(location.search);
  if (params.get("from") === "prediction" && params.get("race")) {
    // モーダルは閉じず(hidden にせず)、オーバーレイを不透明に塗り替えてから
    // 遷移する。先にモーダルを閉じると、予想登録画面の読み込みが終わるまでの
    // 一瞬だけ購入画面が見えてしまうため。
    modal.style.background = "var(--paper)";
    modal.style.backdropFilter = "none";
    const dialog = modal.querySelector(".purchase-dialog");
    if (dialog) dialog.style.visibility = "hidden";
    location.href = `prediction.html?race=${encodeURIComponent(params.get("race"))}`;
    return;
  }
  modal.hidden = true;
  document.body.classList.remove("modal-open");
  document.body.classList.remove("deep-link-purchase"); // 隠していた購入画面本体を表示に戻す
  // 2026-08-16: ファイルリネーム(buy.html→index.html)に伴い、モーダルを閉じた際の
  // URL復帰先も index.html に合わせる(docs/design/screens.md「トップページ(/)の表示について」参照)。
  history.replaceState(null, "", "index.html");
}
document.getElementById("close-purchase-modal").onclick = closePurchaseModal;
// ESCキーでキャンセル相当(保存せず閉じる)にする(docs/BACKLOG.md クラスタK対応)。
// 馬券かごを購入モーダルの上に開いている場合は、ESCでかごだけを閉じる(cart.js側の
// ESC処理が閉じる)。こちらのリスナーが先に走るため、かごが開いていれば何もしない。
registerEscToClose(modal, () => {
  if (typeof isCartOpen === "function" && isCartOpen()) return;
  closePurchaseModal();
});

// 2026-09-30: 購入モーダルは全画面を覆い共通ヘッダーの「かご」ボタンが押せないため、
// モーダル見出しにも馬券かごを開くボタンを置く(かごはモーダルの上に重ねて開く)。
function openCartFromPurchase() {
  if (typeof openCart === "function") openCart();
}
document.getElementById("purchase-cart-btn").onclick = openCartFromPurchase;

function renderBetTypes() {
  betButtons.innerHTML = Object.entries(BET_LABELS)
    .map(([k,v]) => `<button class="choice-button ${state.betType===k ? "selected" : ""}" data-value="${k}" type="button">${v}</button>`)
    .join("");

  betButtons.querySelectorAll("button").forEach(btn => {
    btn.onclick = () => {
      // 単勝⇔複勝(どちらも1頭を選ぶ券種)の切り替えでは、選んだ馬をそのまま引き継ぐ(2026-12-12 ユーザー要望。
      // 以前は切り替えで選択を消していたが、チェックが残って見え、買い目に入らず選び直しが要った)
      const prevSingle = BET_TYPES[state.betType]?.n === 1 ? new Set(state.singleSet) : null;
      state.betType = btn.dataset.value;
      resetBetSelections();
      if (prevSingle && BET_TYPES[state.betType].n === 1) state.singleSet = prevSingle;
      renderBetTypes();
      if (BET_TYPES[state.betType].n === 1) {
        // 単勝・複勝は「通常」を選ばせず、券種選択後すぐ馬選択へ。
        methodSection.hidden = true;
        renderPicker();
      } else {
        renderMethods();
      }
    };
  });
}

function resetBetSelections() {
  const n = BET_TYPES[state.betType].n;
  state.method = "normal";
  state.normalOrder = Array(n).fill(null);
  state.boxSet = new Set();
  state.singleSet = new Set();
  state.axisSet = new Set();
  state.axisOrder = [null, null];
  state.axisPlacement = "12";
  state.nagashiFixedSlot = 0;
  state.partnerSet = new Set();
  state.axisCount = 1;
  state.multi = false;
  state.formationSlots = Array.from({length:n}, () => new Set());
  excludedComboKeys = new Set();
}

function methodsFor() {
  const n = BET_TYPES[state.betType].n;
  if (n === 1) return ["normal"];
  if (state.betType === "sanrentan") return ["normal","box","nagashi","formation"];
  return ["normal","box","nagashi","formation"];
}

function renderMethods() {
  const methods = methodsFor();
  methodSection.hidden = false;
  methodButtons.innerHTML = methods.map(m =>
    `<button class="choice-button ${state.method===m ? "selected" : ""}" data-value="${m}" type="button">${methodLabel(m)}</button>`
  ).join("");

  methodButtons.querySelectorAll("button").forEach(btn => {
    btn.onclick = () => {
      state.method = btn.dataset.value;
      resetMethodSelections();
      renderMethods();
      renderPicker();
    };
  });

  renderMethodOptions();
  renderPicker();
}

function resetMethodSelections() {
  const n = BET_TYPES[state.betType].n;
  state.normalOrder = Array(n).fill(null);
  state.boxSet = new Set();
  state.singleSet = new Set();
  state.axisSet = new Set();
  state.axisOrder = [null, null];
  state.axisPlacement = "12";
  state.nagashiFixedSlot = 0;
  state.partnerSet = new Set();
  state.formationSlots = Array.from({length:n}, () => new Set());
  excludedComboKeys = new Set();
}

function renderMethodOptions() {
  methodOptions.innerHTML = "";
  if (state.method !== "nagashi") return;

  const n = BET_TYPES[state.betType].n;
  const isSanrenpuku = state.betType === "sanrenpuku";
  const isSanrentan = state.betType === "sanrentan";
  // 馬連・馬単・ワイド・枠連は流し＝軸1頭で固定。軸数選択は表示しない。
  const supportsTwoAxis = isSanrenpuku || isSanrentan;

  let html = "";
  if (supportsTwoAxis) {
    html += `
      <div class="inline-options axis-mode-options">
        <label><input type="radio" name="axis-count" value="1" ${state.axisCount===1?"checked":""}> 1頭軸</label>
        <label><input type="radio" name="axis-count" value="2" ${state.axisCount===2?"checked":""}> 2頭軸</label>
      </div>
    `;
  }

  if (state.betType === "umatan" && state.method === "nagashi") {
    html += `
      <div class="inline-options axis-placement-options">
        <label><input type="radio" name="umatan-fixed-slot" value="0" ${state.nagashiFixedSlot===0?"checked":""}> 1着固定</label>
        <label><input type="radio" name="umatan-fixed-slot" value="1" ${state.nagashiFixedSlot===1?"checked":""}> 2着固定</label>
      </div>
    `;
  }

  // 三連単1頭軸の軸の着順(2026-10-01追加。以前は1着固定のみで、2着流し・3着流しが
  // 買えなかった)。マルチONは軸の着順を問わない(全着順を買う)ため出さない。
  if (isSanrentan && state.axisCount === 1 && !state.multi) {
    html += `
      <div class="inline-options axis-placement-options">
        ${[0, 1, 2].map(i =>
          `<label><input type="radio" name="sanrentan-fixed-slot" value="${i}" ${state.nagashiFixedSlot===i?"checked":""}> ${i + 1}着流し</label>`
        ).join("")}
      </div>
    `;
  }

  if (isSanrentan && state.axisCount === 2) {
    html += `
      <div class="inline-options axis-placement-options">
        <label><input type="radio" name="axis-placement" value="12" ${state.axisPlacement==="12"?"checked":""}> 1・2着</label>
        <label><input type="radio" name="axis-placement" value="13" ${state.axisPlacement==="13"?"checked":""}> 1・3着</label>
        <label><input type="radio" name="axis-placement" value="23" ${state.axisPlacement==="23"?"checked":""}> 2・3着</label>
      </div>
    `;
  }

  if (isSanrentan) {
    html += `
      <label class="toggle-option">
        <input type="checkbox" id="multi-toggle" ${state.multi ? "checked" : ""}>
        マルチ
      </label>
    `;
  }

  methodOptions.innerHTML = html;

  methodOptions.querySelectorAll('input[name="axis-count"]').forEach(x => {
    x.onchange = () => {
      state.axisCount = Number(x.value);
      resetMethodSelections();
      state.axisCount = Number(x.value);
      renderMethodOptions();
      renderPicker();
    };
  });

  methodOptions.querySelectorAll('input[name="axis-placement"]').forEach(x => {
    x.onchange = () => {
      state.axisPlacement = x.value;
      // 列見出し(1着軸/2着軸等)がaxisPlacementに依存するため再描画する。
      renderPicker();
    };
  });
  // 馬単・三連単1頭軸の軸の着順。列ラベル(「N着軸」)が変わるため馬選択ごと再描画する。
  methodOptions.querySelectorAll('input[name="umatan-fixed-slot"], input[name="sanrentan-fixed-slot"]').forEach(x => {
    x.onchange = () => {
      state.nagashiFixedSlot = Number(x.value);
      renderPicker();
    };
  });

  // マルチの切り替えで着順オプションの表示有無・列の並び(三連単2頭軸)・列ラベルが
  // 変わるため、オプションと馬選択を再描画する。
  const mt = document.getElementById("multi-toggle");
  if (mt) mt.onchange = () => {
    state.multi = mt.checked;
    renderMethodOptions();
    renderPicker();
  };
}

// 出走取消の印(entries[].scratched。2026-10-15)の馬は行を薄くし、選択欄を押せなくする(disableScratchedInputs)
function horseRow(e, controlHtml, extraRowClass) {
  const mark = (predictionMarks.get(Number(e.horse_number)) || []).join(" ");
  return `
    <div class="bet-horse-row ${mark ? "has-prediction-mark" : ""} ${extraRowClass || ""} ${e.scratched ? "is-scratched" : ""}">
      <span class="mini-waku waku-${e.waku_number||0}">${e.waku_number||"-"}</span>
      <span class="bet-horse-num">${e.horse_number}</span>
      <span class="bet-horse-name">${escapeHtml(e.horse_name||"馬名未登録")}${e.scratched ? `<span class="scratched-badge">取消</span>` : ""}</span>
      <span class="bet-horse-jockey">${escapeHtml(e.jockey||"")}</span>
      <span class="bet-horse-mark">${mark || ""}</span>
      <span class="bet-horse-control">${controlHtml}</span>
    </div>
  `;
}

// ---------- 枠連(枠番で買う) ----------
// 枠連は馬番ではなく枠番(1〜8枠)の組み合わせで買う。選択肢の行は枠ごと(その枠に入る
// 出走馬を併記)にし、state の各Set・normalOrder には馬番ではなく枠番を入れる
// (bindPicker()・resetState()等の既存ロジックをそのまま流用するため)。
// 購入データ(tickets.selections)は horse_number・waku_number の両方に枠番を入れ、
// 馬名・騎手は空にする(CSV取込の枠連が horse_number に枠番を入れている既存の形に揃え、
// 払戻判定〈waku_number参照〉・履歴/かごの表示〈horse_number参照〉をそのまま使えるようにする)。
// 同枠(ゾロ目。例: 3-3)は、その枠に出走馬が2頭以上いる場合のみ買える。

// 枠番ごとの出走馬。枠番が未確定の出走馬が1頭でもいれば null(枠連は購入できない)。
function wakuGroups(race) {
  const entries = race.entries || [];
  if (!entries.length || entries.some((e) => e.waku_number === null || e.waku_number === undefined)) return null;
  const byWaku = new Map();
  for (const e of [...entries].sort((a, b) => Number(a.horse_number) - Number(b.horse_number))) {
    if (!byWaku.has(e.waku_number)) byWaku.set(e.waku_number, []);
    byWaku.get(e.waku_number).push(e);
  }
  return [...byWaku.entries()].sort((a, b) => a[0] - b[0]).map(([waku, list]) => ({ waku, entries: list }));
}

function frameRow(g, controlHtml) {
  const marks = g.entries.flatMap((e) => predictionMarks.get(Number(e.horse_number)) || []).join(" ");
  const horses = g.entries.map((e) => `${e.horse_number} ${escapeHtml(e.horse_name || "")}${e.scratched ? "(取消)" : ""}`).join(" / ");
  // 枠の馬が全頭取消なら、その枠は選べない(2026-10-15)
  const allScratched = g.entries.length > 0 && g.entries.every((e) => e.scratched);
  return `
    <div class="bet-horse-row ${marks ? "has-prediction-mark" : ""} ${allScratched ? "is-scratched" : ""}">
      <span class="mini-waku waku-${g.waku}">${g.waku}</span>
      <span class="bet-horse-num">${g.waku}枠</span>
      <span class="bet-horse-name" title="${horses}">${horses}</span>
      <span class="bet-horse-jockey"></span>
      <span class="bet-horse-mark">${marks}</span>
      <span class="bet-horse-control">${controlHtml}</span>
    </div>
  `;
}

function renderWakurenPicker() {
  const groups = wakuGroups(selectedRace);
  if (!groups) {
    pickerArea.innerHTML = `<p class="buy-hint">枠番が未登録の出走馬がいるため、枠連は購入できません。レース管理で出走馬表の枠番を登録してください。</p>`;
    previewSection.hidden = true;
    return;
  }
  let html;
  if (state.method === "normal") {
    html = groups.map((g) => frameRow(g, [0, 1].map((i) =>
      `<label class="radio-inline"><input type="radio" name="normal-${i}" data-slot="${i}" value="${g.waku}" ${state.normalOrder[i] === g.waku ? "checked" : ""}></label>`
    ).join(""))).join("");
  } else if (state.method === "box") {
    html = groups.map((g) => frameRow(g,
      `<label class="check-inline"><input type="checkbox" class="horse-check" value="${g.waku}" ${state.boxSet.has(g.waku) ? "checked" : ""} aria-label="${g.waku}枠を選択"></label>`
    )).join("");
  } else if (state.method === "nagashi") {
    html = groups.map((g) => {
      const axisControl = `<input type="radio" name="axis-one" class="axis-radio" value="${g.waku}" ${state.axisSet.has(g.waku) ? "checked" : ""}>`;
      const partner = `<input type="checkbox" class="partner-check" value="${g.waku}" ${state.partnerSet.has(g.waku) ? "checked" : ""}>`;
      return frameRow(g, `<label class="control-label">${axisControl}</label><label class="control-label">${partner}</label>`);
    }).join("");
  } else {
    html = groups.map((g) => frameRow(g, [0, 1].map((i) =>
      `<label class="check-inline"><input type="checkbox" class="formation-check" data-slot="${i}" value="${g.waku}" ${state.formationSlots[i].has(g.waku) ? "checked" : ""} aria-label="${selectionLabel("wakuren", i)}"></label>`
    ).join(""))).join("");
  }
  pickerArea.innerHTML = `
    <div class="bet-horse-table-head">
      <span>枠</span><span>枠番</span><span>出走馬</span><span></span><span>印</span>
      <span></span>
    </div>
    <div class="bet-horse-list">${html}</div>
  `;
  disableScratchedInputs();
  bindPicker();
  renderPreview();
}

// 取消の馬(枠連は全頭取消の枠)の行の選択欄を押せなくする(2026-10-15)
function disableScratchedInputs() {
  pickerArea.querySelectorAll(".bet-horse-row.is-scratched input").forEach((i) => { i.disabled = true; i.checked = false; });
}

// 枠連の組み合わせ生成。a,bを枠番とし、同枠(a===b)は出走馬が2頭以上の枠のみ有効。
// 結果は枠番の昇順に正規化し、重複を除く。
function currentWakurenCombos() {
  const groups = wakuGroups(selectedRace);
  if (!groups) return [];
  // 同枠(a===b)は取消を除いて2頭以上いる枠だけ(2026-10-15)
  const size = new Map(groups.map((g) => [g.waku, g.entries.filter((e) => !e.scratched).length]));
  const pairs = (as, bs) => {
    const seen = new Set();
    const out = [];
    for (const a of as) {
      for (const b of bs) {
        if (a === b && (size.get(a) || 0) < 2) continue;
        const c = a <= b ? [a, b] : [b, a];
        const key = c.join(",");
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(c);
      }
    }
    return out.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  };
  if (state.method === "normal") {
    if (state.normalOrder.some((x) => x == null)) return [];
    return pairs([state.normalOrder[0]], [state.normalOrder[1]]);
  }
  if (state.method === "box") {
    const arr = [...state.boxSet];
    return pairs(arr, arr);
  }
  if (state.method === "formation") {
    return pairs([...state.formationSlots[0]], [...state.formationSlots[1]]);
  }
  if (state.method === "nagashi") {
    if (state.axisSet.size !== 1) return [];
    return pairs([...state.axisSet], [...state.partnerSet]);
  }
  return [];
}

// 三連単2頭軸の列見出し。axisPlacement(1・2着/1・3着/2・3着)で選んだ2つの着順を
// そのままラベルにする(netkeiba/JRA実物と同じ「1着軸」「2着軸」等の表記)。
// 戻り値の順序(label1→axisOrder[0]、label2→axisOrder[1])はcurrentCombos()の
// slots組み立てと対応させる(placement==="12"ならaxis[0]=1着,axis[1]=2着、という
// 既存ロジックに合わせる)。
function axisPositionLabels() {
  const placement = state.axisPlacement || "12";
  if (placement === "13") return ["1着軸", "3着軸"];
  if (placement === "23") return ["2着軸", "3着軸"];
  return ["1着軸", "2着軸"];
}

// 流しの馬選択の列定義。kind: "axis"(1頭軸のラジオ)/"pos1"・"pos2"(2頭軸の各軸のラジオ。
// axisOrder[0]/[1]に対応)/"partner"(相手のチェックボックス)。
//
// 2026-10-01: 三連単2頭軸(マルチOFF)は、列を1着・2着・3着の着順どおりに並べ、
// 軸に選んだ着順の列をラジオ、残りの着順の列を相手のチェックボックスにする
// (例: 1・3着 → 「1着軸(ラジオ)/相手(チェック)/3着軸(ラジオ)」)。以前はどの着順を
// 選んでも「左・中=軸のラジオ、右=相手」の並びで、画面上の列と着順が一致していなかった。
// マルチONは軸の着順を問わない(全着順を買う)ため従来どおり「軸・軸・相手」の並び。
// 着順あり券種(馬単・三連単)の1頭軸は「N着軸/相手」の2列ラベル付きにする(相手は軸以外の
// 全着順に入るため、着順ごとに列を分けると同じチェックが2列並ぶだけになるので2列のまま)。
// 着順なし券種の1頭軸はラベル無し2列(従来どおり)。
function nagashiColumns() {
  const def = BET_TYPES[state.betType];
  if (state.axisCount === 2 && (state.betType === "sanrenpuku" || state.betType === "sanrentan")) {
    if (state.betType === "sanrentan" && !state.multi) {
      const p = { "12": [0, 1], "13": [0, 2], "23": [1, 2] }[state.axisPlacement || "12"];
      return [0, 1, 2].map(pos =>
        pos === p[0] ? { kind: "pos1", label: `${pos + 1}着軸` }
        : pos === p[1] ? { kind: "pos2", label: `${pos + 1}着軸` }
        : { kind: "partner", label: "相手" });
    }
    const [l1, l2] = state.betType === "sanrentan" ? axisPositionLabels() : ["軸1", "軸2"];
    return [{ kind: "pos1", label: l1 }, { kind: "pos2", label: l2 }, { kind: "partner", label: "相手" }];
  }
  if (def.ordered) {
    const axisLabel = state.multi ? "軸" : `${state.nagashiFixedSlot + 1}着軸`;
    return [{ kind: "axis", label: axisLabel }, { kind: "partner", label: "相手" }];
  }
  return [{ kind: "axis", label: "" }, { kind: "partner", label: "" }];
}

function nagashiControlHtml(col, e) {
  const n = Number(e.horse_number);
  const name = escapeHtml(e.horse_name || "馬");
  const isPos1 = state.axisOrder[0] === n;
  const isPos2 = state.axisOrder[1] === n;
  const tag = col.label ? `<span class="axis2-check-tag">${col.label}</span>` : "";
  let input;
  if (col.kind === "pos1") {
    input = `<input type="radio" name="axis-pos1" class="axis-pos1-radio" value="${n}" ${isPos1 ? "checked" : ""} ${isPos2 ? "disabled" : ""}>`;
  } else if (col.kind === "pos2") {
    input = `<input type="radio" name="axis-pos2" class="axis-pos2-radio" value="${n}" ${isPos2 ? "checked" : ""} ${isPos1 ? "disabled" : ""}>`;
  } else if (col.kind === "axis") {
    input = `<input type="radio" name="axis-one" class="axis-radio" value="${n}" ${state.axisSet.has(n) ? "checked" : ""}>`;
  } else {
    // 2頭軸は軸に選んだ馬を相手にできない(1頭軸は従来どおり、相手から軸馬を除いて組み合わせる)。
    const disabled = state.axisCount === 2 && (isPos1 || isPos2);
    input = `<input type="checkbox" class="partner-check" value="${n}" ${state.partnerSet.has(n) ? "checked" : ""} ${disabled ? "disabled" : ""}>`;
  }
  if (!col.label) return `<label class="control-label">${input}</label>`;
  return `<label class="check-inline" aria-label="${name}を${col.label}にする">${tag}${input}</label>`;
}

function renderPicker() {
  if (!selectedRace) return;
  pickerSection.hidden = false;
  pickerTitle.textContent = `${BET_LABELS[state.betType]} / ${methodLabel(state.method)}`;

  if (!selectedRace.entries.length) {
    pickerArea.innerHTML = `<p class="buy-hint">出走馬が未登録です。レース管理で出走馬を登録してから購入してください。</p>`;
    previewSection.hidden = true;
    return;
  }

  if (state.betType === "wakuren") {
    renderWakurenPicker();
    return;
  }

  const entries = [...selectedRace.entries].sort((a,b) => Number(a.horse_number)-Number(b.horse_number));
  let html = "";

  if (state.method === "normal") {
    if (BET_TYPES[state.betType].n === 1) {
      html = entries.map(e => horseRow(e,
        `<label class="check-inline"><input type="checkbox" class="single-check" value="${e.horse_number}" ${state.singleSet.has(Number(e.horse_number))?"checked":""} aria-label="${escapeHtml(e.horse_name||"馬")}を選択"></label>`
      )).join("");
    } else {
      html = entries.map(e => horseRow(e,
        Array.from({length:BET_TYPES[state.betType].n}, (_,i) =>
          `<label class="radio-inline"><input type="radio" name="normal-${i}" data-slot="${i}" value="${e.horse_number}" ${state.normalOrder[i]===e.horse_number?"checked":""}></label>`
        ).join("")
      )).join("");
    }
  } else if (state.method === "box") {
    html = entries.map(e => horseRow(e,
      `<label class="check-inline"><input type="checkbox" class="horse-check" value="${e.horse_number}" ${state.boxSet.has(e.horse_number)?"checked":""} aria-label="${escapeHtml(e.horse_name||"馬")}を選択"></label>`
    )).join("");
  } else if (state.method === "nagashi") {
    // 列の並び・ラジオ/チェックの別・ラベルは nagashiColumns() に集約(2026-10-01)。
    const cols = nagashiColumns();
    const rowClass = cols.length === 3 ? "axis2-row axis2-row-3col" : cols[0].label ? "axis2-row" : "";
    html = entries.map(e => horseRow(e, cols.map(col => nagashiControlHtml(col, e)).join(""), rowClass)).join("");
  } else {
    html = entries.map(e => horseRow(e,
      Array.from({length:BET_TYPES[state.betType].n}, (_,i) =>
        `<label class="check-inline"><input type="checkbox" class="formation-check" data-slot="${i}" value="${e.horse_number}" ${state.formationSlots[i].has(e.horse_number)?"checked":""} aria-label="${selectionLabel(state.betType,i)}"></label>`
      ).join("")
    )).join("");
  }

  let axis2HeadColsHtml = "";
  if (state.method === "nagashi") {
    const cols = nagashiColumns();
    if (cols[0].label) {
      axis2HeadColsHtml = `<span class="axis2-head-cols">${cols.map(c => `<span>${c.label}</span>`).join("")}</span>`;
    }
  }
  pickerArea.innerHTML = `
    <div class="bet-horse-table-head">
      <span>枠</span><span>馬番</span><span>馬名</span><span>騎手</span><span>印</span>
      <span>${axis2HeadColsHtml}</span>
    </div>
    <div class="bet-horse-list">${html}</div>
  `;

  disableScratchedInputs();
  bindPicker();
  renderPreview();
}

function bindPicker() {
  pickerArea.querySelectorAll('input[name^="normal-"]').forEach(x =>
    x.onchange = () => {
      state.normalOrder[Number(x.dataset.slot)] = Number(x.value);
      renderPreview();
    }
  );

  pickerArea.querySelectorAll(".single-check").forEach(x =>
    x.onchange = () => {
      x.checked ? state.singleSet.add(Number(x.value)) : state.singleSet.delete(Number(x.value));
      renderPreview();
    }
  );

  pickerArea.querySelectorAll(".horse-check").forEach(x =>
    x.onchange = () => {
      x.checked ? state.boxSet.add(Number(x.value)) : state.boxSet.delete(Number(x.value));
      renderPreview();
    }
  );

  pickerArea.querySelectorAll(".axis-radio").forEach(x =>
    x.onchange = () => {
      state.axisSet = new Set([Number(x.value)]);
      renderPreview();
    }
  );

  // 2頭軸(軸1/軸2/相手の3列。三連複・三連単共通): 軸1・軸2はそれぞれ単一選択。
  // 三連単はクリック順ではなく「どちらの列で選んだか」で着順を確定させるためこの形式が
  // 必須(axisPositionLabels()参照)。三連複は着順の概念が無いため軸1/軸2の区別自体は
  // 組み合わせ生成上意味を持たないが、netkeiba実物に合わせて同じ3列UIにしている。
  // axisSetは他の共通ロジック(相手の除外判定・buildCurrentStructure)が参照しているため、
  // axisOrderの変更のたびに作り直して同期させる。
  pickerArea.querySelectorAll(".axis-pos1-radio").forEach(x =>
    x.onchange = () => {
      const n = Number(x.value);
      state.axisOrder[0] = n;
      state.partnerSet.delete(n);
      state.axisSet = new Set(state.axisOrder.filter((v) => v != null));
      renderPicker();
    }
  );
  pickerArea.querySelectorAll(".axis-pos2-radio").forEach(x =>
    x.onchange = () => {
      const n = Number(x.value);
      state.axisOrder[1] = n;
      state.partnerSet.delete(n);
      state.axisSet = new Set(state.axisOrder.filter((v) => v != null));
      renderPicker();
    }
  );

  pickerArea.querySelectorAll(".partner-check").forEach(x =>
    x.onchange = () => {
      const n = Number(x.value);
      x.checked ? state.partnerSet.add(n) : state.partnerSet.delete(n);
      renderPreview();
    }
  );

  pickerArea.querySelectorAll(".formation-check").forEach(x =>
    x.onchange = () => {
      const i = Number(x.dataset.slot), n = Number(x.value);
      x.checked ? state.formationSlots[i].add(n) : state.formationSlots[i].delete(n);
      renderPreview();
    }
  );
}

function currentCombos() {
  const def = BET_TYPES[state.betType];

  if (state.betType === "wakuren") return currentWakurenCombos();

  if (state.method === "normal") {
    if (def.n === 1) {
      return [...state.singleSet].map(x => [x]);
    }
    if (state.normalOrder.some(x => x == null)) return [];
    return generateCombinations(state.normalOrder.map(x => [x]), def.ordered);
  }

  if (state.method === "box") {
    return generateCombinations(
      Array.from({length:def.n}, () => [...state.boxSet]), def.ordered
    );
  }

  if (state.method === "formation") {
    return generateCombinations(
      state.formationSlots.map(s => [...s]), def.ordered
    );
  }

  if (state.method === "nagashi") {
    // 2頭軸(軸1/軸2/相手の3列)は axisOrder(どちらの列で選んだか)を使う。
    // axisSetのSet反復順はクリック順に依存し列の意味を保証できないため使わない
    // (2026-09-21の設計修正。axisPositionLabels()参照)。1頭軸(axisCount===1)は
    // 従来通りaxisSet(単一選択のaxis-radio)を使う。
    const axis = state.axisCount === 2 ? state.axisOrder.filter((x) => x != null) : [...state.axisSet];
    const partners = [...state.partnerSet].filter(x => !state.axisSet.has(x));

    if (state.axisCount === 1) {
      if (axis.length !== 1) return [];

      if (def.ordered) {
        if (state.multi) return generateAxis1Multi(axis[0], partners);
        // 馬単流しは1着固定/2着固定、三連単1頭軸は1着/2着/3着流しを選択
        // (2026-10-01以前は三連単1頭軸は1着固定のみだった)。
        const fixedSlot = state.nagashiFixedSlot;
        return generateCombinations(slotsForNagashiOrdered(def.n, axis[0], fixedSlot, partners), true);
      }

      return generateCombinations(
        slotsForNagashiUnordered(def.n, axis, partners), false
      );
    }

    if (axis.length !== 2 || partners.length < 1) return [];

    if (state.betType === "sanrenpuku") {
      return generateCombinations([[axis[0]],[axis[1]],partners], false);
    }

    // 三連単2頭軸。マルチONなら2頭＋相手の全着順。
    if (state.multi) return generateAxis2Multi(axis, partners);

    const placement = state.axisPlacement || "12";
    const slots = placement === "13"
      ? [[axis[0]], partners, [axis[1]]]
      : placement === "23"
        ? [partners, [axis[0]], [axis[1]]]
        : [[axis[0]], [axis[1]], partners];
    return generateCombinations(slots, true);
  }

  return [];
}

// 買い目欄の要約行。基本は describeBetStructure()(bettypes.js。かごと共用)だが、
// 着順あり券種の流し(マルチOFF)は軸馬の着順が組み合わせを左右するため、
// structure(軸を昇順ソートして持つ)ではなく state から着順ラベル付きで組み立てる。
function previewSummaryLines(combos) {
  const def = BET_TYPES[state.betType];
  if (state.method === "nagashi" && def.ordered && !state.multi) {
    const partners = [...state.partnerSet].filter(x => !state.axisSet.has(x)).sort((a, b) => a - b);
    let axisLines;
    if (state.axisCount === 2) {
      const [l1, l2] = axisPositionLabels();
      axisLines = [{ label: l1, value: String(state.axisOrder[0]) }, { label: l2, value: String(state.axisOrder[1]) }];
    } else {
      const slot = state.nagashiFixedSlot;
      axisLines = [{ label: `${slot + 1}着軸`, value: String([...state.axisSet][0]) }];
    }
    return [...axisLines, { label: "相手", value: partners.join(",") }];
  }
  return describeBetStructure(state.betType, buildCurrentStructure(), combos);
}

// 2026-09-30: netkeiba風に、買い目欄は初期表示を「要約(方式・馬番構成・点数)」のみとし、
// 「組み合わせを表示」で展開した一覧から買い目を個別に外せる形にした。
// 以前は全組み合わせを常時展開し、各行に金額入力欄を置いていたが、金額はかご側で
// 設定・変更する方式に変更したためモーダルからは金額入力を廃止した
// (docs/design/screens.md「購入画面」参照)。
// 2026-12-08 ユーザー要望: 要約の下に「1点あたり」の金額欄を戻した(全点同じ額。空欄のままかごへ追加してもよく、
// そのときはかごの既定額。組み合わせごとの金額はかごで変える)。
function renderPreview() {
  if (!selectedRace) return;
  const combos = currentCombos();
  previewSection.hidden = combos.length === 0;

  if (!combos.length) {
    previewArea.innerHTML = "";
    submitBtn.disabled = true;
    submitMessage.hidden = true;
    return;
  }

  // 買い目の組み替えで消えた組み合わせの除外指定は捨てる
  // (同じ組み合わせが後で復活したとき、外したまま残っていると気付きにくいため)。
  const keys = new Set(combos.map(c => JSON.stringify(c)));
  for (const k of [...excludedComboKeys]) if (!keys.has(k)) excludedComboKeys.delete(k);

  const map = Object.fromEntries(selectedRace.entries.map(e => [e.horse_number, e]));
  const def = BET_TYPES[state.betType];
  const methodText = methodLabel(state.method) + (state.method === "nagashi" && state.multi ? "(マルチ)" : "");
  const lines = previewSummaryLines(combos);

  previewArea.innerHTML = `
    <div class="preview-summary">
      <label class="preview-master-check" title="この買い目をかごへ追加する">
        <input type="checkbox" id="preview-master-check" aria-label="この買い目をかごへ追加する">
      </label>
      <div class="preview-summary-body">
        <div class="preview-summary-head">
          <span class="bet-badge">${escapeHtml(BET_LABELS[state.betType])}</span>
          <span class="method-badge">${escapeHtml(methodText)}</span>
          <span class="preview-count" id="preview-count"></span>
        </div>
        ${lines.map(l => `
          <div class="preview-summary-line">
            <span class="preview-summary-label">${escapeHtml(l.label)}</span>
            <span class="preview-summary-value">${escapeHtml(l.value)}</span>
          </div>
        `).join("")}
      </div>
    </div>
    <div class="preview-unit-amount">
      <label for="preview-unit-input">1点あたり</label>
      <span class="cart-yen-input"><input type="number" min="1" step="1" inputmode="numeric" id="preview-unit-input"
        value="${escapeAttr(previewUnitHundreds)}" placeholder="${CART_DEFAULT_AMOUNT / 100}"
        aria-label="1点あたりの金額(百円単位)"><span class="cart-yen-suffix">00円</span></span>
      <span class="preview-unit-total" id="preview-unit-total"></span>
    </div>
    <button type="button" class="ghost-btn preview-toggle" id="preview-toggle" aria-expanded="${previewExpanded}">
      ${previewExpanded ? "▾ 組み合わせを閉じる" : "▸ 組み合わせを表示"}
    </button>
    ${previewExpanded ? `
      <div class="preview-combo-list">
        ${combos.map(c => {
          const key = JSON.stringify(c);
          return `
            <label class="preview-combo-row preview-combo-check-row">
              <input type="checkbox" class="preview-combo-check" data-key='${escapeAttr(key)}' ${excludedComboKeys.has(key) ? "" : "checked"}>
              <span class="preview-combo-label">${state.betType === "wakuren"
                ? c.map(w => `${w}枠`).join(" - ")
                : c.map(h => `${h} ${escapeHtml(map[h]?.horse_name || "")}`).join(def.ordered ? " → " : " - ")}</span>
            </label>
          `;
        }).join("")}
      </div>
    ` : ""}
  `;

  document.getElementById("preview-toggle").onclick = () => {
    previewExpanded = !previewExpanded;
    renderPreview();
  };
  // 要約側のチェック(一覧の開閉に関係なく常時表示)。グループ全体をかごへ入れるかどうかの
  // 一括切り替えを兼ねる。一部だけ外しているときは indeterminate(updatePreviewCount参照)。
  // 以前の展開時専用の「すべて選択/すべて解除」ボタンはこのチェックに置き換えた。
  document.getElementById("preview-master-check").onchange = (e) => {
    excludedComboKeys = e.target.checked ? new Set() : new Set(keys);
    renderPreview();
  };

  // 個別チェックの切り替えでは一覧を再描画しない(一覧内のスクロール位置を保つため)。
  // 点数表示とボタンの活性だけを更新する。
  // 金額の入力では一覧を再描画しない(入力中のカーソルを保つため)。合計とボタンの活性だけを更新する
  const unitInput = document.getElementById("preview-unit-input");
  unitInput.addEventListener("keydown", (e) => {
    if ([".", ",", "e", "E", "+", "-"].includes(e.key)) e.preventDefault();
  });
  unitInput.oninput = () => {
    previewUnitHundreds = unitInput.value;
    updatePreviewCount(combos.length);
  };

  previewArea.querySelectorAll(".preview-combo-check").forEach(input => {
    input.onchange = () => {
      input.checked ? excludedComboKeys.delete(input.dataset.key) : excludedComboKeys.add(input.dataset.key);
      updatePreviewCount(combos.length);
    };
  });
  updatePreviewCount(combos.length);

  // 買い目を組み替えた場合、直前の「◯点を馬券かごへ追加しました」メッセージを
  // 引きずらないよう非表示に戻す(ボタンのテキストは常に固定なのでリセット不要)。
  submitMessage.hidden = true;
}

function updatePreviewCount(total) {
  const selected = total - excludedComboKeys.size;
  const el = document.getElementById("preview-count");
  if (el) el.textContent = selected === total ? `${total}点` : `${selected}点(全${total}点中)`;
  const master = document.getElementById("preview-master-check");
  if (master) {
    master.checked = selected === total;
    master.indeterminate = selected > 0 && selected < total;
  }
  // 1点あたりの金額: 空欄は既定額(かご側で入る)。入っていて1以上の整数でなければ追加できない
  const unit = previewUnitAmount();
  const totalEl = document.getElementById("preview-unit-total");
  if (totalEl) {
    totalEl.classList.toggle("is-error", unit === undefined);
    totalEl.textContent = unit === undefined ? "1以上の整数で入力してください"
      : unit === null ? `(空欄なら各${formatYen(CART_DEFAULT_AMOUNT)})`
      : `合計 ${formatYen(unit * selected)}`;
  }
  submitBtn.disabled = selected === 0 || unit === undefined;
}

// 入力欄の1点あたりの金額。空欄は null(かごの既定額)、正しくない値は undefined
function previewUnitAmount() {
  const v = String(previewUnitHundreds ?? "").trim();
  if (v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n * 100 : undefined;
}

// 購入方式(method)の入力構造をそのままJSONで返す(tickets.structureに保存する値)。
// 2026-09-17追加: 保存済みのselections(実際の組み合わせ結果)からの逆算では、
// 着順なし券種のフォーメーションのゾーン分けが復元不可能なため、入力時点でしか
// 分からないこの情報をそのまま持たせる(docs/design/data-model.md
// 「購入方式の入力構造(tickets.structure)」参照)。normalは組み合わせが常に1通りのため
// null(=保存不要)。
function buildCurrentStructure() {
  const sortNums = (arr) => [...arr].sort((a, b) => a - b);
  if (state.method === "box") {
    return { numbers: sortNums([...state.boxSet]) };
  }
  if (state.method === "formation") {
    return { slots: state.formationSlots.map(s => sortNums([...s])) };
  }
  if (state.method === "nagashi") {
    // 枠連は軸と同じ枠を相手にできる(同枠のゾロ目)ため、軸を相手から除外しない。
    const partners = [...state.partnerSet].filter(x => state.betType === "wakuren" || !state.axisSet.has(x));
    const structure = { axis: sortNums([...state.axisSet]), partners: sortNums(partners), multi: !!state.multi };
    // 着順あり券種(馬単・三連単)のマルチOFFは、軸馬を置いた着順を保存する(2026-10-01〜)。
    // axis は昇順ソート済みで着順を持たないため、{ 着順(1始まり): 馬番 } の形で別に持つ。
    // 三連単1頭軸の2着流し・3着流し追加に伴い、履歴で正しい着順を表示するための情報。
    if (BET_TYPES[state.betType].ordered && !state.multi) {
      if (state.axisCount === 2) {
        const p = { "12": [1, 2], "13": [1, 3], "23": [2, 3] }[state.axisPlacement || "12"];
        structure.axis_positions = { [p[0]]: state.axisOrder[0], [p[1]]: state.axisOrder[1] };
      } else {
        structure.axis_positions = { [state.nagashiFixedSlot + 1]: [...state.axisSet][0] };
      }
    }
    return structure;
  }
  return null;
}

// 現在の選択状態(券種・購入方式・馬選択・組み合わせごとの金額)から、
// 馬券かご(cart.js)へ追加する1グループ分のペイロードを組み立てる。
//
// 2026-09-06更新: 馬券かご機能(docs/ROADMAP.md クラスタF)の導入により、この
// モーダルの「購入する」ボタンは直接APIへ送信せず、カゴへ追加するだけの役割に
// 変わった(実際の購入確定はカゴ画面側で行う)。この関数の役割自体は変わらず、
// 引き続き選択状態から送信用ペイロードを組み立てるだけの責務に留める。
// 組み合わせが1つも無い場合は null を返す。
//
// 2026-09-30: 買い目欄で個別に外した組み合わせは含めない。金額は「1点あたり」が入っていればそれを持たせ
// (2026-12-08〜)、空欄ならかご側(addToCart)で既定額を入れる。一部を外した場合は structure(入力構造)と
// 実際の買い目が一致しなくなり、履歴の要約表示が「全点買った」ように見えるため
// structure を null にする(履歴は実際の買い目からの推定表示にフォールバックする)。
function buildCurrentPurchasePayload() {
  const allCombos = currentCombos();
  const combos = allCombos.filter(c => !excludedComboKeys.has(JSON.stringify(c)));
  if (!combos.length) return null;

  const map = Object.fromEntries(selectedRace.entries.map(e => [e.horse_number, e]));
  const unit = previewUnitAmount();
  const payloadCombos = combos.map(c => ({
    ...(unit ? { amount: unit } : {}),
    selections: c.map(h => {
      // 枠連は c の要素が枠番。horse_number・waku_number の両方に枠番を入れる(上記参照)。
      if (state.betType === "wakuren") return { horse_number:h, waku_number:h, horse_name:"", jockey:"" };
      const e = map[h] || {};
      return {
        horse_number:h,
        waku_number:e.waku_number ?? null,
        horse_name:e.horse_name || "",
        jockey:e.jockey || ""
      };
    })
  }));

  return {
    race_id:selectedRace.id,
    race_date:selectedRace.race_date,
    track:selectedRace.track,
    race_number:selectedRace.race_number,
    race_name:selectedRace.race_name,
    bet_type:state.betType,
    method:state.method,
    structure:combos.length === allCombos.length ? buildCurrentStructure() : null,
    combos:payloadCombos
  };
}

// 2026-09-06: 馬券かご機能の導入により、このボタンは「馬券かごへ追加」の役割になった
// (以前はここで直接 POST /api/tickets/bulk していたが、実際の購入確定はカゴ画面
// (cart.js)側の「購入」操作で行う)。カゴへの追加はlocalStorageへの書き込みのみで
// ネットワーク通信を伴わないため、以前あった「購入直後にボタンが再度押せる状態に
// 戻ってしまい二重購入した」という問題はこの操作自体では起こり得ない(同じ内容を
// 誤って二度カゴへ追加しても、カゴ画面でチェックを外す・削除するだけで済むため)。
// 追加後は、続けて別の買い目を選べるよう券種選択からやり直す(選択済みの組み合わせを
// 画面に残したままにすると、内容を変えたつもりが変わっていない、といった混乱の
// もとになるため)。
submitBtn.onclick = () => {
  const purchasePayload = buildCurrentPurchasePayload();
  if (!purchasePayload) return;

  const count = purchasePayload.combos.length;
  const unit = previewUnitAmount();
  // addToCart() は public/cart.js が公開するグローバル関数。カゴ配列(localStorage)へ
  // 常に新規グループとして追加し、ヘッダーバッジの件数表示も更新する。
  addToCart(purchasePayload);

  // 券種選択からやり直す(モーダル自体は開いたまま)。
  resetState();
  renderBetTypes();
  hideDownstream();
  if (state.betType === "tan") {
    methodSection.hidden = true;
    renderPicker();
  }

  // 上記のリセット処理(hideDownstream・renderPreview経由)はいずれも
  // submitMessageを非表示に戻すため、確認メッセージは最後に表示する。
  submitMessage.hidden = false;
  submitMessage.className = "submit-message success";
  submitMessage.innerHTML = `${count}点を馬券かごへ追加しました(各${formatYen(unit || CART_DEFAULT_AMOUNT)}。金額はかごで変更できます)。
    <button type="button" class="ghost-btn submit-message-cart-btn" id="submit-message-cart-btn">馬券かごを見る</button>`;
  document.getElementById("submit-message-cart-btn").onclick = openCartFromPurchase;
};
