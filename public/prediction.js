let races = [];
let selectedRace = null;
let prediction = { marks: [] };
let horseNotes = {};
// 出走各馬の過去成績(race_results 由来)。キーは空白正規化した馬名。
// selectRace() で GET /api/races/:id/horse-history からまとめて取得し、
// renderHorses() より後の applyHorseHistory() で各行の展開パネルへ流し込む。
let horseHistory = {};
// 馬柱表示の「同条件の持ちタイム・上がり」(GET /api/races/:id/horse-best。2026-10-03追加)。
// 馬柱タブを開いたときだけ取得する(出馬表しか見ない場合は通信しない)。
// { raceId, status: "loading"|"done"|"error", data } の形で、どのレースの結果かを持つ。
let horseBest = null;
// 「このレースの購入馬券」欄の開閉状態(group_idごと)。app.jsの.group-card開閉パターンと
// 同じ考え方で、開閉した状態を再描画(selectRace()のたびに呼ばれるrenderPurchasedTickets)
// をまたいで保持する。
let expandedTicketGroups = new Set();
// IPAT風コンパクト表示の下にある「内訳(1点ごとの明細)」の開閉状態(group_idごと)。
// 2026-09-12追加。デフォルトは閉じた状態(app.jsのexpandedBreakdownsと同じ考え方)。
let expandedTicketBreakdowns = new Set();
const emptyState = document.getElementById("prediction-empty");
const panel = document.getElementById("prediction-panel");
const raceHeader = document.getElementById("prediction-race-header");
const horsesEl = document.getElementById("prediction-horses");
const ticketsEl = document.getElementById("prediction-tickets");
const MARKS = ["◎", "○", "▲", "△", "☆", "✓", "消"]; // ✓ は 2026-12-04 追加(ユーザー要望)
// ゲスト閲覧(2026-10-14。guest.html。docs/design/guest.md): 予想印・馬メモ・重賞メモ・勝負レース・購入・購入馬券を出さず、
// それらの取得もしない(サーバー側でもゲストには使えない)。レース未指定なら次の開催週末のレース一覧(guest.js)を出す。
const GUEST_VIEW = document.body.dataset.page === "guest";

// 2026-10-07: レース一覧は軽い一覧(GET /api/races?index=1。日付・競馬場・R等だけ)を取り、
// 出走馬・着順・払戻は開いたレース1件ぶんだけ GET /api/races/:id で取る。以前は GET /api/races で
// 全レース・全出走馬を丸ごと取得しており、開くたびに数MBの通信と、サーバー側でCPU時間上限超過の
// 恐れがあった(docs/design/data-model.md「レース一覧用の軽いキャッシュ」)。
// races の要素は一覧の項目だけ(entries 等は無い)。selectedRace は1件ぶんの完全なレース情報。
let raceLoadToken = 0; // 別のレースへ切り替えたら、取得中の古いレースの結果を捨てるための世代番号

async function fetchRaceDetail(raceId) {
  const res = await authedFetch(`/api/races/${encodeURIComponent(raceId)}`);
  if (!res.ok) return null;
  return res.json();
}

async function loadRaces() {
  const list = await fetchRaceIndex({ guestView: GUEST_VIEW });
  if (!list) {
    showEmpty("レース情報の取得に失敗しました。");
    return;
  }
  races = list;
  const raceId = Number(new URLSearchParams(location.search).get("race"));
  if (!Number.isInteger(raceId) || raceId <= 0) {
    if (GUEST_VIEW) return showGuestRaceList(races);
    showEmpty("レースが指定されていません。レース一覧から対象レースを選択してください。");
    return;
  }
  const token = ++raceLoadToken;
  const detail = races.some(r => Number(r.id) === raceId) ? await fetchRaceDetail(raceId) : null;
  if (token !== raceLoadToken) return;
  if (!detail) {
    if (GUEST_VIEW) return showGuestRaceList(races, "指定されたレースは表示できません(次の開催週末の中央のレースだけ見られます)。");
    showEmpty("指定されたレースが見つかりません。");
    return;
  }
  if (GUEST_VIEW) hideGuestRaceList();
  selectedRace = detail;
  await selectRace();
}

function showEmpty(message) {
  emptyState.hidden = false;
  emptyState.textContent = message;
  panel.hidden = true;
}

// CSVインポートで作成されたレースには出走馬表(馬名)がないことがあるため、
// 予想印とは別に「このレースで購入した馬券」を馬番ベースで一覧表示する。
// 馬名が分からなくても、買い目・購入金額・払戻金額は把握できるようにするため。
async function loadRaceTickets() {
  // 表示中の1レース分だけで足りるため、サーバー側で ?race_id= 絞り込みをかけて呼ぶ
  // (2026-09-29追加。全履歴を毎回読んでいたことがCloudflare WorkersのCPU時間上限
  // 超過の一因になっていたため。docs/design/data-model.md
  // 「GET /api/tickets・GET /api/ticket-imports の範囲限定」参照)。
  const raceId = encodeURIComponent(selectedRace.id);
  const [ticketsRes, importedRes] = await Promise.all([
    authedFetch(`/api/tickets?race_id=${raceId}`),
    authedFetch(`/api/ticket-imports?race_id=${raceId}`),
  ]);
  const tickets = ticketsRes.ok ? await ticketsRes.json() : [];
  const importedPayload = importedRes.ok ? await importedRes.json() : { items: [] };
  const imported = Array.isArray(importedPayload) ? importedPayload : (importedPayload.items || []);
  return [...(Array.isArray(tickets) ? tickets : []), ...(Array.isArray(imported) ? imported : [])];
}

// グループカード(購入方式単位)の開閉をトグルする。app.jsの.group-card-head
// クリック時の挙動(expandedGroups Setの更新・矢印の向き変更)と同じパターン。
function toggleTicketGroup(head) {
  const detail = head.nextElementSibling;
  if (!detail) return;
  const groupId = head.dataset.groupId;
  const nowHidden = !detail.hidden;
  detail.hidden = nowHidden;
  if (nowHidden) expandedTicketGroups.delete(groupId);
  else expandedTicketGroups.add(groupId);
  const arrow = head.querySelector(".expand-arrow");
  if (arrow) arrow.textContent = detail.hidden ? "▸" : "▾";
}

function renderPurchasedTickets(items) {
  if (!items.length) {
    ticketsEl.innerHTML = "";
    ticketsEl.hidden = true;
    return;
  }
  ticketsEl.hidden = false;
  // group_id 単位のグルーピング・金額表示は public/ticket-view.js の共通実装
  // (groupTicketsByGroupId / ticketMoneyText)を使う。
  const groups = groupTicketsByGroupId(items);

  ticketsEl.innerHTML = `
    <div class="prediction-tickets-head">
      <h2 class="prediction-tickets-title">このレースの購入馬券</h2>
      <span class="group-money">${ticketMoneyText(items)}</span>
    </div>
    ${groups
      .map((group) => {
        const first = group[0];
        const groupId = first.group_id;
        // 開閉状態はgroup_idをキーに保持する(通常購入=UUID、CSV取込=import-<id>等、
        // いずれも文字列のため型の不一致は起きない)。デフォルトは閉じた状態。
        const isExpanded = expandedTicketGroups.has(groupId);
        const compactSummary = groupCompactSummaryHtml(first.bet_type, group);
        const isBreakdownExpanded = expandedTicketBreakdowns.has(groupId);
        return `
          <div class="group-card">
            <div class="group-card-head" data-group-id="${escapeAttr(String(groupId))}">
              <span class="expand-arrow">${isExpanded ? "▾" : "▸"}</span>
              <span class="bet-badge">${betTypeLabel(first.bet_type)}</span>
              <span class="method-badge">${methodLabel(first.method)}</span>
              <span class="point-count">${group.length}点</span>
              ${first.imported ? `<span class="import-source-badge">CSV取込</span>` : ""}
              <span class="group-money">${ticketMoneyText(group)}</span>
            </div>
            <div class="group-detail" ${isExpanded ? "" : "hidden"}>
              <div class="ticket-cancel-line"><button type="button" class="ghost-btn ticket-cancel-group-btn" data-group-id="${escapeAttr(String(groupId))}">この${group.length}点を取り消す</button></div>
              ${compactSummary}
              ${compactSummary ? `<button type="button" class="breakdown-toggle-btn" data-group-id="${escapeAttr(String(groupId))}">${isBreakdownExpanded ? "内訳を隠す ▾" : "内訳を見る ▸"}</button>` : ""}
              <div class="group-detail-rows" ${compactSummary && !isBreakdownExpanded ? "hidden" : ""}>
                ${group
                  .map(
                   (t) => `
                  <div class="group-detail-row" data-id="${escapeAttr(String(t.id))}" data-imported="${t.imported ? "1" : "0"}">
                    <div class="sel-line">${formatSelections(t.bet_type, t.selections)}</div>
                    <button type="button" class="ghost-btn ticket-cancel-btn" title="この1点を取り消す">取消</button>
                    ${t.imported
                      ? `<span class="import-source-badge">CSV取込</span><span class="detail-payout">購入${formatYen(t.amount)}${
                          t.payout !== null && t.payout !== undefined
                            ? ` / 払戻${formatYen(t.payout)}`
                            : " / 未確定"
                        }</span>`
                      : `<label class="payout-label">購入額
                          <input type="number" class="amount-edit-input" min="100" step="100" value="${Number(t.amount || 0)}" aria-label="購入金額" />
                        </label>
                        <span class="detail-payout">${
                          t.payout !== null && t.payout !== undefined
                            ? `${t.refunded ? "返還" : "払戻"}${formatYen(t.payout)}`
                            : "未確定"
                        }</span>`
                    }
                  </div>
                `
                  )
                  .join("")}
              </div>
            </div>
          </div>
        `;
      })
      .join("")}
  `;

  ticketsEl.querySelectorAll(".group-card-head[data-group-id]").forEach((head) => {
    head.addEventListener("click", () => toggleTicketGroup(head));
  });

  ticketsEl.querySelectorAll(".breakdown-toggle-btn[data-group-id]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const groupId = btn.dataset.groupId;
      const rows = btn.closest(".group-detail").querySelector(".group-detail-rows");
      const nowHidden = !rows.hidden;
      rows.hidden = nowHidden;
      if (nowHidden) expandedTicketBreakdowns.delete(groupId);
      else expandedTicketBreakdowns.add(groupId);
      btn.textContent = rows.hidden ? "内訳を見る ▸" : "内訳を隠す ▾";
    });
  });

  // 購入の取り消し(2026-12-17。docs/design/screens.md「予想登録画面の購入馬券の取り消し」)。
  // 使用量の一時停止で購入履歴画面(全期間の読み込み)が止まっても、ここは1レース分なので止まらず取り消せる。
  // 通常の購入は bulk-delete(90件ずつに分けて消す)、CSV取込分は1件ずつ DELETE
  const cancelTickets = async (list, label) => {
    if (!list.length || !confirm(`${label}(購入${formatYen(sumTicketAmount(list))})を取り消しますか？`)) return;
    try {
      const normal = list.filter((t) => !t.imported).map((t) => Number(t.id));
      if (normal.length) {
        const res = await authedFetch("/api/tickets/bulk-delete", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: normal }),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "取り消せませんでした");
      }
      for (const t of list.filter((x) => x.imported)) {
        const res = await authedFetch(`/api/ticket-imports/${encodeURIComponent(t.id)}`, { method: "DELETE" });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "取り消せませんでした");
      }
    } catch (e) {
      alert("取り消しに失敗しました: " + (e.message || e));
    }
    renderPurchasedTickets(await loadRaceTickets());
  };
  ticketsEl.querySelectorAll(".ticket-cancel-group-btn").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const list = items.filter((t) => String(t.group_id) === btn.dataset.groupId);
      cancelTickets(list, `${betTypeLabel(list[0]?.bet_type)} ${list.length}点`);
    });
  });
  ticketsEl.querySelectorAll(".ticket-cancel-btn").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const row = btn.closest(".group-detail-row");
      const t = items.find((x) => String(x.id) === row?.dataset.id && (x.imported ? "1" : "0") === row?.dataset.imported);
      if (t) cancelTickets([t], `${betTypeLabel(t.bet_type)} ${formatSelections(t.bet_type, t.selections)}`);
    });
  });

  // 通常購入分の購入金額は、この画面からその場で変更できる。
  // CSV取込分は確定した過去履歴として別APIで管理するため、ここでは編集対象外。
  ticketsEl.querySelectorAll(".amount-edit-input").forEach((input) => {
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("change", async () => {
      const row = input.closest(".group-detail-row");
      const id = row?.dataset.id;
      if (!id || row.dataset.imported === "1") return;

      const ticket = items.find((t) => String(t.id) === String(id));
      if (!ticket) return;

      const newAmount = Number(input.value);
      if (!Number.isInteger(newAmount) || newAmount < 100) {
        input.value = Number(ticket.amount || 0);
        alert("購入金額は100円以上の整数で入力してください。");
        return;
      }

      // 払戻率が既に登録されている場合は、購入金額変更後の払戻額も再計算する。
      // 払戻率が未登録の場合は、既存の未確定状態を維持する。
      let newPayout = ticket.payout ?? null;
      if (selectedRace && selectedRace.payouts && selectedRace.payouts[ticket.bet_type]) {
        newPayout = computeTicketPayout({ ...ticket, amount: newAmount }, selectedRace);
      }

      const res = await authedFetch(`/api/tickets/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: newAmount, payout: newPayout }),
      });

      if (!res.ok) {
        input.value = Number(ticket.amount || 0);
        alert("購入金額の更新に失敗しました。");
        return;
      }

      const updatedItems = await loadRaceTickets();
      renderPurchasedTickets(updatedItems);
    });
  });
}

async function selectRace() {
  emptyState.hidden = true;
  panel.hidden = false;
  renderRaceHeader();
  renderHorses();
  updateResultTab();
  ensureTrackHistory(); // 同競馬場タブを見ていればそのレースの分を取る(2026-12-12)

  if (GUEST_VIEW) {
    // ゲストは自分の予想・メモ・購入を持たない。過去成績(馬柱・展開・時計の元)だけ読む
    prediction = { marks: [] };
    horseNotes = {};
    horseHistory = {};
    applyHorseHistory();
    loadHorseHistory().catch(() => {});
    return;
  }

  const [predRes, noteRes] = await Promise.all([
    authedFetch(`/api/predictions?race_id=${selectedRace.id}`),
    authedFetch(`/api/horse-notes?race_id=${selectedRace.id}`),
  ]);

  // 予想印はDBのprediction_marksを唯一の正とする。
  // APIが失敗した場合だけ、既存entries内のmarkを互換用に読み込む。
  if (predRes.ok) {
    prediction = await predRes.json();
  } else {
    prediction = {
      race_id: selectedRace.id,
      is_key_race: false,
      key_race: "",
      marks: (selectedRace.entries || [])
        .filter(e => MARKS.includes(e.mark))
        .map(e => ({ horse_number: Number(e.horse_number), mark: e.mark }))
    };
  }
  // 勝負レースフラグは selectRace() 冒頭の renderRaceHeader() 初回描画時点では
  // まだ取得できていないため、取得完了後にヘッダーを再描画して反映する。
  // 2026-09-18修正: renderRaceHeader()はraceHeader.innerHTMLを丸ごと再構築し
  // #buy-race-btn要素を作り直すため、この再描画より前に取得したDOM参照へ
  // 後からhref/textContentを設定しても、画面上の(作り直された)要素には反映されず
  // 購入ボタンが常に初期状態(href="#"・初期文言)のまま操作不能になる不具合があった。
  // (2026-10-03以降はボタンの状態設定を renderRaceHeader() 内で毎回行うため、
  //  ここでDOM参照を取り直す必要は無くなった。applyBuyButtonState() 参照)
  renderRaceHeader();

  horseNotes = noteRes.ok ? await noteRes.json() : {};
  applyPrediction();
  applyHorseNotes();

  // 過去成績は完全に独立して読み込む。取得・パースで何が起きても、予想印・馬メモ・
  // 購入導線には影響させない(下の loadRaceTickets と同じ考え方。2026-09-10:
  // 当初は上の Promise.all に含めていたが、エンドポイント応答が非JSONだと
  // await res.json() が throw して applyHorseNotes まで巻き添えで止まる不具合があった)。
  horseHistory = {};
  applyHorseHistory();
  loadHorseHistory().catch(() => {});
  // 重賞メモの有無(ヘッダーの「重賞メモ」ボタンの強調用)も独立して読み込む(2026-10-12)。
  loadGradedNotes();
  // コースメモ(2026-12-04)も独立して読み込む
  loadCourseNote();
  // 購入画面への導線ボタンの状態設定は renderRaceHeader() の中(applyBuyButtonState())で
  // 毎回行う(2026-10-03。下記参照)。

  // 購入馬券セクションは独立して読み込む。ここで失敗しても、予想印の保存や
  // 購入ページへの遷移など他の機能に影響させない。
  loadRaceTickets()
    .then(renderPurchasedTickets)
    .catch(() => { ticketsEl.innerHTML = ""; ticketsEl.hidden = true; });
}

// 「投票」ボタン(#buy-race-btn)のリンク先・文言・見た目を設定する。
// 2026-10-03: renderRaceHeader() はヘッダーを丸ごと作り直すため、ボタンも初期状態
// (href="#"・文言「投票」)で作り直される。以前はこの設定を selectRace() の中で1回だけ
// 行っていたため、勝負レースの切り替え(toggleKeyRace → renderRaceHeader)でヘッダーを
// 描き直すとリンク先が消えて「投票」ボタンが効かなくなり、確定済・購入不可の表示も
// 「投票」に戻ってしまう不具合があった(2026-09-18にも selectRace() 内の再描画で同種の
// 不具合を修正済み)。renderRaceHeader() の末尾から毎回呼ぶことで、どの経路で
// 描き直しても状態が揃うようにした。
function applyBuyButtonState() {
  const buyBtn = document.getElementById("buy-race-btn");
  if (!buyBtn || !selectedRace) return;
  // レースの着順 or 払戻が確定済みの場合でも、購入履歴の登録し忘れに対応できるよう
  // 購入自体は引き続きできるようにする。ボタンのラベルだけ「確定済」に変え、
  // 確定済みであることがひと目でわかるようにする。
  // 2026-08-16: ファイルリネーム(buy.html→index.html)に伴い、購入画面へのリンク先を
  // index.html に更新する(docs/design/screens.md「トップページ(/)の表示について」参照)。
  // from=prediction を付けておくと、購入モーダルを×/ESCで閉じたときに購入画面へ
  // 留まらず、この予想登録画面へ戻る(buy-purchase-modal.js closePurchaseModal 参照)。
  buyBtn.href = `index.html?race=${encodeURIComponent(selectedRace.id)}&from=prediction`;
  // 2026-08-23修正: selectedRace.payoutsに「返還」情報(payouts.refunds。取消・除外・
  // 中止馬の馬番/枠番の記録であり、実際の払戻レートではない)のみが入っている場合に、
  // 誤って「結果確定済」と判定されてしまう不具合があった。実際の払戻レート(式別ごとの
  // データ)が1件以上あるかどうかで判定する共通関数 hasSettledPayoutRates() を使う
  // よう修正した(public/utils.js参照)。
  const settled = !!selectedRace.finish_order || hasSettledPayoutRates(selectedRace.payouts);
  // 出走馬一覧PDFインポート(枠番なし)対応により、枠番・馬番が未確定のレースが存在しうる。
  // 未確定の間は購入できない(購入モーダル側〈buy-purchase-modal.js〉でも、URL直打ち等に
  // 備えて案内を出して購入UIをブロックしている)。
  const hasUnconfirmedNumbers = (selectedRace.entries || []).some((e) => e.horse_number === null || e.horse_number === undefined);
  // 2026-09-30: 購入不可はグレー(is-unavailable)にし、購入画面へ遷移させない
  // (以前は確定済と同じ色で、遷移先の購入モーダルで案内を出して購入をブロックしていた)。
  // <a>のためhrefを外し、aria-disabledとクリック抑止で押せないことを明示する。
  if (hasUnconfirmedNumbers) {
    buyBtn.textContent = "購入不可";
    buyBtn.classList.remove("is-settled");
    buyBtn.classList.add("is-unavailable");
    buyBtn.removeAttribute("href");
    buyBtn.setAttribute("aria-disabled", "true");
    buyBtn.onclick = (e) => e.preventDefault();
    buyBtn.title = "枠番・馬番が確定するまで購入できません";
  } else if (settled) {
    buyBtn.textContent = "確定済";
    buyBtn.classList.add("is-settled");
    buyBtn.title = "このレースは結果確定済みですが、購入履歴の登録は引き続き行えます";
  } else {
    buyBtn.textContent = "投票";
    buyBtn.classList.remove("is-settled");
    buyBtn.removeAttribute("title");
  }
}

// 予想登録画面から購入画面のカレンダーへ戻る手段がなかったため、開催日・競馬場・
// レース番号のセレクトからページ遷移なしで別レースへ切り替えられるようにする。
function racesOnSameDate() {
  return races.filter(r => r.race_date === selectedRace.race_date);
}

async function switchToRace(raceId) {
  if (!races.some(r => Number(r.id) === Number(raceId))) return;
  const token = ++raceLoadToken;
  const detail = await fetchRaceDetail(raceId); // 出走馬等は切り替え先の1件ぶんだけ取る(2026-10-07)
  if (token !== raceLoadToken || !detail) return;
  selectedRace = detail;
  history.replaceState(null, "", `${GUEST_VIEW ? "guest.html" : "prediction.html"}?race=${encodeURIComponent(raceId)}`);
  selectRace();
}

// 指定の開催日・競馬場・レース番号にできるだけ近いレースへ切り替える。
// 優先順: 「日付+競馬場+R」一致 → 「日付+競馬場」一致の先頭R → その日付の先頭レース。
function switchToRaceKeeping(date, track, raceNumber) {
  const onDate = races
    .filter(r => r.race_date === date)
    .sort((a, b) => Number(a.race_number) - Number(b.race_number));
  if (!onDate.length) return;
  const onTrack = onDate.filter(r => r.track === track);
  const pool = onTrack.length ? onTrack : onDate;
  const exact = pool.find(r => Number(r.race_number) === Number(raceNumber));
  switchToRace((exact || pool[0]).id);
}

function renderRaceHeader() {
  const sameDate = racesOnSameDate();
  const dates = [...new Set(races.map(r => r.race_date))].sort();
  const tracks = [...new Set(sameDate.map(r => r.track))];
  const racesForTrack = sameDate
    .filter(r => r.track === selectedRace.track)
    .sort((a, b) => Number(a.race_number) - Number(b.race_number));

  // ヘッダーは2行構成。
  //  1行目: 日付・競馬場名・レース番号(いずれもセレクト。ページ遷移なしで別レースへ
  //         切り替え。日付・競馬場変更時は現在のR番号をできるだけ維持=switchToRaceKeeping)
  //         + 「投票」ボタン(右寄せ。旧「このレースの馬券を購入」)
  //  2行目: レース名・勝負レーストグル・コース情報(芝/ダート+距離)・頭数・
  //         条件バッジ(牝馬限定なら「牝」・ハンデ戦なら「H」)
  // 牝馬限定は class_flags の生テキストに「牝」を含むか、ハンデ戦は weight_type
  // (または class_flags)に「ハンデ」を含むかで判定する(docs/design/data-model.md
  // 「レース条件の詳細カラム」参照。構造化されていない生テキストのため部分一致で見る)。
  // 判定は utils.js の raceConditionFlags(2026-11-13 にレース一覧と共通化)
  const condBadges = raceConditionBadgesHtml(selectedRace);
  // 勝負レースフラグ(prediction.is_key_race)は selectRace() が /api/predictions を
  // 取得し終えるまでは前のレースの値が残っているため、初回描画時は常にOFF扱いにする
  // (取得完了後に renderRaceHeader() を再度呼び直して正しい状態に更新する)。
  // 2026-12-05〜 種類(★・堅・荒・見)。古い応答(key_race 無し)は is_key_race を ★ とみなす
  const keyRace = prediction.race_id === selectedRace.id ? (prediction.key_race ?? (prediction.is_key_race ? "★" : "")) : "";
  raceHeader.innerHTML = `
    <div class="prediction-race-title">
      <select id="prediction-date-select" class="prediction-select" aria-label="開催日を選択">
        ${dates.map(d => `<option value="${escapeAttr(d)}" ${d === selectedRace.race_date ? "selected" : ""}>${escapeHtml(formatDateMdW(d))}</option>`).join("")}
      </select>
      <select id="prediction-track-select" class="prediction-select" aria-label="競馬場を選択">
        ${tracks.map(t => `<option value="${escapeAttr(t)}" ${t === selectedRace.track ? "selected" : ""}>${escapeHtml(t)}</option>`).join("")}
      </select>
      <select id="prediction-racenum-select" class="prediction-select" aria-label="レース番号を選択">
        ${racesForTrack.map(r => `<option value="${r.id}" ${Number(r.id) === Number(selectedRace.id) ? "selected" : ""}>${r.race_number}R</option>`).join("")}
      </select>
      ${GUEST_VIEW ? `<a class="ghost-btn" href="guest.html">一覧へ</a>` : `<a id="buy-race-btn" class="stamp-btn" href="#">投票</a>`}
    </div>
    <div class="prediction-race-meta">
      ${selectedRace.race_name ? `<span class="race-name">${escapeHtml(selectedRace.race_name)}</span>` : ""}
      ${GUEST_VIEW ? "" : keyRaceButtonsHtml(keyRace)}
      ${formatCourseText(selectedRace.course_type, selectedRace.distance) ? `<span class="race-course">${escapeHtml(formatCourseText(selectedRace.course_type, selectedRace.distance))}</span>` : ""}
      <span class="prediction-entry-count">${(() => {
        // 出走取消の印(2026-10-15)の馬は頭数から引いて「取消N」を添える
        const k = selectedRace.entries.filter(e => e && e.scratched).length;
        return k ? `${selectedRace.entries.length - k}頭(取消${k})` : `${selectedRace.entries.length}頭`;
      })()}</span>
      ${condBadges}
      ${selectedRace.graded ? `<a class="race-cond-badge graded-past-link" href="${appUrl("search", `data-search.html?graded=${encodeURIComponent(selectedRace.graded.id)}`)}" target="_blank" rel="noopener" title="データ検索「重賞検索」でこの重賞の過去10年の成績を別タブで開きます">過去のデータ</a>` : ""}
      ${selectedRace.graded && !GUEST_VIEW ? `<button type="button" id="graded-memo-btn" class="race-cond-badge graded-memo-btn ${gradedNotesHaveMemo() ? "has-memo" : ""}" title="この重賞の年ごとのメモ(予想の根拠・結果の振り返り。自分だけに表示)">重賞メモ</button>` : ""}
    </div>
    <div id="course-note-line" class="course-note-line">${courseNoteLineHtml()}</div>
    <span id="prediction-message" class="submit-message" hidden></span>
  `;

  document.getElementById("prediction-date-select").addEventListener("change", (e) => {
    switchToRaceKeeping(e.target.value, selectedRace.track, selectedRace.race_number);
  });
  document.getElementById("prediction-track-select").addEventListener("change", (e) => {
    switchToRaceKeeping(selectedRace.race_date, e.target.value, selectedRace.race_number);
  });
  document.getElementById("prediction-racenum-select").addEventListener("change", (e) => {
    switchToRace(Number(e.target.value));
  });
  raceHeader.querySelector(".key-race-toggle")?.addEventListener("click", () => cycleKeyRace());
  document.getElementById("graded-memo-btn")?.addEventListener("click", openGradedMemo);
  document.getElementById("course-note-line").addEventListener("click", (e) => { if (e.target.closest(".course-note-open")) openCourseNote(); });
  // ボタンは作り直されたばかりで初期状態なので、毎回ここで状態を設定し直す。
  applyBuyButtonState();
}

// 勝負レース(2026-09-12追加。2026-12-05〜 種類を選ぶ: ★・堅・荒・見。docs/design/screens.md「勝負レース(★・堅・荒・見)」)。
// 予想印・予想メモの保存とは独立した専用エンドポイント(PUT /api/predictions/key-race)を使う。
// ボタン1つ。押すたびに なし(☆)→★→堅→荒→見→なし と切り替える(馬券購入画面のレース一覧と同じ)
const KEY_RACE_CYCLE = ["", "★", "堅", "荒", "見"];
const KEY_RACE_TITLES = { "": "勝負レース(なし)", "★": "勝負レース", "堅": "堅いレース", "荒": "荒れそうなレース", "見": "見送るレース" };
function keyRaceButtonsHtml(current) {
  const t = KEY_RACE_TITLES[current] ? current : "";
  return `<button type="button" class="race-cond-badge key-race-toggle ${t ? "active" : ""}" aria-pressed="${Boolean(t)}" title="${KEY_RACE_TITLES[t]}(押すたびに ★→堅→荒→見→なし)">${t || "☆"}</button>`;
}
async function cycleKeyRace() {
  const race = selectedRace;
  const now = prediction.race_id === race.id ? (prediction.key_race ?? (prediction.is_key_race ? "★" : "")) : "";
  const next = KEY_RACE_CYCLE[(Math.max(0, KEY_RACE_CYCLE.indexOf(now)) + 1) % KEY_RACE_CYCLE.length];
  const res = await authedFetch("/api/predictions/key-race", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ race_id: race.id, key_race: next }),
  });
  if (!res.ok) {
    alert("勝負レースの切り替えに失敗しました。");
    return;
  }
  prediction.race_id = race.id;
  prediction.key_race = next;
  prediction.is_key_race = Boolean(next);
  if (selectedRace === race) renderRaceHeader();
}

function renderHorses() {
  // 出走馬一覧PDFインポート(枠番なし)対応により、枠番・馬番が未確定(null)の馬が
  // 混在しうる。馬番でのソートができないため、未確定の馬がいる場合は馬名(五十音)順に
  // フォールバックする(詳細はdocs/design/entries-import.md「出走馬一覧PDFインポート」参照)。
  const hasUnconfirmedNumbers = selectedRace.entries.some((e) => e.horse_number === null || e.horse_number === undefined);
  const entries = hasUnconfirmedNumbers
    ? [...selectedRace.entries].sort((a, b) => String(a.horse_name || "").localeCompare(String(b.horse_name || ""), "ja"))
    : [...selectedRace.entries].sort((a,b) => Number(a.horse_number) - Number(b.horse_number));
  if (!entries.length) {
    horsesEl.innerHTML = `<p class="prediction-no-entries">出走馬が登録されていません。</p>`;
    return;
  }

  horsesEl.innerHTML = entries.map(e => {
    const hasNumber = e.horse_number !== null && e.horse_number !== undefined;
    const n = hasNumber ? Number(e.horse_number) : null;
    // 2026-08-20修正: horseNotesのキーは登録時に空白正規化された馬名のため、
    // 出走馬表側の馬名(e.horse_name)も正規化してから参照する。以前はここで
    // 正規化しておらず、空白の入り方の違いで一致せず「メモありなのに何も
    // 表示されない」不具合があった(docs/DESIGN.md参照)。
    const note = horseNotes[normalizeHorseName(e.horse_name)] || {};
    return `
      <article class="prediction-horse horse-note-card${e.scratched ? " is-scratched" : ""}"
        data-horse-number="${n !== null ? n : ""}"
        data-horse-name="${escapeAttr(e.horse_name || "")}">
        <div class="horse-note-toggle" role="button" tabindex="0">
          <span class="prediction-horse-number waku-tint waku-${e.waku_number || 0}">${n !== null ? n : "-"}</span>
          <span class="prediction-horse-name">
            <span class="prediction-horse-title"><strong>${escapeHtml(e.horse_name || "馬名未登録")}</strong>${e.scratched ? `<span class="scratched-badge">取消</span>` : ""}<span class="pred-pop" data-pop-name="${escapeAttr(normalizeHorseName(e.horse_name || ""))}"></span></span>
            ${(() => {
              // 性齢(sex_age)・負担重量(weight_carried)は出走馬一覧/結果PDFインポートでのみ
              // 入る(手動登録レースには無い)。値がある項目だけを「・」で連結し、馬名の下段に表示する。
              const w = e.weight_carried;
              const meta = [
                e.sex_age ? escapeHtml(String(e.sex_age)) : null,
                (w !== null && w !== undefined && w !== "" && !Number.isNaN(Number(w))) ? `${Number(w).toFixed(1)}kg` : null,
                e.jockey ? escapeHtml(e.jockey) : null,
              ].filter(Boolean).join(" ・ ");
              return meta ? `<small>${meta}</small>` : "";
            })()}
          </span>
          ${GUEST_VIEW ? "" : `<span class="prediction-mark-inline" aria-label="予想印">
            <button type="button" class="horse-memo-btn ${note.memo ? "has-memo" : ""}" ${e.horse_name ? `title="${note.memo ? "この馬のメモがあります" : "この馬のメモを入力"}"` : 'disabled title="馬名が未登録のためメモは使えません"'}>メモ</button>
            <select class="prediction-mark-select" aria-label="予想印を選択" ${hasNumber ? "" : 'disabled title="枠番・馬番確定後に選択できます"'}>
              <option value="">−</option>
              ${MARKS.map(m => `<option value="${m}">${m}</option>`).join("")}
            </select>
          </span>`}
        </div>
        <div class="horse-note-editor" hidden>
          <div class="horse-history"></div>
        </div>
      </article>
    `;
  }).join("");

  // 馬名行のクリックで展開パネル(過去成績のみ。馬メモは「メモ」ボタンのダイアログ)を
  // 開閉する。印セレクト・メモボタンのクリックでは展開を切り替えない
  // (どちらも .prediction-mark-inline 内)。開閉トグルの「＋/−」記号は表示しない
  // (2026-09-10。行ホバーの背景変化で開閉可能なことを示す)。
  horsesEl.querySelectorAll(".horse-note-toggle").forEach(btn => {
    btn.addEventListener("click", (event) => {
      if (event.target.closest(".prediction-mark-inline")) return;
      const card = btn.closest(".horse-note-card");
      const editor = card.querySelector(".horse-note-editor");
      editor.hidden = !editor.hidden;
    });
  });

  // 予想印は1頭につき1つまで。ドロップダウンで選択するとその馬の印を置き換える。
  // 枠番・馬番未確定の馬(select disabled)はそもそもchangeイベントが発火しないため対象外。
  horsesEl.querySelectorAll(".prediction-mark-select").forEach(select => {
    select.addEventListener("click", (event) => event.stopPropagation());
    select.addEventListener("change", () => {
      const card = select.closest(".horse-note-card");
      if (!card.dataset.horseNumber) return; // 念のための二重ガード
      setHorseMark(Number(card.dataset.horseNumber), select.value || "");
    });
  });

  // 「メモ」ボタン: 馬メモのダイアログを開く。
  horsesEl.querySelectorAll(".horse-memo-btn").forEach(btn => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      openHorseMemo(btn.closest(".horse-note-card"));
    });
  });

  // 馬柱タブも同じ出走馬で作り直す(過去走は horseHistory 取得後に applyHorseHistory() から再描画)。
  renderUmabashira();
  applyPredictedPopularity();
}

// 予想印の変更(出馬表・馬柱の両方から呼ぶ)。1頭につき1つまで。両方の表示へ即時反映してから保存する。
async function setHorseMark(n, mark) {
  prediction.marks = (prediction.marks || []).filter(x => Number(x.horse_number) !== n);
  if (mark) {
    prediction.marks.push({ horse_number: n, mark });
  }
  applyPrediction(); // 変更直後に見た目へ反映する(保存を待たず即時反映)
  await savePredictionMarks();
}

// ---------- 馬柱表示(近5走。2026-10-03追加) ----------
// netkeiba の「馬柱」に相当する表。左端の列(馬番・馬名・騎手・予想印)を固定し、
// 前走〜5走前を横に並べる(スマホでは横スクロール)。データは出馬表の過去成績と同じ
// horseHistory(GET /api/races/:id/horse-history。追加の通信なし)。予想印は出馬表と共有する。
// 仕様は docs/design/screens.md「予想登録画面」の「馬柱表示」。
const umabashiraEl = document.getElementById("prediction-umabashira");
const UB_RUNS = 5;
let predictionView = "card"; // "card"(出馬表)/"umabashira"(馬柱)/"umabashira-track"(同競馬場。2026-12-12)/"pace"(実績)/"recommend"(推奨馬。2026-12-12)。レースを切り替えても保つ
// (仮想着順タブ〈"finish"。2026-12-07〜〉は 2026-12-22 にやめ、推奨馬の先頭に移した)
const paceEl = document.getElementById("prediction-pace");
// 2026-12-12: 以前の「展開・時計」タブを「実績」(paceEl: 脚質・補正タイム・騎手)と「推奨馬」(recommendEl: 総合推奨馬)に分けた
const recommendEl = document.getElementById("prediction-recommend");
const isPaceView = () => predictionView === "pace" || predictionView === "recommend";
// 同競馬場タブ(2026-12-12): このレースと同じ競馬場の走だけの馬柱。GET /api/races/:id/horse-history?track=1 をタブを開いたときだけ取る
const umabashiraTrackEl = document.getElementById("prediction-umabashira-track");
let trackHistory = null; // { raceId, status: "loading"|"done"|"error", data }

// 2026-12-12: タブを2段に(上の段「出走馬」「情報」、下の段はその中のタブ)。下の段のボタンは以前の1段のタブのまま(data-view)。
// 上の段を押すと、その中で最後に見ていたタブ(初めは先頭)を開く。上の段の「結果」は結果のあるレースだけ出し、下の段は無い
const VIEW_GROUP = { card: "horses", umabashira: "horses", "umabashira-track": "horses", pace: "info", recommend: "info", result: "result" };
const lastViewOfGroup = { horses: "card", info: "pace", result: "result" };
function setupPredictionViewTabs() {
  document.querySelectorAll(".prediction-group-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      const g = tab.dataset.group;
      const want = document.querySelector(`.prediction-view-tab[data-view="${lastViewOfGroup[g]}"]`);
      const btn = want && (!want.hidden || g === "result") ? want : document.querySelector(`.prediction-sub-tabs[data-group="${g}"] .prediction-view-tab:not([hidden])`);
      btn?.click();
    });
  });
  document.querySelectorAll(".prediction-view-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      predictionView = tab.dataset.view;
      const group = VIEW_GROUP[predictionView] || "horses";
      lastViewOfGroup[group] = predictionView;
      document.querySelectorAll(".prediction-group-tab").forEach(t => {
        const active = t.dataset.group === group;
        t.classList.toggle("active", active);
        t.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll(".prediction-sub-tabs").forEach(n => { n.hidden = n.dataset.group !== group || n.hasAttribute("data-no-sub"); });
      document.querySelectorAll(".prediction-view-tab").forEach(t => {
        const active = t.dataset.view === predictionView;
        t.classList.toggle("active", active);
        t.setAttribute("aria-selected", String(active));
      });
      horsesEl.hidden = predictionView !== "card";
      if (umabashiraEl) umabashiraEl.hidden = predictionView !== "umabashira";
      if (umabashiraTrackEl) umabashiraTrackEl.hidden = predictionView !== "umabashira-track";
      if (paceEl) paceEl.hidden = predictionView !== "pace";
      if (recommendEl) recommendEl.hidden = predictionView !== "recommend";
      if (resultEl) resultEl.hidden = predictionView !== "result";
      ensureRaceResults();
      ensureTrackHistory();
      ensureHorseBest();
      ensureJockeyCourse();
      ensurePaceWeights();
      ensureRaceFactors();
    });
  });
}

// ---------- 結果タブ(2026-10-14追加。docs/design/screens.md「予想登録画面」の「結果タブ」) ----------
// 結果を取り込んだレース(着順か払戻がある)だけタブを出す。全着順は race_results(GET /api/races/:id/results。
// 1レース分〈十数行〉をインデックスで読む)を、結果タブを開いたときだけ1回取る。払戻はレース本体(selectedRace.payouts)。
// race_results が無い古いレースは、着順(finish_order)と出走馬表から分かる範囲だけ出す。
const resultEl = document.getElementById("prediction-result");
let raceResults = null; // { raceId, status: "loading" | "done" | "error", items }

function raceHasResult(race) {
  return !!race && (!!race.finish_order || hasSettledPayoutRates(race.payouts));
}

// レースを切り替えたときに呼ぶ。結果の無いレースでは結果タブを隠し、結果タブを見ていたら出馬表へ戻す。
function updateResultTab() {
  const tab = document.querySelector('.prediction-view-tab[data-view="result"]');
  if (!tab) return;
  const has = raceHasResult(selectedRace);
  tab.hidden = !has;
  const groupTab = document.querySelector('.prediction-group-tab[data-group="result"]');
  if (groupTab) groupTab.hidden = !has;
  if (!has && predictionView === "result") {
    document.querySelector('.prediction-view-tab[data-view="card"]')?.click();
    return;
  }
  ensureRaceResults();
}

function ensureRaceResults() {
  if (!selectedRace || predictionView !== "result" || !resultEl) return;
  const rid = selectedRace.id;
  if (raceResults && raceResults.raceId === rid) { renderRaceResults(); return; }
  raceResults = { raceId: rid, status: "loading", items: [] };
  renderRaceResults();
  authedFetch(`/api/races/${rid}/results`)
    .then(res => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then(data => {
      if (!raceResults || raceResults.raceId !== rid) return;
      raceResults = { raceId: rid, status: "done", items: data.items || [] };
      if (selectedRace && selectedRace.id === rid) renderRaceResults();
    })
    .catch(() => {
      if (!raceResults || raceResults.raceId !== rid) return;
      raceResults = { raceId: rid, status: "error", items: [] };
      if (selectedRace && selectedRace.id === rid) renderRaceResults();
    });
}

const RESULT_STATUS_LABEL = { scratched: "取消", excluded: "除外", stopped: "中止" };

function raceResultRows() {
  if (raceResults?.items?.length) return raceResults.items;
  // race_results が無いレース: 着順(上位の馬番)と出走馬表から作る
  const entries = selectedRace.entries || [];
  const order = Array.isArray(selectedRace.finish_order) ? selectedRace.finish_order : [];
  return order.map((n, i) => {
    const e = entries.find(x => Number(x.horse_number) === Number(n)) || {};
    return { finish_position: i + 1, horse_number: n, waku_number: e.waku_number, horse_name: e.horse_name, jockey: e.jockey, status: "finished" };
  });
}

function raceResultTableHtml(rows) {
  const marks = new Map((prediction.marks || []).map(m => [Number(m.horse_number), m.mark]));
  const wakuOf = (n) => (selectedRace.entries || []).find(x => Number(x.horse_number) === Number(n))?.waku_number;
  const cell = (v) => escapeHtml(v === null || v === undefined || v === "" ? "" : String(v));
  const body = rows.map(r => {
    const n = r.horse_number;
    const waku = r.waku_number ?? wakuOf(n);
    const place = r.status && r.status !== "finished" ? RESULT_STATUS_LABEL[r.status] || "" : r.finish_position;
    const bw = r.body_weight ? `${r.body_weight}${r.body_weight_change ? `(${r.body_weight_change})` : ""}` : "";
    return `<tr class="${r.finish_position && r.finish_position <= 3 ? `result-top result-top-${r.finish_position}` : ""}">
      <td class="result-place">${cell(place)}</td>
      <td>${cell(waku)}</td>
      <td>${cell(n)}</td>
      ${GUEST_VIEW ? "" : `<td class="result-mark">${cell(marks.get(Number(n)))}</td>`}
      <td class="result-horse">${cell(r.horse_name)}</td>
      <td>${cell(r.sex_age)}</td>
      <td>${cell(r.weight_carried)}</td>
      <td>${cell(r.jockey)}</td>
      <td>${cell(r.time_text)}</td>
      <td>${cell(r.margin)}</td>
      <td>${cell(r.corner_positions)}</td>
      <td>${cell(r.final_furlong_time)}</td>
      <td>${cell(r.win_popularity)}</td>
      <td>${cell(bw)}</td>
    </tr>`;
  }).join("");
  return `<div class="table-wrap">
    <table class="horse-history-table result-table">
      <thead><tr><th>着</th><th>枠</th><th>馬番</th>${GUEST_VIEW ? "" : "<th>印</th>"}<th>馬名</th><th>性齢</th><th>斤量</th><th>騎手</th><th>タイム</th><th>着差</th><th>通過</th><th>上り</th><th>人気</th><th>馬体重</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>`;
}

function raceResultPayoutsHtml() {
  const payouts = selectedRace.payouts || {};
  const rows = BET_TYPE_ORDER.filter(bt => Array.isArray(payouts[bt]) && payouts[bt].length).map(bt => {
    const sep = BET_TYPES[bt].ordered ? "→" : "-";
    const items = payouts[bt].map(p => {
      const combo = Array.isArray(p.combo) ? p.combo.join(sep) : "";
      const rate = p.rate !== null && p.rate !== undefined ? `${Number(p.rate).toLocaleString()}円` : "—";
      return `<div class="result-payout-item"><span class="result-payout-combo">${escapeHtml(combo)}</span><span class="result-payout-rate">${escapeHtml(rate)}</span></div>`;
    }).join("");
    return `<tr><th>${escapeHtml(betTypeLabel(bt))}</th><td>${items}</td></tr>`;
  }).join("");
  if (!rows) return "";
  return `<h3 class="result-heading">払戻(100円あたり)</h3>
    <table class="result-payout-table"><tbody>${rows}</tbody></table>`;
}

function renderRaceResults() {
  if (!resultEl || !selectedRace || predictionView !== "result") return;
  if (raceResults?.status === "loading") {
    resultEl.innerHTML = `<p class="ticket-sub">結果を読み込んでいます…</p>`;
    return;
  }
  // レースの取りやめ(2026-10-23。docs/design/payout-refund.md「レースの取りやめ」)
  if (selectedRace.payouts && selectedRace.payouts.race_cancelled === true) {
    resultEl.innerHTML = `<p><b>このレースは取りやめ(競走取り止め)になりました。</b></p>
      <p class="ticket-sub">購入した馬券はすべて返還(払戻=購入額)です。</p>`;
    return;
  }
  const rows = raceResultRows();
  const note = raceResults?.status === "error"
    ? `<p class="ticket-sub">結果の詳細を読み込めませんでした。分かる範囲だけ表示しています。</p>`
    : raceResults?.items?.length ? "" : rows.length ? `<p class="ticket-sub">このレースは着順だけ登録されています。</p>` : "";
  resultEl.innerHTML = `${note}
    ${rows.length ? raceResultTableHtml(rows) : `<p class="ticket-sub">着順はまだ登録されていません。</p>`}
    ${raceResultPayoutsHtml()}`;
}

// 馬柱・展開・時計タブを表示している時だけ、今のレースの持ちタイムを1回取得する(両タブで共用)。
// 取得後に馬柱を描き直す(renderUmabashira() の中で展開・時計タブも描き直す)。
function ensureHorseBest() {
  if (!selectedRace || (predictionView !== "umabashira" && predictionView !== "umabashira-track" && !isPaceView())) return;
  const rid = selectedRace.id;
  if (horseBest && horseBest.raceId === rid) return; // 取得済み・取得中・失敗済み
  horseBest = { raceId: rid, status: "loading", data: null };
  authedFetch(`/api/races/${rid}/horse-best`)
    .then(res => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then(data => {
      if (!horseBest || horseBest.raceId !== rid) return; // 取得中に別レースへ切り替わった
      horseBest = { raceId: rid, status: "done", data };
      if (selectedRace && selectedRace.id === rid) renderUmabashira();
    })
    .catch(() => {
      if (!horseBest || horseBest.raceId !== rid) return;
      horseBest = { raceId: rid, status: "error", data: null };
      if (selectedRace && selectedRace.id === rid) renderUmabashira();
    });
}

// 「持ちタイム」列のセル。同芝ダ・同距離で「同じ競馬場(同場)」と「全競馬場(全場)」の2段に、
// それぞれ最速タイムと最速上がりを出す(2026-10-03。当初は全場のみ)。各段の下にタイムを出した走の
// 「日付・(全場のみ競馬場)・馬場・着順」、上がりが別の走ならその走も「上:」付きで添える。
function ubBestBlockHtml(label, slot, showTrack) {
  const has = slot && (slot.time || slot.last3f);
  const sub = (x, prefix) => {
    if (!x) return "";
    const parts = [formatDateMd(x.race_date), showTrack ? x.track : null, x.track_condition,
      x.finish_position != null ? `${x.finish_position}着` : null]
      .filter(Boolean).map(s => escapeHtml(String(s)));
    return `<div class="ub-line ub-best-sub" title="${escapeAttr(x.race_name || "")}">${prefix}${parts.join(" ")}</div>`;
  };
  if (!has) {
    return `<div class="ub-best-block"><div class="ub-best-label">${escapeHtml(label)}</div><div class="ub-best-none">走なし</div></div>`;
  }
  const sameRun = slot.time && slot.last3f && slot.time.race_date === slot.last3f.race_date && slot.time.race_name === slot.last3f.race_name;
  return `
    <div class="ub-best-block">
      <div class="ub-best-label">${escapeHtml(label)}</div>
      <div class="ub-best-value">${slot.time ? escapeHtml(slot.time.time_text) : "—"}<span class="ub-best-l3f">上${slot.last3f ? Number(slot.last3f.last3f).toFixed(1) : "—"}</span></div>
      ${sub(slot.time || slot.last3f, "")}
      ${slot.time && slot.last3f && !sameRun ? sub(slot.last3f, "上: ") : ""}
    </div>`;
}

// 馬の列の父・母(2026-10-03追加)。horse-best API が返す horses(馬情報マスタ)保存済みの分で、
// 未登録は「不明」。取得中・取得失敗の間は何も出さない(「不明」と誤って見せないため)。
function ubPedigreeHtml(name) {
  const st = horseBest && selectedRace && horseBest.raceId === selectedRace.id ? horseBest : null;
  if (!st || st.status !== "done" || !st.data) return "";
  const p = (st.data.pedigree || {})[name] || {};
  return `<small class="ub-horse-ped"><span>父 ${escapeHtml(p.sire || "不明")}</span><span>母 ${escapeHtml(p.dam || "不明")}</span></small>`;
}

function ubBestCellHtml(name) {
  const st = horseBest && selectedRace && horseBest.raceId === selectedRace.id ? horseBest : null;
  if (!st || st.status === "loading") return `<td class="ub-best ub-best-muted">読み込み中…</td>`;
  if (st.status === "error") return `<td class="ub-best ub-best-muted">取得失敗</td>`;
  if (!st.data || !st.data.condition) return `<td class="ub-best ub-best-muted">—</td>`;
  const b = (st.data.horses || {})[name];
  if (!b) return `<td class="ub-best ub-best-muted">同条件の<br>走なし</td>`;
  const trackLabel = st.data.condition.track ? `同場(${st.data.condition.track})` : "同場";
  return `
    <td class="ub-best">
      ${ubBestBlockHtml(trackLabel, b.track, false)}
      ${ubBestBlockHtml("全場", b.all, true)}
    </td>`;
}

// レースの格(2026-12-15。public/race-class.js。docs/design/race-class.md)。読み込みは裏で行い、読めたら馬柱を描き直す
let raceClassModule = null;
import("./race-class.js").then((m) => {
  raceClassModule = m;
  if (typeof selectedRace !== "undefined" && selectedRace) { renderUmabashira(); if (horseHistory) applyHorseHistory(); }
}).catch(() => {});
function raceClassLabelHtml(r) {
  const info = raceClassModule && raceClassModule.raceClassInfo(r);
  return info ? `<span class="race-class-label">${escapeHtml(info.label)}</span>` : "";
}
// 今回のレースと前走の格の比較(昇級・降級)。前走は全競馬場の馬柱(horseHistory)の前走(2026-12-17。同競馬場タブでもその競馬場の直近ではなく本当の前走と比べる)
function raceClassChangeHtml(prev) {
  if (!raceClassModule || !prev || !selectedRace) return "";
  const c = raceClassModule.classChange(selectedRace, prev);
  return c === "up" ? `<span class="race-class-change up" title="前走より上の格">昇級</span>`
    : c === "down" ? `<span class="race-class-change down" title="前走より下の格">降級</span>` : "";
}

function ubRunCellHtml(r) {
  if (!r) return `<td class="ub-run ub-run-empty"></td>`;
  const statusLabel = { scratched: "取消", excluded: "除外", stopped: "中止" }[r.status];
  const place = statusLabel || (r.finish_position != null ? `${r.finish_position}着` : "—");
  const placeClass = !statusLabel && r.finish_position >= 1 && r.finish_position <= 3 ? `ub-place-${r.finish_position}` : "";
  const num = (v, suffix) => (v !== null && v !== undefined && v !== "" ? `${v}${suffix}` : null);
  const kinryo = (r.weight_carried !== null && r.weight_carried !== undefined && !Number.isNaN(Number(r.weight_carried)))
    ? Number(r.weight_carried).toFixed(1) : null;
  const agari = (r.final_furlong_time !== null && r.final_furlong_time !== undefined && !Number.isNaN(Number(r.final_furlong_time)))
    ? Number(r.final_furlong_time).toFixed(1) : null;
  const bw = r.body_weight !== null && r.body_weight !== undefined
    ? `${r.body_weight}${r.body_weight_change ? `(${r.body_weight_change})` : ""}` : null;
  // 値がある項目だけを空白でつなぐ(取込経路によって欠ける項目があるため)。
  const line = (...parts) => {
    const s = parts.filter(Boolean).map(p => escapeHtml(String(p))).join(" ");
    return s ? `<div class="ub-line">${s}</div>` : "";
  };
  const rival = r.rival && r.rival.horse_name
    ? `<div class="ub-line ub-rival">${escapeHtml(r.rival.horse_name)}${r.rival.margin ? `(${escapeHtml(r.rival.margin)})` : ""}</div>`
    : "";
  return `
    <td class="ub-run ${placeClass}" title="${escapeAttr(r.race_name || "")}">
      <div class="ub-line ub-run-head">${escapeHtml(formatDateMdW(r.race_date))} ${escapeHtml(`${r.track || ""}${r.race_number ? `${r.race_number}R` : ""}`)}</div>
      <div class="ub-line ub-race-name">${raceClassLabelHtml(r)}${escapeHtml(r.race_name || "—")}</div>
      ${line(formatCourseText(r.course_type, r.distance), r.track_condition, r.weather)}
      <div class="ub-place">${escapeHtml(place)}</div>
      ${line(num(r.field_size, "頭"), num(r.horse_number, "番"), num(r.win_popularity, "人"))}
      ${line(r.jockey, kinryo)}
      ${line(r.time_text, agari ? `上${agari}` : null)}
      ${line(r.corner_positions, bw)}
      ${rival}
    </td>`;
}

function renderUmabashira() {
  // 展開・時計タブも同じきっかけ(出走馬・過去走・持ちタイムの更新)で描き直す。
  renderPace();
  renderUmabashiraTrack();
  renderUmabashiraInto(umabashiraEl, horseHistory, ["前走", "2走前", "3走前", "4走前", "5走前"]);
}

// 同競馬場タブ(2026-12-12): 同じ競馬場の走だけの直近5走。取得前・取得中は案内だけ
function renderUmabashiraTrack() {
  if (!umabashiraTrackEl || !selectedRace) return;
  const th = trackHistory && trackHistory.raceId === selectedRace.id ? trackHistory : null;
  const track = selectedRace.track || "同じ競馬場";
  if (!th || th.status !== "done") {
    umabashiraTrackEl.innerHTML = `<p class="pace-none">${th && th.status === "error" ? "読み込めませんでした" : `${escapeHtml(track)}での成績を読み込み中…`}</p>`;
    return;
  }
  renderUmabashiraInto(umabashiraTrackEl, th.data, ["1", "2", "3", "4", "5"].map(n => `${track} ${n}`),
    `<p class="ub-track-note">${escapeHtml(track)}で走ったレースだけを新しい順に最大5走(このレースより前)。${escapeHtml(track)}で走ったことの無い馬は空欄です。</p>`);
}

function ensureTrackHistory() {
  if (!selectedRace || predictionView !== "umabashira-track") return;
  const rid = selectedRace.id;
  if (trackHistory && trackHistory.raceId === rid) { renderUmabashiraTrack(); return; }
  trackHistory = { raceId: rid, status: "loading", data: null };
  renderUmabashiraTrack();
  authedFetch(`/api/races/${rid}/horse-history?track=1`)
    .then(res => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then(data => {
      if (!trackHistory || trackHistory.raceId !== rid) return;
      trackHistory = { raceId: rid, status: "done", data: data && typeof data === "object" ? data : {} };
      if (selectedRace && selectedRace.id === rid) renderUmabashiraTrack();
    })
    .catch(() => {
      if (!trackHistory || trackHistory.raceId !== rid) return;
      trackHistory = { raceId: rid, status: "error", data: null };
      if (selectedRace && selectedRace.id === rid) renderUmabashiraTrack();
    });
}

// el: 描く先、history: 馬名→走の配列(新しい順)、headLabels: 走の列の見出し、note: 表の上の注記(HTML)
function renderUmabashiraInto(el, history, headLabels, note = "") {
  if (!el || !selectedRace) return;
  const hasUnconfirmedNumbers = selectedRace.entries.some((e) => e.horse_number === null || e.horse_number === undefined);
  const entries = hasUnconfirmedNumbers
    ? [...selectedRace.entries].sort((a, b) => String(a.horse_name || "").localeCompare(String(b.horse_name || ""), "ja"))
    : [...selectedRace.entries].sort((a, b) => Number(a.horse_number) - Number(b.horse_number));
  if (!entries.length) {
    el.innerHTML = `<p class="prediction-no-entries">出走馬が登録されていません。</p>`;
    return;
  }
  const head = headLabels.slice(0, UB_RUNS);
  const rows = entries.map(e => {
    const hasNumber = e.horse_number !== null && e.horse_number !== undefined;
    const n = hasNumber ? Number(e.horse_number) : null;
    const runs = history[normalizeHorseName(e.horse_name)] || [];
    const w = e.weight_carried;
    const meta = [
      e.sex_age ? String(e.sex_age) : null,
      (w !== null && w !== undefined && w !== "" && !Number.isNaN(Number(w))) ? `${Number(w).toFixed(1)}kg` : null,
      e.jockey || null,
    ].filter(Boolean).map(s => escapeHtml(s)).join(" ");
    return `
      <tr>
        <th class="ub-horse" scope="row">
          <div class="ub-horse-top">
            <span class="prediction-horse-number waku-tint waku-${e.waku_number || 0}">${n !== null ? n : "-"}</span>
            ${GUEST_VIEW ? "" : `<select class="prediction-mark-select ub-mark-select" data-horse-number="${n !== null ? n : ""}" aria-label="予想印を選択" ${hasNumber ? "" : 'disabled title="枠番・馬番確定後に選択できます"'}>
              <option value="">−</option>
              ${MARKS.map(m => `<option value="${m}">${m}</option>`).join("")}
            </select>`}
          </div>
          <strong class="ub-horse-name">${escapeHtml(e.horse_name || "馬名未登録")}</strong>${e.scratched ? `<span class="scratched-badge">取消</span>` : ""}${raceClassChangeHtml((horseHistory[normalizeHorseName(e.horse_name)] || [])[0])}
          ${meta ? `<small class="ub-horse-meta">${meta}</small>` : ""}
          ${ubPedigreeHtml(normalizeHorseName(e.horse_name))}
        </th>
        ${ubBestCellHtml(normalizeHorseName(e.horse_name))}
        ${Array.from({ length: UB_RUNS }, (_, i) => ubRunCellHtml(runs[i])).join("")}
      </tr>`;
  }).join("");
  el.innerHTML = `${note}
    <div class="ub-scroll">
      <table class="ub-table">
        <thead><tr><th class="ub-horse">馬名</th><th class="ub-best-head">持ちタイム<br><small>${escapeHtml(formatCourseText(selectedRace.course_type, selectedRace.distance) || "同条件")}</small></th>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;

  el.querySelectorAll(".ub-mark-select").forEach(select => {
    select.addEventListener("change", () => {
      if (!select.dataset.horseNumber) return; // 枠番・馬番未確定(disabled)の二重ガード
      setHorseMark(Number(select.dataset.horseNumber), select.value || "");
    });
  });
  applyPrediction();
  // 馬柱を表示中なら持ちタイムを取得する(取得済み・別タブ表示中なら何もしない)。
  ensureHorseBest();
}

// ---------- 展開・時計タブ(2026-10-12追加。docs/design/screens.md「予想登録画面」の「展開・時計」) ----------
// ① 前走の脚質: horseHistory(追加の通信なし)の前走の最初のコーナー通過順位 ÷ 頭数で判定し、
//    脚質ごとに前にいた順で並べる。判定の基準は重賞検索タブ(_lib/graded-race-search.js の runningStyleOf)と同じ。
// ② 持ちタイム順位: 同場・同距離の順位表は2026-10-12に廃止(補正タイム順位〈⑤。全場の走を今回の競馬場に換算〉に含まれるため)。
//    同場の値(horseBest の track)は推奨馬の「展開が有利な馬」で引き続き使う。
const PACE_STYLES = ["逃げ", "先行", "差し", "追込"];

// 前走 = このレースより前で、取消・除外を除いた一番新しい走(取消・除外は走っていないため)。
// horseHistory は新しい順。過去のレースを開いたときは、そのレースより後の走も入っているので日付で除く。
function paceLastRun(runs) {
  const date = String(selectedRace.race_date || "");
  return (runs || []).find(r => r && String(r.race_date || "") < date && r.status !== "scratched" && r.status !== "excluded") || null;
}

// { style, pos, fieldSize, ratio } | null(通過順位・頭数が無い走、前走が無い馬)
function paceStyleOf(run) {
  if (!run) return null;
  const m = String(run.corner_positions ?? "").normalize("NFKC").match(/\d+/);
  const pos = m ? Number(m[0]) : 0;
  const fieldSize = Number(run.field_size) || 0;
  if (!pos || !fieldSize) return null;
  const ratio = pos / fieldSize;
  const style = pos === 1 ? "逃げ" : ratio <= 1 / 3 ? "先行" : ratio <= 2 / 3 ? "差し" : "追込";
  return { style, pos, fieldSize, ratio };
}

// 出走取消の印(2026-10-15)の馬は展開・時計タブの対象から外す(サーバーの採点も外している)
function paceEntries() {
  return (selectedRace.entries || []).filter(e => e && e.horse_name && !e.scratched);
}

function paceHorseLabelHtml(e) {
  const hasNumber = e.horse_number !== null && e.horse_number !== undefined;
  return `<span class="prediction-horse-number waku-tint waku-${e.waku_number || 0}">${hasNumber ? Number(e.horse_number) : "-"}</span><span class="pace-horse-name">${escapeHtml(e.horse_name)}</span>`;
}

const paceNumberOf = (e) => (e.horse_number === null || e.horse_number === undefined ? 999 : Number(e.horse_number));

function paceStyleSectionHtml(entries) {
  const groups = new Map([...PACE_STYLES, "不明"].map(s => [s, []]));
  for (const e of entries) {
    const run = paceLastRun(horseHistory[normalizeHorseName(e.horse_name)]);
    const st = paceStyleOf(run);
    groups.get(st ? st.style : "不明").push({ e, run, st });
  }
  for (const [style, list] of groups) {
    list.sort((a, b) => (style === "不明" ? 0 : a.st.ratio - b.st.ratio || a.st.pos - b.st.pos) || paceNumberOf(a.e) - paceNumberOf(b.e));
  }
  const rows = [...groups].filter(([style, list]) => list.length || style !== "不明").map(([style, list]) => `
    <div class="pace-style-row">
      <span class="pace-style-label pace-style-${PACE_STYLES.indexOf(style)}">${escapeHtml(style)}<small>${list.length}頭</small></span>
      <div class="pace-style-horses">
        ${list.length ? list.map(({ e, run, st }) => `
          <span class="pace-chip" title="${escapeAttr(run ? `${formatDateMd(run.race_date)} ${run.track || ""} ${run.race_name || ""} 通過 ${run.corner_positions || "—"}` : "前走なし")}">
            ${paceHorseLabelHtml(e)}${st ? `<small class="pace-chip-sub">${st.pos}/${st.fieldSize}</small>` : `<small class="pace-chip-sub">${run ? "通過なし" : "前走なし"}</small>`}
          </span>`).join("") : `<span class="pace-none">—</span>`}
      </div>
    </div>`).join("");
  return `
    <h3 class="pace-heading">前走の脚質</h3>
    <div class="pace-style-list">${rows}</div>`;
}

// ③ 騎手の同コース成績(2026-10-12追加): GET /api/data-search/jockey-course。展開・時計タブを開いたときに
//    レースごとに1回だけ取得する。最初は馬番順、見出しの「騎乗」「単勝率」「複勝率」で並べ替え(レースを切り替えても保つ)。
let jockeyCourse = null; // { raceId, status: "loading"|"done"|"error"|"paused", data }
let paceJockeySort = "number"; // "number" | "rides" | "win" | "show" | "windiff" | "showdiff"(差の順。2026-12-18)

// 人気から見込む率と実際との差のセル(2026-12-18。騎手の同コース成績)。上に見込み、下に差(ポイント。プラスは緑・マイナスは赤)
function paceExpCellHtml(exp, diff) {
  if (exp === null || exp === undefined || diff === null || diff === undefined) return "—";
  const d = diff * 100;
  const cls = d > 0.05 ? "profit-plus" : d < -0.05 ? "profit-minus" : "";
  return `${pacePct(exp)}<br><span class="${cls}">${d > 0 ? "+" : ""}${d.toFixed(1)}</span>`;
}

function ensureJockeyCourse() {
  if (!selectedRace || !isPaceView()) return;
  const rid = selectedRace.id;
  if (jockeyCourse && jockeyCourse.raceId === rid) return; // 取得済み・取得中・失敗済み
  jockeyCourse = { raceId: rid, status: "loading", data: null };
  authedFetch(`/api/data-search/jockey-course?race_id=${encodeURIComponent(rid)}`)
    .then(res => {
      if (res.status === 503) return { paused: true };
      return res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`));
    })
    .then(data => {
      if (!jockeyCourse || jockeyCourse.raceId !== rid) return; // 取得中に別レースへ切り替わった
      jockeyCourse = data.paused ? { raceId: rid, status: "paused", data: null } : { raceId: rid, status: "done", data };
      if (selectedRace && selectedRace.id === rid) renderPace();
    })
    .catch(() => {
      if (!jockeyCourse || jockeyCourse.raceId !== rid) return;
      jockeyCourse = { raceId: rid, status: "error", data: null };
      if (selectedRace && selectedRace.id === rid) renderPace();
    });
}

const pacePct = (v) => `${(v * 100).toFixed(1)}%`;

function paceJockeySectionHtml() {
  const cond = [selectedRace.track, formatCourseText(selectedRace.course_type, selectedRace.distance)].filter(Boolean).join(" ");
  const heading = `<h3 class="pace-heading">騎手の${escapeHtml(cond || "同条件")} 成績</h3>`;
  const st = jockeyCourse && jockeyCourse.raceId === selectedRace.id ? jockeyCourse : null;
  if (!st || st.status === "loading") return `${heading}<p class="pace-none">読み込み中…</p>`;
  if (st.status === "paused") return `${heading}<p class="pace-none">D1の使用量が多いため、データ検索の集計は一時停止中です</p>`;
  if (st.status === "error" || !st.data) return `${heading}<p class="pace-none">取得に失敗しました</p>`;
  if (!st.data.condition) return `${heading}<p class="pace-none">このレースのコース・距離が未登録のため出せません</p>`;

  const list = [...(st.data.jockeys || [])];
  const num = (x) => (x.horse_number === null || x.horse_number === undefined ? 999 : Number(x.horse_number));
  const val = { rides: (s) => s.rides, win: (s) => s.winRate, show: (s) => s.showRate, windiff: (s) => s.winDiff ?? -Infinity, showdiff: (s) => s.showDiff ?? -Infinity }[paceJockeySort];
  list.sort((a, b) => {
    if (val) {
      // 騎手が空欄の馬は最後。同じ値なら騎乗の多い順→馬番順
      if (!a.stats || !b.stats) return (a.stats ? 0 : 1) - (b.stats ? 0 : 1) || num(a) - num(b);
      return val(b.stats) - val(a.stats) || b.stats.rides - a.stats.rides || num(a) - num(b);
    }
    return num(a) - num(b);
  });
  const sortTh = (key, label) =>
    `<th><button type="button" class="pace-sort-btn ${paceJockeySort === key ? "active" : ""}" data-sort="${key}">${label}${paceJockeySort === key ? " ▼" : ""}</button></th>`;
  const rows = list.map(x => {
    const s = x.stats;
    const horse = paceHorseLabelHtml({ horse_number: x.horse_number, waku_number: x.waku_number, horse_name: x.horse_name });
    if (!s) return `<tr><td class="pace-time-horse">${horse}</td><td>—</td><td colspan="6" class="pace-none">騎手未定</td></tr>`;
    return `
      <tr>
        <td class="pace-time-horse">${horse}</td>
        <td>${escapeHtml(x.jockey || "")}</td>
        <td>${s.rides}</td>
        <td>${s.first}-${s.second}-${s.third}-${s.other}</td>
        <td>${s.rides ? pacePct(s.winRate) : "—"}</td>
        <td class="pace-exp-cell">${paceExpCellHtml(s.expWinRate, s.winDiff)}</td>
        <td>${s.rides ? pacePct(s.showRate) : "—"}</td>
        <td class="pace-exp-cell">${paceExpCellHtml(s.expShowRate, s.showDiff)}</td>
      </tr>`;
  }).join("");
  return `${heading}
    <div class="table-wrap">
      <table class="horse-history-table pace-time-table pace-jockey-table">
        <thead><tr>${sortTh("number", "馬")}<th>騎手</th>${sortTh("rides", "騎乗")}<th>着度数</th>${sortTh("win", "単勝率")}${sortTh("windiff", "見込み/差")}${sortTh("show", "複勝率")}${sortTh("showdiff", "見込み/差")}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// ④ 推奨馬(2026-10-12追加)と総合推奨馬(2026-10-13追加)の点数は、サーバーの GET /api/data-search/race-factors で計算する
// (_lib/race-factors.js。重賞の比率の自動算出と同じ1か所。2026-10-13 に画面側の計算をやめた)。規則はユーザー確認済み:
//   - ペース予想: 前走の脚質で、逃げ2頭以上 または 逃げ+先行が頭数の半分以上 → ハイ、
//     逃げ0〜1頭 かつ 逃げ+先行が頭数の1/4以下 → スロー、それ以外 → ミドル(脚質「不明」の馬は数えない。頭数は全出走馬)
//   - 展開が有利な馬: ハイは補正タイム順、スローは上がり3F順、ミドルは両方の順位の合計順。記録は同距離→±200m→全距離→芝ダ違いの順に補う
//     2026-10-15〜: ハイは差し・追込、スローは逃げ・先行を必ず上にし、その中を速い順(サーバーの _lib/race-factors.js の paceFavoredRank)
//   - 有利な馬番: 同コースの馬番帯(3頭ずつ。1-3, 4-6 …)別の複勝率順(騎乗が少なければ同場→全場。2026-10-14 馬番ごと→馬番帯)
//   - 騎手: 同コースの複勝率を騎乗が少ないほど平均に寄せた値の順(同コースに騎乗が無ければ同場→全成績)
//   - 点は偏差値(2026-10-14〜。それまでは順位を100〜0の等間隔)。データの無い馬は管理画面で決めた点(既定40)
const PACE_TOP_N = 5;

// 値の小さい順に並べ、同じ値は同じ順位にする(1, 2, 2, 4 …)。
function paceRanked(list, valueOf) {
  const sorted = [...list].sort((a, b) => valueOf(a) - valueOf(b));
  let rank = 0;
  return sorted.map((x, i) => {
    if (i === 0 || valueOf(x) !== valueOf(sorted[i - 1])) rank = i + 1;
    return { ...x, rank };
  });
}

function paceTopListHtml(items, emptyText) {
  if (!items.length) return `<p class="pace-none">${escapeHtml(emptyText)}</p>`;
  return `<ol class="pace-top-list">${items.map(x => `
    <li><span class="pace-top-rank">${x.rank}</span>${x.labelHtml}<span class="pace-top-value">${x.valueHtml}</span></li>`).join("")}</ol>`;
}

// 自信度(2026-12-01。サーバーの race-factors の confidence。_lib/race-confidence.js)。
// 高・低は ◎ の複勝の見込みが直近1年の上位・下位20%のレース。%は同じ組の過去のレースで実際に◎が3着内に入った割合
function paceConfidenceHtml(c) {
  if (!c) return "";
  const label = c.level === "高" ? "高" : c.level === "低" ? "低" : "—";
  const rate = c.rate != null ? `(◎の複勝 似た過去のレースで ${(c.rate * 100).toFixed(0)}%)` : "";
  const cls = c.level === "高" ? "pace-confidence-high" : c.level === "低" ? "pace-confidence-low" : "";
  return `<p class="pace-confidence ${cls}" title="◎が3着内に入る見込み。点数の差・頭数などから過去のレースで作った式で、直近1年の上位20%を高、下位20%を低にしています。%は同じ組の過去のレースの実際の割合(今の比率で採点し直したレースを含むため、少し高めに出ます)">自信度 ${label}${rate}</p>`;
}

// おすすめの買い目(2026-12-22。サーバーの race-factors の advice。functions/api/_lib/bet-advice.js)。推奨馬の先頭に出す。
// レース一覧の目印「硬」「荒」(推奨馬の印と仮想着順の重なり)と自信度の組で、中央・地方ごとに過去の回収率の高かった買い方
function paceAdviceHtml(a) {
  if (!a) return "";
  const sig = a.sig ? `<span class="race-signal-badge race-signal-${a.sig === "硬" ? "hard" : "rough"}">${escapeHtml(a.sig)}</span>` : `<span class="pace-advice-plain">目印なし</span>`;
  const conf = a.conf || "中";
  // 2026-12-23〜 このレースで実際に買う馬と点数(「買い目を登録」でかごに入る組と同じ)を出し、過去の点数は平均として後ろに回す
  const bets = a.bets.map((b) => { const plan = adviceBetPlanText(b.kind); return `<li><b>${escapeHtml(b.text)}</b>${plan ? ` <span class="pace-advice-plan">${escapeHtml(plan)}</span>` : b.points > 1 ? `(約${b.points}点)` : ""}<span class="ticket-sub"> 過去の回収率 ${b.ret}%${plan && b.points > 1 ? `(過去の平均 約${b.points}点)` : ""}</span></li>`; }).join("");
  const canBuy = !GUEST_VIEW && typeof window.addToCart === "function" && adviceBuyItems(a).length > 0;
  return `<div class="pace-advice">
      <p class="pace-advice-head">おすすめの買い目 <span class="ticket-sub">${escapeHtml(a.area)}</span> ${sig} × 自信度 ${escapeHtml(conf)}<span class="ticket-sub">(似た過去のレース ${a.races}件)</span>${canBuy ? ` <span class="cart-yen-input pace-advice-budget"><input type="number" min="1" step="1" inputmode="numeric" class="pace-advice-budget-input" placeholder="予算" aria-label="予算(百円単位)" value="${escapeAttr(loadAdviceBudget())}"><span class="cart-yen-suffix">00円</span></span><button type="button" class="ghost-btn pace-advice-buy-btn">買い目を登録</button><span class="pace-advice-buy-msg ticket-sub"></span>` : ""}</p>
      ${a.skip ? `<p class="pace-advice-skip">${escapeHtml(a.skip)}</p>` : ""}
      ${bets ? `<ul class="pace-advice-bets">${bets}</ul>` : ""}
    </div>`;
}

// ---- おすすめの買い目をかごへ入れる(2026-12-23。docs/design/screens.md「おすすめの買い目」) ----
// 並んでいる買い目を全部、券種ごとに別のまとまりで 1点100円(かごで変える)。軸は仮想1位、相手は仮想2〜4位(と推奨馬)。取消の馬は除く
let paceAdviceBuy = null; // 最後に描いた { axis, finish24, picks }
function adviceBuyItems(a) {
  if (!a || !Array.isArray(a.bets) || !paceAdviceBuy || !betAdviceModule?.adviceBetCombos) return [];
  return a.bets.map((b) => (b.kind ? betAdviceModule.adviceBetCombos(b.kind, paceAdviceBuy) : null)).filter(Boolean);
}
let paceAdviceShown = null; // 最後に描いたおすすめの買い目
// 予算(百の位以上。2026-12-23)。空なら1点100円。
// 2026-12-23〜 ブラウザ(localStorage)にユーザーごとに覚え、別のレース・次に開いたときも同じ値を出す(ユーザー要望)
const adviceBudgetKey = () => `kb_advice_budget:${(window.currentUser && window.currentUser.username) || "anon"}`;
let paceAdviceBudget = "";
let paceAdviceBudgetLoaded = false;
function loadAdviceBudget() {
  if (paceAdviceBudgetLoaded && window.currentUser) return paceAdviceBudget;
  try { paceAdviceBudget = localStorage.getItem(adviceBudgetKey()) || ""; } catch { paceAdviceBudget = ""; }
  paceAdviceBudgetLoaded = Boolean(window.currentUser);
  return paceAdviceBudget;
}
function saveAdviceBudget(v) {
  paceAdviceBudget = String(v ?? "").trim();
  paceAdviceBudgetLoaded = true;
  try { if (paceAdviceBudget) localStorage.setItem(adviceBudgetKey(), paceAdviceBudget); else localStorage.removeItem(adviceBudgetKey()); } catch { /* 保存できなくても使える */ }
}
// 取消を除いた、このレースで買える組(「買い目を登録」と画面の表示で共用)
function adviceUsableCombos(it) {
  const byNum = new Map((selectedRace?.entries || []).filter((e) => e && !e.scratched && e.horse_number).map((e) => [Number(e.horse_number), e]));
  return { byNum, combos: it.combos.filter((c) => c.every((n) => byNum.has(n))) };
}
// 例「軸 3 → 相手 1,4,7・6点」「3番・1点」。作れなければ ""
function adviceBetPlanText(kind) {
  if (!kind || !paceAdviceBuy || !betAdviceModule?.adviceBetCombos) return "";
  const it = betAdviceModule.adviceBetCombos(kind, paceAdviceBuy);
  if (!it) return "";
  const n = adviceUsableCombos(it).combos.length;
  if (!n) return "";
  if (!it.structure) return `${it.combos[0][0]}番・${n}点`;
  return `軸 ${it.structure.axis.join(",")} → 相手 ${it.structure.partners.join(",")}・${n}点`;
}
function registerAdviceBets(btn) {
  const msg = btn.parentElement?.querySelector(".pace-advice-buy-msg");
  const race = selectedRace;
  const items = adviceBuyItems(paceAdviceShown);
  if (!race || !items.length || typeof window.addToCart !== "function") { if (msg) msg.textContent = "登録できる買い目がありません"; return; }
  // 予算があれば bet-advice.js の allocateAdviceBudget で1点あたりの金額を決める(上6割・下4割、残りは単勝・複勝へ。予算を超えない)
  const budgetIn = btn.parentElement?.querySelector(".pace-advice-budget-input");
  const budgetText = String(budgetIn?.value ?? "").trim();
  saveAdviceBudget(budgetText);
  const budget = budgetText === "" ? 0 : Number(budgetText) * 100;
  if (budgetText !== "" && !(Number.isInteger(Number(budgetText)) && budget >= 100)) { if (msg) msg.textContent = "予算は100円単位で入れてください"; return; }
  const plans = items.map((it) => ({ it, ...adviceUsableCombos(it) }));
  const units = budget ? betAdviceModule.allocateAdviceBudget(budget, plans.map((p) => ({ points: p.combos.length, single: p.it.combos.length === 1 && p.it.method === "normal" }))) : plans.map(() => 100);
  let points = 0, yen = 0;
  for (const [pi, { it, byNum, combos: usable }] of plans.entries()) {
    const unit = units[pi];
    if (!unit) continue;
    const combos = usable
      .map((c) => ({ amount: unit, selections: c.map((n) => { const e = byNum.get(n); return { horse_number: n, waku_number: e.waku_number || null, horse_name: e.horse_name || "", jockey: e.jockey || "" }; }) }));
    if (!combos.length) continue;
    yen += unit * combos.length;
    window.addToCart({ race_id: race.id, race_date: race.race_date, track: race.track, race_number: race.race_number, race_name: race.race_name || "", bet_type: it.bet_type, method: it.method, structure: combos.length === it.combos.length ? it.structure || null : null, combos });
    points += combos.length;
  }
  const skipped = budget ? plans.filter((p, i) => p.combos.length && !units[i]).length : 0;
  if (msg) msg.textContent = points ? `${points}点・合計${yen.toLocaleString()}円をかごへ入れました${skipped ? `(予算が足りず${skipped}つの買い目は入れていません)` : ""}` : budget ? "予算が足りず登録できません" : "登録できる買い目がありません";
}

let raceFactors = null; // { raceId, status: "loading"|"done"|"error"|"paused", data }

// ---- 予想人気・予想オッズの目安(2026-12-07。docs/design/screens.md「予想人気・予想オッズ」。計算はサーバーの _lib/popularity.js) ----
// 出馬表の各馬の行(馬名の後ろ)と、展開・時計タブの総合推奨馬の表の列に出す。式がまだ無い・読めないときは何も出さない
const PREDICTED_POPULARITY_NOTE = "過去のレースの人気の付き方から予想した単勝人気と、その人気の過去の勝ち馬の単勝オッズの目安(実際のオッズではありません)";
function predictedPopularityText(p) {
  if (!p || !p.rank) return "";
  const odds = p.odds ? (p.odds < 10 ? p.odds.toFixed(1) : String(Math.round(p.odds))) : "";
  return `${p.rank}人${odds ? ` 約${odds}倍` : ""}`;
}
// 出馬表の行の空欄(.pred-pop)を埋める。馬名(空白を正規化)で当てる
function applyPredictedPopularity() {
  if (!horsesEl || !selectedRace) return;
  const st = raceFactors && raceFactors.raceId === selectedRace.id && raceFactors.status === "done" ? raceFactors.data : null;
  const byName = new Map();
  if (st && Array.isArray(st.popularity)) st.horses.forEach((h, i) => byName.set(normalizeHorseName(h.horse_name || ""), st.popularity[i]));
  horsesEl.querySelectorAll(".pred-pop").forEach((el) => {
    const text = predictedPopularityText(byName.get(el.dataset.popName));
    el.textContent = text ? `予${text}` : "";
    el.title = text ? PREDICTED_POPULARITY_NOTE : "";
  });
}

// 2026-12-07〜 出馬表にも予想人気を出すため、どのタブでもレースを開いたときに読む(以前は展開・時計タブを開いたときだけ)
function ensureRaceFactors() {
  if (!selectedRace) return;
  const rid = selectedRace.id;
  if (raceFactors && raceFactors.raceId === rid) return; // 取得済み・取得中・失敗済み
  raceFactors = { raceId: rid, status: "loading", data: null };
  // 2026-12-22〜 仮想着順の計算(finish-calc.js)・硬荒とおすすめの買い目(bet-advice.js)も画面で使う(その日の傾向で調整した点で出し直す)
  const marksModule = recommendMarksModule ? Promise.resolve(recommendMarksModule)
    : Promise.all([import("./recommend-marks.js"), import("./finish-calc.js"), import("./bet-advice.js"), import("./race-sim.js")]).then(([m, f, b, s]) => {
      finishCalcModule = f;
      betAdviceModule = b;
      raceSimModule = s;
      return m;
    });
  Promise.all([
    authedFetch(`/api/data-search/race-factors?race_id=${encodeURIComponent(rid)}`)
      .then(res => {
        if (res.status === 503) return { paused: true };
        return res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`));
      }),
    marksModule,
  ])
    .then(([data, mod]) => {
      recommendMarksModule = mod;
      if (!raceFactors || raceFactors.raceId !== rid) return;
      raceFactors = data.paused ? { raceId: rid, status: "paused", data: null } : { raceId: rid, status: "done", data };
      if (selectedRace && selectedRace.id === rid) { renderPace(); applyPredictedPopularity(); }
    })
    .catch(() => {
      if (!raceFactors || raceFactors.raceId !== rid) return;
      raceFactors = { raceId: rid, status: "error", data: null };
      if (selectedRace && selectedRace.id === rid) renderPace();
    });
}

// { message }(取得中・失敗等)か { data }
function raceFactorsState() {
  const st = raceFactors && raceFactors.raceId === selectedRace.id ? raceFactors : null;
  if (!st || st.status === "loading") return { message: "読み込み中…" };
  if (st.status === "paused") return { message: "D1の使用量が多いため一時停止中です" };
  if (st.status === "error" || !st.data) return { message: "取得に失敗しました" };
  if (!st.data.pace_type) return { message: "このレースのコース・距離が未登録のため出せません" };
  return { data: st.data };
}

// ある要素のベスト5(データのある馬を順位順に)
function paceFactorTopItems(data, f) {
  return data.horses
    .filter(h => !h.factors[f].missing)
    .sort((a, b) => a.factors[f].rank - b.factors[f].rank)
    .slice(0, PACE_TOP_N)
    .map(h => ({
      rank: h.factors[f].rank,
      labelHtml: `${paceHorseLabelHtml(h)}${f === "jockey" ? `<span class="pace-top-jockey">${escapeHtml(h.jockey || "")}</span>` : ""}`,
      valueHtml: escapeHtml(h.factors[f].value || ""),
    }));
}

function paceRecommendPaceHtml() {
  const { data, message } = raceFactorsState();
  if (!data) return `<div class="pace-reco-block"><h4>展開が有利な馬</h4><p class="pace-none">${escapeHtml(message)}</p></div>`;
  const label = { high: "ハイペース", slow: "スローペース", middle: "ミドルペース" }[data.pace_type];
  return `<div class="pace-reco-block"><h4>展開が有利な馬<span class="pace-reco-pace pace-reco-${data.pace_type}">${label}予想</span></h4>
    ${paceTopListHtml(paceFactorTopItems(data, "pace"), "記録のある馬がいません")}</div>`;
}

function paceRecommendNumberHtml() {
  const head = `<div class="pace-reco-block"><h4>有利な馬番</h4>`;
  const { data, message } = raceFactorsState();
  if (!data) return `${head}<p class="pace-none">${escapeHtml(message)}</p></div>`;
  const empty = data.horses.some(h => h.horse_number === null || h.horse_number === undefined)
    ? "馬番が確定していないため出せません"
    : "馬番帯別の記録がありません";
  return `${head}${paceTopListHtml(paceFactorTopItems(data, "number"), empty)}</div>`;
}

function paceRecommendJockeyHtml() {
  const head = `<div class="pace-reco-block"><h4>騎手</h4>`;
  const { data, message } = raceFactorsState();
  if (!data) return `${head}<p class="pace-none">${escapeHtml(message)}</p></div>`;
  return `${head}${paceTopListHtml(paceFactorTopItems(data, "jockey"), "騎手の記録がありません")}</div>`;
}

// ---- 総合推奨馬(2026-10-13追加。docs/design/screens.md「総合推奨馬」) ----
// 展開・馬番・騎手の各並びの順位を 100(1位)〜0(最下位)の等間隔の点にし(データの無い馬は50点)、
// 重視度の比率(%)を掛けて合計する。比率は全ユーザー共通(GET /api/pace-weights)。重賞はその重賞の比率、無ければ標準の比率。
// 比率はペース予想ごとに持てる(2026-10-14。取得結果の paces からこのレースのペース予想の比率を使う)。
const PACE_FACTOR_LABELS = { pace: "展開", number: "馬番", jockey: "騎手", time: "補正タイム", sexage: "性齢", weight: "馬体重", course: "同コース", week: "週目" };
// サーバー側 _lib/pace-score.js の PACE_FACTORS と同じ(後ろ3つは2026-10-14追加)
const PACE_FACTOR_KEYS = ["pace", "number", "jockey", "time", "sexage", "weight", "course", "week"]; // 週目は2026-10-15追加
let paceWeights = null; // { key, status: "loading"|"done"|"error", data }

// 比率の取得のキー(重賞+コース。2026-10-14 からコースの比率もあるため、コースが違えば取り直す)
function paceWeightsKey() {
  const r = selectedRace;
  return `${r?.graded ? `g${r.graded.id}` : "-"}|${r?.track || ""}|${r?.course_type || ""}|${r?.distance || ""}`;
}

function ensurePaceWeights(force = false) {
  if (!selectedRace || !isPaceView()) return;
  const key = paceWeightsKey();
  if (!force && paceWeights && paceWeights.key === key) return;
  paceWeights = { key, status: "loading", data: null };
  const g = selectedRace.graded;
  // レースも渡す(そのコースの比率を見るため。2026-10-14)。比率は読むだけ(計算は夜間の定時実行・管理者の「今すぐ計算」)
  authedFetch(`/api/pace-weights?race_id=${encodeURIComponent(selectedRace.id)}${g ? `&graded_race_id=${encodeURIComponent(g.id)}` : ""}`)
    .then(res => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then(data => {
      if (!paceWeights || paceWeights.key !== key) return;
      paceWeights = { key, status: "done", data };
      if (selectedRace && paceWeightsKey() === key) renderPace();
    })
    .catch(() => {
      if (!paceWeights || paceWeights.key !== key) return;
      paceWeights = { key, status: "error", data: null };
      if (selectedRace && paceWeightsKey() === key) renderPace();
    });
}

// 比率の変更・保存・自動計算は管理画面「重賞・予想」タブだけで行う(2026-10-14 ユーザー要望)。以前はこの欄に管理者だけ
// 比率の入力(保存前の試し計算つき)・保存・今すぐ計算のボタンがあった。この画面は比率を読んで軸・相手を出すだけ。

// このレースのペース予想("high"|"middle"|"slow"。まだ取得中・出せないときは null = 全ペース共通の比率を使う)
function paceCurrentType() {
  return raceFactorsState().data?.pace_type || null;
}

// 比率の取得結果から、このレースのペース予想に使う比率を選ぶ(2026-10-14。選ぶ順はサーバーの getPaceWeights)
function paceEffectiveWeights(d, pace) {
  return (pace && d.paces?.[pace]) || d;
}

// 軸指数・相手指数(2026-10-14。docs/design/screens.md「軸指数・相手指数」)と推奨馬の印(◎〇▲☆。「推奨馬の印(◎〇▲☆)」)の規則は
// サーバーと共用の public/recommend-marks.js に1か所(2026-11-24。以前はここに paceIndexOf・paceRecommendMarks として同じ規則を書いていた)。
// race-factors の取得と一緒に動的 import する(ensureRaceFactors。このファイルは ES モジュールではないため)
let recommendMarksModule = null;
let finishCalcModule = null; // public/finish-calc.js(2026-12-22)
let betAdviceModule = null;  // public/bet-advice.js(2026-12-22)
let raceSimModule = null;    // public/race-sim.js(2026-12-22。レースシミュレーション)
let raceSimInput = null;     // 推奨馬の描画で作る、シミュレーションの材料(仮想着順の並び・脚質)
let raceSimStop = null;      // 動いているシミュレーションを止める関数
let paceTotalSort = "total"; // 表の並び "total" | "axis" | "partner"(レースを切り替えても保つ。既定は合計〈2026-11-04 ユーザー要望。以前は軸指数〉)

// 軸・相手それぞれの比率(このレースのペース予想の比率)
function paceKindWeights(ws, pace) {
  return {
    axis: paceEffectiveWeights(ws.data, pace),
    partner: paceEffectiveWeights(ws.data.partner || ws.data, pace),
  };
}

// ---- その日の傾向で調整(2026-12-07 ゲストの要望・仕様確認済み。docs/design/screens.md「その日の傾向で調整」) ----
// 見る人が、その日の競馬場の傾向(逃げ・先行が残る/差しが届く・有利な馬番)に合わせて、総合推奨馬の軸指数・相手指数へ点を足す。
// 足すのはこの画面の表と推奨馬の印(◎〇△★)、2026-12-22〜 仮想着順・硬荒・おすすめの買い目も。自信度・予想人気・推奨馬比較・サーバーの記録は標準の点のまま。
// 保存はブラウザ(localStorage)に「開催日×競馬場」ごと。馬番は距離で傾向が違うため「開催日×競馬場×距離」ごと。ログインは要らない(ゲストも使える)。
// 操作はボタンとスライドバーだけ(ユーザー要望: キー入力ではなく)。D1 は読まない
const TUNE_KEY_PREFIX = "kb-pace-tune:";
const TUNE_MAX = 5;          // 足す点の上限(軸指数・相手指数に直接足す)
const TUNE_KEEP_DAYS = 7;    // これより古い開催日の設定は消す
const TUNE_STYLE_GROUPS = { front: ["逃げ", "先行"], back: ["差し", "追込"] };
let paceTuneOpen = false;
function paceTuneKey(race) { return `${TUNE_KEY_PREFIX}${race.race_date}:${race.track}`; }
function loadPaceTune(race) {
  try {
    const v = JSON.parse(localStorage.getItem(paceTuneKey(race)) || "null");
    return v && typeof v === "object" ? { style: v.style || "", styleLv: Number(v.styleLv) || 0, nums: v.nums && typeof v.nums === "object" ? v.nums : {} } : { style: "", styleLv: 0, nums: {} };
  } catch { return { style: "", styleLv: 0, nums: {} }; }
}
function savePaceTune(race, tune) {
  try {
    localStorage.setItem(paceTuneKey(race), JSON.stringify(tune));
    // 古い開催日の設定を消す
    const limit = new Date(Date.now() - TUNE_KEEP_DAYS * 86400000).toISOString().slice(0, 10);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(TUNE_KEY_PREFIX) && k.slice(TUNE_KEY_PREFIX.length, TUNE_KEY_PREFIX.length + 10) < limit) localStorage.removeItem(k);
    }
  } catch { /* 保存できなくても表示は変える */ }
}
function paceTuneNum(tune, race, maxNum) {
  const n = tune.nums?.[String(race.distance || "")] || {};
  const from = Math.min(Math.max(1, Number(n.from) || 1), maxNum);
  const to = Math.min(Math.max(from, Number(n.to) || maxNum), maxNum);
  return { from, to, lv: Math.min(TUNE_MAX, Math.max(0, Number(n.lv) || 0)) };
}
// その馬に足す点(脚質と馬番の合計)と内訳
function paceTuneBonusOf(h, tune, num) {
  let v = 0;
  const notes = [];
  if (tune.style && tune.styleLv > 0 && (TUNE_STYLE_GROUPS[tune.style] || []).includes(h.style)) { v += tune.styleLv; notes.push(`${h.style}+${tune.styleLv}`); }
  const hn = Number(h.horse_number);
  if (num.lv > 0 && Number.isInteger(hn) && hn >= num.from && hn <= num.to) { v += num.lv; notes.push(`${hn}番+${num.lv}`); }
  return { v, note: notes.join("・") };
}
function paceTuneHtml(race, tune, num, maxNum) {
  const active = (tune.style && tune.styleLv > 0) || num.lv > 0;
  const styleBtn = (val, label) => `<button type="button" class="pace-tune-btn ${tune.style === val ? "active" : ""}" data-tune-style="${val}">${label}</button>`;
  const course = `${race.course_type || ""}${race.distance ? `${race.distance}m` : ""}`;
  return `
    <details class="pace-tune" ${paceTuneOpen ? "open" : ""}>
      <summary>その日の傾向で調整${active ? ` <span class="pace-tune-on">調整中</span>` : ""}<small>(${escapeHtml(`${race.race_date.slice(5).replace("-", "/")} ${race.track}`)}の全レースに効きます・この画面だけ)</small></summary>
      <div class="pace-tune-row">
        <span class="pace-tune-label">脚質</span>
        ${styleBtn("back", "差し・追込が有利")}${styleBtn("", "標準")}${styleBtn("front", "逃げ・先行が有利")}
      </div>
      <div class="pace-tune-row">
        <span class="pace-tune-label">強さ</span>
        <input type="range" min="0" max="${TUNE_MAX}" step="1" value="${tune.styleLv}" data-tune="styleLv" ${tune.style ? "" : "disabled"} aria-label="脚質の強さ">
        <output class="pace-tune-val">+${tune.styleLv}</output>
      </div>
      <div class="pace-tune-row">
        <span class="pace-tune-label">有利な馬番<small>(${escapeHtml(course)})</small></span>
        <input type="range" min="1" max="${maxNum}" step="1" value="${num.from}" data-tune="from" aria-label="有利な馬番の始め">
        <output class="pace-tune-val">${num.from}番</output>〜
        <input type="range" min="1" max="${maxNum}" step="1" value="${num.to}" data-tune="to" aria-label="有利な馬番の終わり">
        <output class="pace-tune-val">${num.to}番</output>
      </div>
      <div class="pace-tune-row">
        <span class="pace-tune-label">強さ</span>
        <input type="range" min="0" max="${TUNE_MAX}" step="1" value="${num.lv}" data-tune="numLv" aria-label="馬番の強さ">
        <output class="pace-tune-val">+${num.lv}</output>
      </div>
      <p class="pace-tune-note">当てはまる馬の軸指数・相手指数に、強さの点を足します(脚質は前走の位置取り)。仮想着順・推奨馬の印・硬荒・おすすめの買い目・総合推奨馬の表が変わり、自信度・予想人気は変わりません。
        <button type="button" class="ghost-btn pace-tune-reset" ${active ? "" : "disabled"}>元に戻す</button></p>
    </details>`;
}
// 調整の操作。値を変えたら保存して描き直す(ドラッグ中は数字だけ変える)
function setupPaceTune() {
  const box = recommendEl?.querySelector(".pace-tune");
  if (!box || !selectedRace) return;
  const race = selectedRace;
  box.addEventListener("toggle", () => { paceTuneOpen = box.open; });
  const update = (fn) => {
    const tune = loadPaceTune(race);
    fn(tune);
    savePaceTune(race, tune);
    renderPace();
  };
  box.querySelectorAll("[data-tune-style]").forEach((b) => b.addEventListener("click", () => update((t) => {
    t.style = b.dataset.tuneStyle;
    if (t.style && !t.styleLv) t.styleLv = 2;
    if (!t.style) t.styleLv = 0;
  })));
  box.querySelectorAll("input[data-tune]").forEach((inp) => {
    const out = inp.nextElementSibling;
    inp.addEventListener("input", () => { if (out) out.textContent = inp.dataset.tune.endsWith("Lv") ? `+${inp.value}` : `${inp.value}番`; });
    inp.addEventListener("change", () => update((t) => {
      const v = Number(inp.value);
      if (inp.dataset.tune === "styleLv") { t.styleLv = v; return; }
      const d = String(race.distance || "");
      const cur = { ...(t.nums[d] || {}) };
      if (inp.dataset.tune === "numLv") cur.lv = v;
      else cur[inp.dataset.tune] = v;
      if (cur.from && cur.to && cur.from > cur.to) { if (inp.dataset.tune === "from") cur.to = cur.from; else cur.from = cur.to; }
      t.nums[d] = cur;
    }));
  });
  box.querySelector(".pace-tune-reset")?.addEventListener("click", () => update((t) => {
    t.style = ""; t.styleLv = 0;
    delete t.nums[String(race.distance || "")];
  }));
}

function paceTotalSectionHtml(entries) {
  const head = `<h3 class="pace-heading">総合推奨馬</h3>`;
  const ws = paceWeights && paceWeights.key === paceWeightsKey() ? paceWeights : null;
  if (!ws || ws.status === "loading") return `${head}<p class="pace-none">読み込み中…</p>`;
  if (ws.status === "error" || !ws.data) return `${head}<p class="pace-none">比率を取得できませんでした</p>`;
  const kw = paceKindWeights(ws, paceCurrentType());
  // 比率・出どころ・過去の成績の表示は2026-10-14にユーザー要望で外した(比率は重賞検索の検証・管理画面で見る)

  const { data: rf, message } = raceFactorsState();
  if (!rf) return `${head}<p class="pace-none">${escapeHtml(message)}</p>`;
  // 点数(偏差値)はサーバー(race-factors)で計算済み。データの無い要素は設定の点で入っている(missing)
  // 総合点へ直接足す評価点(間隔。2026-10-15。サーバーの total_adjust)
  const { indexedHorse, pickRecommended, RECOMMEND_MARKS, RECOMMEND_MARK_LABELS } = recommendMarksModule;
  // その日の傾向で調整(2026-12-07): 見る人が設定した点を軸指数・相手指数へ足す(この画面だけ)
  const tune = loadPaceTune(selectedRace);
  const maxNum = Math.max(1, ...rf.horses.map(h => Number(h.horse_number) || 0), rf.horses.length);
  const tuneNum = paceTuneNum(tune, selectedRace, maxNum);
  const rows = rf.horses.map(h => {
    const b = paceTuneBonusOf(h, tune, tuneNum);
    return { e: h, f: h.factors, extra: h.total_adjust, tune: b, horse_number: h.horse_number, ...indexedHorse(h.factors, (Number(h.total_adjust?.value) || 0) + b.v, kw.axis, kw.partner) };
  });
  rows.forEach(x => { x.total = x.axis + x.partner; });
  const marks = new Map(pickRecommended(rows).map(({ mark, x }) => [x, mark])); // 行 -> 印(◎〇△★の順。2026-12-22〜)
  const markOf = (x) => marks.get(x) || "";
  const labelOfMark = (m) => RECOMMEND_MARK_LABELS?.[RECOMMEND_MARKS.indexOf(m)] || "";
  // 仮想着順(2026-12-22〜 その日の傾向で調整した点を当てる。調整が無ければサーバーの並びのまま)
  const adds = rows.map(x => Number(x.tune?.v) || 0);
  const tuned = adds.some(v => v !== 0);
  const calc = rf.finish?.calc;
  const finishHorses = tuned && calc && finishCalcModule ? finishCalcModule.finishFromScores(finishCalcModule.tunedFinishScores(calc, adds), calc) : rf.finish?.horses || null;
  // 硬・荒とおすすめの買い目(調整した印・仮想着順で出し直す。自信度はサーバーの標準の点のまま)
  const pickIdx = [...marks.keys()].map(x => rows.indexOf(x));
  const rough = betAdviceModule && finishHorses ? betAdviceModule.roughnessOf(pickIdx, finishHorses) : rf.rough || null;
  const advice = betAdviceModule ? betAdviceModule.betAdviceOf({ local: Boolean(rf.local), rough, confidence: rf.confidence, table: rf.advice_table || null }) : rf.advice || null;
  // レースシミュレーション(2026-12-22): 仮想着順(調整した並び)と脚質。描画は renderPace の後(setupRaceSim)
  raceSimInput = finishHorses && finishHorses.length === rf.horses.length ? {
    distance: selectedRace.distance, track: selectedRace.track, courseType: selectedRace.course_type, direction: selectedRace.course_direction, paceType: rf.pace_type,
    horses: rf.horses.map((h, i) => ({ num: h.horse_number, waku: h.waku_number, style: h.style, posRatio: h.pos_ratio, rank: finishHorses[i]?.rank, time: finishHorses[i]?.time })),
  } : null;
  // 予想人気(2026-12-07。サーバーの popularity。horses と同じ並び)
  const popOf = new Map(Array.isArray(rf.popularity) ? rf.horses.map((h, i) => [h, rf.popularity[i]]) : []);
  const popCol = popOf.size > 0;
  // 予想を反映(2026-12-22〜): 仮想着順の1〜4位と推奨馬の4頭
  const byRank = finishHorses ? rows.map((x, i) => ({ x, r: finishHorses[i]?.rank })).filter(o => o.r >= 1 && o.r <= 4).sort((a, b) => a.r - b.r) : [];
  paceAdviceShown = advice;
  paceAdviceBuy = byRank.length && byRank[0].r === 1 ? {
    axis: byRank[0].x.e.horse_number,
    finish24: byRank.slice(1).map(o => o.x.e.horse_number),
    picks: [...marks.keys()].map(x => x.e.horse_number),
  } : null;
  paceRecommendForApply = {
    finish: byRank.map(o => ({ horse_number: o.x.e.horse_number, rank: o.r })),
    picks: [...marks].map(([x, m]) => ({ horse_number: x.e.horse_number, mark: m })),
  };
  // 推奨馬は印だけ(2026-10-25 ユーザー要望。根拠の指数は出さない。指数は下の表)
  // 「予想を反映」(2026-10-26): 押した人の予想印のうち、この4頭の印だけを上書きする(ゲストは予想印が無いので出さない)
  const pickHtml = `
    <div class="pace-pick">
      ${paceAdviceHtml(advice)}
      <div class="pace-pick-row">
        ${marks.size ? [...marks].map(([x, m]) => `<span class="pace-chip"><b class="pace-pick-mark">${m}</b><small class="pace-pick-label">${escapeHtml(labelOfMark(m))}</small> ${paceHorseLabelHtml(x.e)}</span>`).join("") : `<span class="pace-none">—</span>`}
        ${marks.size && !GUEST_VIEW ? `<button type="button" class="ghost-btn pace-apply-marks-btn">予想を反映</button><span class="pace-apply-marks-msg ticket-sub"></span>` : ""}</div>
      ${rf.data_shortage?.flagged ? `<p class="pace-data-shortage" title="初競馬場かつ初距離の馬・補正タイムのデータが無い馬が出走馬の2割以上。補正タイムが当てになりにくいレースです">データ不足(初競馬場・初距離 ${rf.data_shortage.count}頭/${rf.data_shortage.total}頭)</p>` : ""}
      ${paceConfidenceHtml(rf.confidence)}
    </div>`;
  // データ不足の注記(2026-11-04。地方だけ。サーバーの race-factors の data_shortage。印・複・ワは変えない)
  const sortKey = ["axis", "partner"].includes(paceTotalSort) ? paceTotalSort : "total";
  const ranked = paceRanked(rows, x => -Math.round(x[sortKey] * 10));
  // 点は偏差値(2026-10-14〜)。データ無しの点は管理画面の設定(サーバーで入っている)
  const cell = (x) => (x.missing ? `<span class="pace-none" title="データ無し">−(${Math.round(x.score)})</span>` : `<span title="${escapeAttr(x.value || "")}">${Math.round(x.score)}</span>`);
  const sortTh = (key, label) =>
    `<th><button type="button" class="pace-sort-btn pace-total-sort-btn ${sortKey === key ? "active" : ""}" data-total-sort="${key}">${label}${sortKey === key ? " ▼" : ""}</button></th>`;
  const body = ranked.map(x => `
    <tr class="${markOf(x) ? "pace-total-top" : ""}">
      <td class="pace-total-mark">${markOf(x)}</td>
      <td>${x.rank}</td>
      <td class="pace-time-horse">${paceHorseLabelHtml(x.e)}${x.extra?.note ? ` <small class="pace-none" title="軸指数・相手指数から直接引いた点">${escapeHtml(x.extra.note)}</small>` : ""}</td>
      ${popCol ? `<td class="pace-pred-pop">${predictedPopularityText(popOf.get(x.e))}</td>` : ""}
      <td>${sortKey === "total" ? `<strong>${x.total.toFixed(1)}</strong>` : x.total.toFixed(1)}${x.tune?.v ? ` <small class="pace-tune-plus" title="その日の傾向で調整した点(軸指数・相手指数にそれぞれ足した)">${escapeHtml(x.tune.note)}</small>` : ""}</td>
      <td>${sortKey === "axis" ? `<strong>${x.axis.toFixed(1)}</strong>` : x.axis.toFixed(1)}</td>
      <td>${sortKey === "partner" ? `<strong>${x.partner.toFixed(1)}</strong>` : x.partner.toFixed(1)}</td>
      ${PACE_FACTOR_KEYS.map(f => `<td>${cell(x.f[f])}</td>`).join("")}
    </tr>`).join("");
  // 2026-12-22〜 先頭に調整と仮想着順。2026-12-23〜 その下に推奨馬(おすすめの買い目・4頭の印・予想を反映・自信度)、
  // レースシミュレーション、総合推奨馬の見出しと表の順(ユーザー要望。以前は推奨馬の印がシミュレーションの下の見出しの中)
  return `${paceTuneHtml(selectedRace, tune, tuneNum, maxNum)}${paceFinishSectionHtml(rf, finishHorses, tuned)}${pickHtml}${raceSimSectionHtml()}${head}
    <div class="table-wrap">
      <table class="horse-history-table pace-time-table pace-total-table">
        <thead><tr><th></th><th>順位</th><th>馬</th>${popCol ? `<th title="${escapeAttr(PREDICTED_POPULARITY_NOTE)}">予想人気</th>` : ""}${sortTh("total", "合計")}${sortTh("axis", "軸指数")}${sortTh("partner", "相手指数")}${PACE_FACTOR_KEYS.map(f => `<th>${PACE_FACTOR_LABELS[f]}</th>`).join("")}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

// 「予想を反映」(2026-10-26 ユーザー要望。docs/design/screens.md「推奨馬の印(◎〇▲☆)」): 押した人の予想印へ上書きする。
// 2026-12-22〜(ユーザー要望・仕様確認済み): 仮想着順の1位◎・2位○・3位▲・4位△、推奨馬の総合(◎)・安定(△)の馬は△、爆走(〇)・展開(★)の馬は☆。
//   同じ馬に重なれば強い印(◎>○>▲>△>☆)。仮想着順はその日の傾向で調整した並び。△・☆は複数頭に付くことがある
//   (以前〈〜2026-12-21〉: 推奨の4頭の印 ◎〇▲☆ をそのまま付けた)
// 対象の馬以外の印は変えない(同じ印がほかの馬に付いていても消さない)。馬番が未確定の馬は付けられない
let paceRecommendForApply = { finish: [], picks: [] }; // 最後に描いた仮想着順の1〜4位と推奨馬の4頭
const APPLY_FINISH_MARKS = ["◎", "○", "▲", "△"]; // 仮想着順の1〜4位
const APPLY_PICK_MARKS = { "◎": "△", "〇": "☆", "△": "△", "★": "☆" }; // 推奨馬の総合・爆走・安定・展開
const APPLY_STRENGTH = ["◎", "○", "▲", "△", "☆"];
function recommendApplyTargets() {
  const out = new Map(); // 馬番 -> 印
  const put = (hn, mark) => {
    if (hn === null || hn === undefined || !mark) return;
    const k = Number(hn);
    const cur = out.get(k);
    if (!cur || APPLY_STRENGTH.indexOf(mark) < APPLY_STRENGTH.indexOf(cur)) out.set(k, mark);
  };
  paceRecommendForApply.finish.forEach(x => put(x.horse_number, APPLY_FINISH_MARKS[x.rank - 1]));
  paceRecommendForApply.picks.forEach(x => put(x.horse_number, APPLY_PICK_MARKS[x.mark]));
  return [...out].map(([horse_number, mark]) => ({ horse_number, mark })).sort((a, b) => APPLY_STRENGTH.indexOf(a.mark) - APPLY_STRENGTH.indexOf(b.mark) || a.horse_number - b.horse_number);
}
async function applyRecommendMarks(btn) {
  const msg = btn.parentElement.querySelector(".pace-apply-marks-msg");
  const targets = recommendApplyTargets();
  if (!targets.length) { if (msg) msg.textContent = "馬番が確定していないため反映できません"; return; }
  btn.disabled = true;
  const nums = new Set(targets.map(x => x.horse_number));
  prediction.marks = (prediction.marks || []).filter(x => !nums.has(Number(x.horse_number)));
  for (const x of targets) prediction.marks.push({ horse_number: x.horse_number, mark: x.mark });
  applyPrediction(); // 出馬表・馬柱の印へすぐ反映してから保存する
  const ok = await savePredictionMarks();
  btn.disabled = false;
  if (!ok) { if (msg) msg.textContent = "印の保存に失敗しました。もう一度押してください"; return; }
  const all = [...paceRecommendForApply.finish, ...paceRecommendForApply.picks];
  const skipped = all.some(x => x.horse_number === null || x.horse_number === undefined);
  const noFinish = !paceRecommendForApply.finish.length;
  if (msg) msg.textContent = `予想印に反映しました(${targets.map(x => `${x.mark}${x.horse_number}`).join(" ")}${noFinish ? "。仮想着順がまだ無いため推奨馬の印だけ" : ""}${skipped ? "。馬番未確定の馬は反映していません" : ""})`;
}

// 総合推奨馬の表の並べ替え(合計〈2026-10-25。2026-11-04〜既定・左端〉 / 軸指数 / 相手指数)
function setupPaceTotalSort() {
  recommendEl?.querySelectorAll(".pace-total-sort-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      paceTotalSort = btn.dataset.totalSort;
      renderPace();
    });
  });
}

function paceRecommendSectionHtml(entries) {
  return `
    ${paceTotalSectionHtml(entries)}
    <h3 class="pace-heading">推奨馬</h3>
    <div class="pace-reco">
      ${paceRecommendPaceHtml()}
      ${paceRecommendNumberHtml()}
      ${paceRecommendJockeyHtml()}
    </div>`;
}

// ⑤ 補正タイム順位(2026-10-12追加。docs/design/data-search.md「競馬場傾向タブ」): 全場・同距離の走を、競馬場と馬場の
//    補正値で「今回の競馬場・良馬場」に換算したタイム(horse-best の corrected)の速い順。補正値の元はデータ検索「競馬場傾向」。
// Rt順(2026-12-12 ユーザー要望。docs/design/screens.md「Rt順」): 近5走(このレースより前・取消/除外を除く)のレーティングの最高の高い順。
// 前走のRt・Rtのある走の数も出す。Rt は JRA公式PC版の結果の一部のレースだけに載る(race_results.rating)。horseHistory を使う(追加の通信なし)
function paceRatingSectionHtml(entries) {
  const heading = `<h3 class="pace-heading">Rt順(近5走の最高)</h3>`;
  const date = String(selectedRace.race_date || "");
  const ranked = [];
  const none = [];
  for (const e of entries) {
    const runs = (horseHistory[normalizeHorseName(e.horse_name)] || [])
      .filter(r => r && (!date || String(r.race_date || "") < date) && r.status !== "scratched" && r.status !== "excluded")
      .slice(0, 5);
    const rated = runs.filter(r => r.rating != null && Number.isFinite(Number(r.rating)));
    if (!rated.length) { none.push(e); continue; }
    const best = rated.reduce((a, b) => (Number(b.rating) > Number(a.rating) ? b : a));
    const last = runs[0] && runs[0].rating != null ? Number(runs[0].rating) : null;
    ranked.push({ e, best, max: Number(best.rating), last, n: rated.length, runs: runs.length });
  }
  const sorted = paceRanked(ranked, x => -x.max).sort((a, b) => a.rank - b.rank || (b.last ?? -1) - (a.last ?? -1) || paceNumberOf(a.e) - paceNumberOf(b.e));
  const rtText = (v) => (Number.isInteger(v) ? String(v) : Number(v).toFixed(1));
  const rows = sorted.map(x => `
      <tr>
        <td>${x.rank}</td>
        <td class="pace-time-horse">${paceHorseLabelHtml(x.e)}</td>
        <td><strong>${rtText(x.max)}</strong></td>
        <td title="${escapeAttr(x.best.race_name || "")}">${escapeHtml([formatDateMd(x.best.race_date), x.best.track, x.best.race_name, x.best.finish_position != null ? `${x.best.finish_position}着` : null].filter(Boolean).join(" "))}</td>
        <td>${x.last != null ? rtText(x.last) : "—"}</td>
        <td>${x.n}/${x.runs}</td>
      </tr>`).join("");
  none.sort((a, b) => paceNumberOf(a) - paceNumberOf(b));
  return `${heading}
    ${sorted.length ? `
      <div class="table-wrap">
        <table class="horse-history-table pace-time-table">
          <thead><tr><th>順位</th><th>馬</th><th>最高Rt</th><th>その走</th><th>前走Rt</th><th title="近5走のうちRtのある走の数">Rtのある走</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>` : `<p class="pace-none">近5走にRtのある馬はいません(Rt は JRA公式の結果の一部のレースだけに載ります)</p>`}
    ${sorted.length && none.length ? `<p class="pace-time-none"><span>Rtなし</span>${none.map(e => `<span class="pace-chip">${paceHorseLabelHtml(e)}</span>`).join("")}</p>` : ""}`;
}

function paceCorrectedSectionHtml(entries) {
  const course = formatCourseText(selectedRace.course_type, selectedRace.distance);
  // 2026-10-16: 全場の同じ距離に加えて、同じ競馬場の ±200m の走も距離を換算して使う
  // 2026-11-02: このコースを走ったことがある馬は、このコースの走だけを使う(±200m・ほかの競馬場・直近2走は混ぜない)
  // 2026-10-16: 初コースの馬は過去5走を換算するようにしたので、見出しは「どこに換算したか」だけにした
  const heading = `<h3 class="pace-heading">補正タイム順位(${escapeHtml(selectedRace.track || "")}${escapeHtml(course || "")}に換算)</h3>`;
  const st = horseBest && horseBest.raceId === selectedRace.id ? horseBest : null;
  if (!st || st.status === "loading") return `${heading}<p class="pace-none">読み込み中…</p>`;
  if (st.status === "error" || !st.data) return `${heading}<p class="pace-none">取得に失敗しました</p>`;
  if (!st.data.condition || !selectedRace.track) return `${heading}<p class="pace-none">このレースの競馬場・コース・距離が未登録のため出せません</p>`;

  const ranked = [];
  const none = [];
  for (const e of entries) {
    const c = (st.data.horses || {})[normalizeHorseName(e.horse_name)]?.corrected;
    if (c) ranked.push({ e, c });
    else none.push(e);
  }
  const sorted = paceRanked(ranked, x => x.c.corrected_seconds);
  const top = sorted.length ? sorted[0].c.corrected_seconds : 0;
  const secText = (sec) => {
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    return m ? `${m}:${s.toFixed(1).padStart(4, "0")}` : s.toFixed(1);
  };
  const adjText = (a) => (Math.abs(a) < 0.005 ? "±0.0" : `${a > 0 ? "+" : "−"}${Math.abs(a).toFixed(1)}`);
  const rows = sorted.map((x, i) => `
      <tr>
        <td>${x.rank}</td>
        <td class="pace-time-horse">${paceHorseLabelHtml(x.e)}</td>
        <td><strong>${secText(x.c.corrected_seconds)}</strong>${x.c.partial ? `<span title="補正値が出せない部分を0として計算">※</span>` : ""}${
          // 何走の平均か(2026-10-16。直近1年の走〈無ければ全期間〉の、最速と最遅を除いた平均)。右の列は使った中の最速の走
          // 初コース(この競馬場のこの距離を走ったことがない。2026-10-16): 同じ芝ダの過去5走を換算した平均。「初コース」と添える
          // 同コースと過去5走の換算を混ぜた馬(2026-11-08): 「同コース+過去5走」
          x.c.mode === "mix"
            ? `<br><small class="pace-none" title="${escapeAttr(`このコースの${x.c.runs_used}走の平均 ${secText(x.c.course_seconds)} と、同じ芝ダの過去${x.c.last_total}走をこの競馬場・距離に換算した平均 ${secText(x.c.last_seconds)} を ${x.c.same_weight}:1 で混ぜた値(新しい走ほど重く数える)。右の列はこのコースの走の最速`)}">同コース+過去${x.c.last_total}走</small>`
            : x.c.mode === "last"
            ?`<br><small class="pace-none" title="${escapeAttr(`この競馬場のこの距離は初めてのため、同じ芝ダの過去${x.c.runs_total}走をこの競馬場・距離に換算${x.c.runs_total > 2 ? "し、最速と最遅を除いた" : "した"}平均(新しい走ほど重く数える)。最速は ${secText(x.c.fastest_seconds)}`)}">初コース・${x.c.runs_used}走平均</small>`
            : x.c.runs_used > 1 ? `<br><small class="pace-none" title="${escapeAttr(`${x.c.recent_only ? "直近1年" : "全期間"}のこのコースの${x.c.runs_total}走${x.c.runs_total > 2 ? "から最遅を除いた" : "の"}平均(新しい走ほど重く数える)。最速は ${secText(x.c.fastest_seconds)}`)}">${x.c.runs_used}走平均</small>` : ""}</td>
        <td>${i === 0 ? "—" : `+${(x.c.corrected_seconds - top).toFixed(1)}`}</td>
        <td>${escapeHtml(x.c.time_text)}${x.c.run_distance ? `<br><small class="pace-none" title="${x.c.run_distance}mの走をこの競馬場・距離に換算(補正の列は競馬場・馬場と距離の換算の合計)">${x.c.run_distance}m換算</small>` : ""}</td>
        <td>${escapeHtml(x.c.track || "—")}</td>
        <td>${escapeHtml(x.c.track_condition || "—")}</td>
        <td>${adjText(x.c.adj)}</td>
        <td>${x.c.run_last3f != null ? Number(x.c.run_last3f).toFixed(1) : "—"}</td>
        <td>${x.c.weight_carried != null ? Number(x.c.weight_carried).toFixed(1) : "—"}${x.c.kg_adj ? ` <small title="今回の斤量${x.c.today_weight != null ? Number(x.c.today_weight).toFixed(1) : ""}kgとの差の補正(補正タイムに含む)">(${adjText(x.c.kg_adj)})</small>` : ""}</td>
        <td>${escapeHtml(x.c.jockey || "—")}</td>
        <td title="${escapeAttr(x.c.race_name || "")}">${escapeHtml([formatDateMd(x.c.race_date), x.c.finish_position != null ? `${x.c.finish_position}着` : null].filter(Boolean).join(" "))}</td>
      </tr>`).join("");
  none.sort((a, b) => paceNumberOf(a) - paceNumberOf(b));
  return `${heading}
    ${sorted.length ? `
      <div class="table-wrap">
        <table class="horse-history-table pace-time-table">
          <thead><tr><th>順位</th><th>馬</th><th>補正タイム</th><th>差</th><th>元のタイム</th><th>競馬場</th><th>馬場</th><th>補正</th><th>上がり3F</th><th>斤量</th><th>騎手</th><th>その走</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>` : `<p class="pace-none">この距離を走ったことのある馬はいません</p>`}
    ${none.length ? `<p class="pace-time-none"><span>走なし</span>${none.map(e => `<span class="pace-chip">${paceHorseLabelHtml(e)}</span>`).join("")}</p>` : ""}`;
}

// ---------- 仮想着順(2026-12-07。docs/design/screens.md「仮想着順」。計算はサーバーの _lib/popularity.js の predictFinish) ----------
// race-factors の finish({ cond, cond_assumed, horses: [{ rank, win, time }], calc }。horses と同じ並び)を仮想の着順に並べる。
// 2026-12-22〜 推奨馬タブの先頭に出し、その日の傾向で調整した点を public/finish-calc.js で当てて並べ直す。追加の通信は無い
function finishTimeText(sec) {
  if (sec == null) return "—";
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return m ? `${m}:${s.toFixed(1).padStart(4, "0")}` : s.toFixed(1);
}
// 推奨馬タブの先頭(2026-12-22〜。以前は仮想着順タブ)。horses: 仮想着順(出走馬の並び。調整した点で出し直したもの)、tuned: 調整中か
function paceFinishSectionHtml(rf, horses, tuned) {
  const head = `<h3 class="pace-heading">仮想着順${tuned ? ` <span class="pace-tune-on">調整中</span>` : ""}</h3>`;
  const fin = rf.finish;
  if (!fin || !Array.isArray(horses) || horses.length !== rf.horses.length) return `${head}<p class="pace-none">まだ出せません(式は夜間の計算で作ります)</p>`;
  const pops = Array.isArray(rf.popularity) ? rf.popularity : [];
  const items = rf.horses.map((h, i) => ({ h, f: horses[i], p: pops[i] })).sort((a, b) => a.f.rank - b.f.rank);
  const winTime = items[0]?.f.time ?? null;
  const rows = items.map(({ h, f, p }) => {
    const gap = f.time != null && winTime != null && f.rank > 1 ? `+${(f.time - winTime).toFixed(1)}` : "";
    return `<tr>
      <td>${f.rank}</td>
      <td class="pace-time-horse">${paceHorseLabelHtml(h)}</td>
      <td><strong>${finishTimeText(f.time)}</strong></td>
      <td>${gap}</td>
      <td>${(f.win * 100).toFixed(f.win < 0.1 ? 1 : 0)}%</td>
      <td class="pace-pred-pop">${predictedPopularityText(p)}</td>
    </tr>`;
  }).join("");
  const cond = fin.cond_assumed ? `馬場 ${escapeHtml(fin.cond)}(未発表のため${escapeHtml(fin.cond)}として計算)` : `馬場 ${escapeHtml(fin.cond)}`;
  return `${head}
    <p class="finish-note">${cond}</p>
    <div class="table-wrap">
      <table class="horse-history-table finish-table">
        <thead><tr><th>着順</th><th>馬</th><th>タイム</th><th>着差</th><th title="式で見た1着になる見込み">勝つ見込み</th><th title="${escapeAttr(PREDICTED_POPULARITY_NOTE)}">予想人気</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// レースシミュレーション(2026-12-22 ユーザー要望。仮想着順の下)。材料が無ければ出さない。ゲストも見られる
function raceSimSectionHtml() {
  if (!raceSimInput || !raceSimModule) return "";
  // 開け閉めできる(2026-12-22 ユーザー要望)。開いているかは端末に覚える(最初は開く)
  return `<details class="race-sim-box" ${raceSimOpen() ? "open" : ""}>
    <summary class="pace-heading">レースシミュレーション</summary>
    <p class="finish-note">近走の位置取りと予想ペースで序盤の隊列を作り、残り約600mから仮想着順の着差へ寄せた予測の動きです。コースは1周と直線の長さだけ合わせた楕円です。</p>
    <div class="race-sim"></div>
  </details>`;
}

const RACE_SIM_OPEN_KEY = "raceSimOpen";
function raceSimOpen() {
  try { return localStorage.getItem(RACE_SIM_OPEN_KEY) !== "0"; } catch { return true; }
}

function setupRaceSim() {
  if (raceSimStop) { raceSimStop(); raceSimStop = null; }
  const box = recommendEl?.querySelector(".race-sim-box");
  const root = box?.querySelector(".race-sim");
  if (!root || !raceSimInput || !raceSimModule) return;
  if (!box.dataset.bound) {
    box.dataset.bound = "1";
    box.addEventListener("toggle", () => {
      try { localStorage.setItem(RACE_SIM_OPEN_KEY, box.open ? "1" : "0"); } catch { /* 保存できなくても開閉はできる */ }
      if (box.open) setupRaceSim();
      else { if (raceSimStop) { raceSimStop(); raceSimStop = null; } root.innerHTML = ""; }
    });
  }
  if (!box.open) return; // 閉じている間は作らない(開いたときに作る)
  const sim = raceSimModule.buildRaceSim(raceSimInput);
  if (!sim) { root.innerHTML = `<p class="pace-none">距離・仮想着順が無いため出せません</p>`; return; }
  raceSimStop = raceSimModule.mountRaceSim(root, sim);
}

function renderPace() {
  if (!paceEl || !selectedRace) return;
  raceSimInput = null;
  const entries = paceEntries();
  if (!entries.length) {
    paceEl.innerHTML = `<p class="prediction-no-entries">出走馬が登録されていません。</p>`;
    if (recommendEl) recommendEl.innerHTML = paceEl.innerHTML;
    return;
  }
  paceEl.innerHTML = paceStyleSectionHtml(entries) + paceCorrectedSectionHtml(entries) + paceRatingSectionHtml(entries) + paceJockeySectionHtml();
  if (recommendEl) recommendEl.innerHTML = paceRecommendSectionHtml(entries);
  paceEl.querySelectorAll(".pace-sort-btn[data-sort]").forEach(btn => { // 騎手の表だけ(総合推奨馬の表は data-total-sort)
    btn.addEventListener("click", () => {
      paceJockeySort = btn.dataset.sort;
      renderPace();
    });
  });
  setupPaceTotalSort();
  setupPaceTune();
  recommendEl?.querySelector(".pace-apply-marks-btn")?.addEventListener("click", (e) => applyRecommendMarks(e.currentTarget));
  recommendEl?.querySelector(".pace-advice-buy-btn")?.addEventListener("click", (e) => registerAdviceBets(e.currentTarget));
  // 予算の欄: 数字以外は打てない・↑↓で百の位を1ずつ・Enter で登録(2026-12-23)
  const budgetEl = recommendEl?.querySelector(".pace-advice-budget-input");
  budgetEl?.addEventListener("keydown", (e) => {
    if ([".", ",", "e", "E", "+", "-"].includes(e.key)) e.preventDefault();
    if (e.key === "Enter") { e.preventDefault(); recommendEl.querySelector(".pace-advice-buy-btn")?.click(); return; }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const cur = Number(budgetEl.value) || 0;
    budgetEl.value = String(Math.max(1, Math.round(cur) + (e.key === "ArrowUp" ? 1 : -1)));
    saveAdviceBudget(budgetEl.value);
  });
  budgetEl?.addEventListener("input", () => saveAdviceBudget(budgetEl.value));
  setupRaceSim();
  // 展開・時計タブを表示中なら騎手成績・比率を取得する(取得済み・別タブ表示中なら何もしない)。
  ensureJockeyCourse();
  ensurePaceWeights();
  ensureRaceFactors();
}

// ---------- 馬メモダイアログ(2026-09-25。以前は馬名の展開パネル内のtextarea) ----------
// 入力変更後に自動保存する(短時間の連続入力はデバウンス)。閉じる時は保留中の保存を
// 即時に実行する。メモは馬名キー(全レース共通)なので、ダイアログは開いた馬の名前だけを持つ。
const horseMemoModal = document.getElementById("horse-memo-modal");
const horseMemoTitle = document.getElementById("horse-memo-title");
const horseMemoText = document.getElementById("horse-memo-text");
const horseMemoStatus = document.getElementById("horse-memo-status");
let memoEditingName = null;
let memoSaveTimer = null;

function openHorseMemo(card) {
  const name = normalizeHorseName(card.dataset.horseName);
  if (!name) return;
  memoEditingName = name;
  horseMemoTitle.textContent = `${name} のメモ`;
  horseMemoText.value = horseNotes[name]?.memo || "";
  horseMemoStatus.hidden = true;
  // 自動フォーカスはしない(スマホで開いた瞬間にキーボードが出て画面が動く・拡大されるのを
  // 避ける。入力したい時に入力欄をタップする)。
  horseMemoModal.hidden = false;
}

function closeHorseMemo() {
  if (memoSaveTimer) {
    clearTimeout(memoSaveTimer);
    memoSaveTimer = null;
    saveHorseNote(memoEditingName, horseMemoText.value);
  }
  horseMemoModal.hidden = true;
}

horseMemoText.addEventListener("input", () => {
  clearTimeout(memoSaveTimer);
  const name = memoEditingName;
  const text = horseMemoText.value;
  memoSaveTimer = setTimeout(() => {
    memoSaveTimer = null;
    saveHorseNote(name, text);
  }, 500);
});
document.getElementById("horse-memo-close-btn").addEventListener("click", closeHorseMemo);
horseMemoModal.addEventListener("click", (e) => { if (e.target === horseMemoModal) closeHorseMemo(); });
registerEscToClose(horseMemoModal, closeHorseMemo);

async function saveHorseNote(name, memoRaw) {
  if (!name) return;
  const memo = String(memoRaw ?? "").trim();
  const res = await authedFetch("/api/horse-notes", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({ horse_name: name, memo })
  });
  if (res.ok) {
    horseNotes[name] = { memo };
    updateMemoButtons(name);
  }
  if (memoEditingName === name && !horseMemoModal.hidden) {
    horseMemoStatus.hidden = false;
    horseMemoStatus.textContent = res.ok ? "自動保存済み" : "保存に失敗しました";
    horseMemoStatus.className = `horse-note-status ${res.ok ? "success" : "error"}`;
  }
}

// ---- 重賞メモ(2026-10-12追加。docs/design/graded-race-search.md「重賞メモ」) ----
// 重賞のレースのとき、ヘッダーの「重賞メモ」ボタンからダイアログを開く。重賞1つ×年ごとのメモで、
// このレースの年のメモを編集し、ほかの年のメモを下に表示する(入力欄は graded-race-notes.js)。
// gradedNotes は表示中の重賞のメモ一覧。別の重賞へ切り替えた直後に前の重賞の有無で
// ボタンを強調しないよう、重賞の id と組で持つ。
let gradedNotes = { gradedRaceId: null, notes: [] };
let gradedNotesView = null;
const gradedMemoModal = document.getElementById("graded-memo-modal");

function gradedNotesHaveMemo() {
  const g = selectedRace?.graded;
  return Boolean(g && gradedNotes.gradedRaceId === g.id && gradedNotes.notes.length);
}

function updateGradedMemoButton() {
  const btn = document.getElementById("graded-memo-btn");
  if (btn) btn.classList.toggle("has-memo", gradedNotesHaveMemo());
}

async function loadGradedNotes() {
  const g = selectedRace?.graded;
  if (!g) return;
  try {
    const notes = await fetchGradedRaceNotes(g.id);
    if (selectedRace?.graded?.id !== g.id) return;
    gradedNotes = { gradedRaceId: g.id, notes };
    updateGradedMemoButton();
  } catch {
    // 取得に失敗してもボタンは使える(ダイアログを開いたときに取り直す)。
  }
}

function openGradedMemo() {
  const g = selectedRace?.graded;
  if (!g) return;
  document.getElementById("graded-memo-title").textContent = `${g.name} のメモ`;
  gradedNotesView = mountGradedRaceNotes(document.getElementById("graded-memo-body"), {
    gradedRaceId: g.id,
    year: Number(String(selectedRace.race_date || "").slice(0, 4)) || new Date().getFullYear(),
    notes: gradedNotes.gradedRaceId === g.id ? gradedNotes.notes : undefined,
    onChange(notes) {
      gradedNotes = { gradedRaceId: g.id, notes };
      updateGradedMemoButton();
    },
  });
  gradedMemoModal.hidden = false;
}

function closeGradedMemo() {
  if (gradedNotesView) {
    gradedNotesView.dispose();
    gradedNotesView = null;
  }
  gradedMemoModal.hidden = true;
}

document.getElementById("graded-memo-close-btn").addEventListener("click", closeGradedMemo);
gradedMemoModal.addEventListener("click", (e) => { if (e.target === gradedMemoModal) closeGradedMemo(); });
registerEscToClose(gradedMemoModal, closeGradedMemo);

// ---- コースメモ(2026-12-04。docs/design/data-search.md「コースメモ」。入力のダイアログは course-notes.js) ----
// ヘッダーの下に、このレースのコース(競馬場×芝ダ障×距離)のメモの冒頭を1行で出し、押すと全文(管理者は編集)。
// メモが無ければ、管理者にだけ「コースメモを書く」を出す。courseNote は表示中のコースのメモ(別のコースに切り替えた直後に
// 前のコースのメモを出さないよう、キーと組で持つ)
let courseNote = { key: null, memo: "" };

function courseNoteKey(race) {
  if (!race || !race.track || !race.course_type || !race.distance) return null;
  return `${String(race.track).trim()}|${String(race.course_type).trim()}|${Number(race.distance)}`;
}

function courseNoteLineHtml() {
  const key = courseNoteKey(selectedRace);
  const memo = key && courseNote.key === key ? courseNote.memo : "";
  if (memo) {
    return `<button type="button" class="course-note-open course-note-preview" title="コースメモの全文を見る"><span class="course-note-label">コースメモ</span>${escapeHtml(memo.replace(/\s+/g, " "))}</button>`;
  }
  const isAdmin = Boolean(window.currentUser && window.currentUser.isAdmin);
  return key && isAdmin && !GUEST_VIEW ? `<button type="button" class="course-note-open ghost-btn course-note-add">コースメモを書く</button>` : "";
}

function updateCourseNoteLine() {
  const el = document.getElementById("course-note-line");
  if (el) el.innerHTML = courseNoteLineHtml();
}

async function loadCourseNote() {
  const race = selectedRace;
  const key = courseNoteKey(race);
  if (!key || courseNote.key === key) { updateCourseNoteLine(); return; }
  try {
    const notes = await fetchCourseNotes(String(race.course_type).trim(), Number(race.distance), String(race.track).trim());
    if (courseNoteKey(selectedRace) !== key) return;
    courseNote = { key, memo: notes[0]?.memo || "" };
    updateCourseNoteLine();
  } catch {
    // 読めなくても予想登録は使える(メモを出さないだけ)
  }
}

function openCourseNote() {
  const race = selectedRace;
  const key = courseNoteKey(race);
  if (!key) return;
  openCourseNoteDialog({
    track: String(race.track).trim(),
    course_type: String(race.course_type).trim(),
    distance: Number(race.distance),
    memo: courseNote.key === key ? courseNote.memo : "",
    onSaved(memo) {
      courseNote = { key, memo };
      if (courseNoteKey(selectedRace) === key) updateCourseNoteLine();
    },
  });
}

// 「メモ」ボタンの見た目(メモ登録済みの強調)を、その馬名のメモの有無に合わせる。
// nameを省略すると全馬を更新する。
function updateMemoButtons(name) {
  horsesEl.querySelectorAll(".horse-note-card").forEach(card => {
    const cardName = normalizeHorseName(card.dataset.horseName);
    if (name && cardName !== name) return;
    const btn = card.querySelector(".horse-memo-btn");
    if (!btn || btn.disabled) return;
    const has = Boolean(horseNotes[cardName]?.memo);
    btn.classList.toggle("has-memo", has);
    btn.title = has ? "この馬のメモがあります" : "この馬のメモを入力";
  });
}

async function savePredictionMarks() {
  if (!selectedRace) return;
  const messageEl = document.getElementById("prediction-message");
  const res = await authedFetch("/api/predictions", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({ race_id: selectedRace.id, marks: prediction.marks || [], memo: "" })
  });
  // 戻り値: 保存できたか(2026-10-26。「予想を反映」がメッセージを出し分けるため)
  if (!messageEl) return res.ok;
  if (res.ok) {
    // 予想印は選択直後に画面へ即時反映される(applyPrediction())ため、
    // 「印を自動保存しました」という成功メッセージは表示しない。
    messageEl.hidden = true;
    return true;
  }
  // 保存失敗時のみ、原因が分かるようメッセージを表示する。
  messageEl.hidden = false;
  messageEl.className = "submit-message error";
  messageEl.textContent = "印の保存に失敗しました";
  return false;
}

function applyPrediction() {
  const map = new Map();
  for (const x of (prediction.marks || [])) {
    map.set(Number(x.horse_number), x.mark);
  }
  horsesEl.querySelectorAll(".horse-note-card").forEach(card => {
    if (!card.dataset.horseNumber) return; // 枠番・馬番未確定(セレクトはdisabled)
    const mark = map.get(Number(card.dataset.horseNumber)) || "";
    const select = card.querySelector(".prediction-mark-select");
    if (select) select.value = mark;
  });
  // 馬柱タブの印セレクト(2026-10-03追加)も同じ印で揃える。
  for (const ubEl of [umabashiraEl, umabashiraTrackEl]) { // 同競馬場タブ(2026-12-12)も同じ
    if (!ubEl) continue;
    ubEl.querySelectorAll(".ub-mark-select").forEach(select => {
      if (!select.dataset.horseNumber) return;
      select.value = map.get(Number(select.dataset.horseNumber)) || "";
    });
  }
  renderRaceResults(); // 結果タブの「印」列(2026-10-14。結果タブを見ていないときは何もしない)
}

// 馬メモ(horseNotes)の取得はrenderHorses()より後に完了するため、renderHorses()内で
// 組み立てる「メモ」ボタンは常に「メモ未取得」の状態で描画される
// (2026-08-24。以前の「▼」マークで起きていた同じ問題)。取得完了後のこのタイミングで
// ボタンの「メモあり」の強調を反映する。
function applyHorseNotes() {
  updateMemoButtons();
}

// 過去成績(race_results 由来)を取得する。予想印・馬メモの読み込みからは切り離し、
// 失敗しても握りつぶす(呼び出し側で .catch)。応答が非JSON/エラーでも throw させない。
async function loadHorseHistory() {
  const rid = selectedRace && selectedRace.id;
  if (!rid) return;
  const res = await authedFetch(`/api/races/${rid}/horse-history`);
  // 切り分け用: 応答状況をコンソールに残す(過去成績が出ないときの原因追跡)。
  if (!res.ok) { console.warn("[horse-history] HTTP", res.status, res.statusText); return; }
  const data = await res.json().catch((e) => { console.warn("[horse-history] JSON parse失敗", e); return null; });
  if (!data || typeof data !== "object") return;
  const horseCount = Object.keys(data).length;
  console.info("[horse-history] 取得OK 対象馬数", horseCount);
  // 取得中に別レースへ切り替わっていたら破棄する。
  if (selectedRace && selectedRace.id === rid) {
    horseHistory = data;
    applyHorseHistory();
  }
}

// 過去成績（出走履歴）を各馬の展開パネルへ流し込む。horseHistory の
// 取得は renderHorses() より後に完了するため、applyHorseNotes() と同じくこのタイミングで
// 描画する。0走の馬はセクションごと非表示のまま（従来どおりメモのみ）。
function applyHorseHistory() {
  horsesEl.querySelectorAll(".horse-note-card").forEach(card => {
    const box = card.querySelector(".horse-history");
    if (!box) return;
    const name = normalizeHorseName(card.dataset.horseName);
    const rows = horseHistory[name] || [];
    // 展開パネルは過去成績だけなので、0走の馬も空のパネルにならないよう案内を出す。
    box.innerHTML = rows.length ? renderHorseHistory(rows) : `<p class="horse-history-empty">過去成績はありません</p>`;
  });
  // 馬柱タブ(2026-10-03追加)も過去走が揃ったので描き直す。
  renderUmabashira();
}

// 着順セル。取消・除外・中止は着順が付かないため状態ラベルを出す。
function historyPlaceText(row) {
  const label = { scratched: "取消", excluded: "除外", stopped: "中止" }[row.status];
  if (label) return label;
  if (row.finish_position === null || row.finish_position === undefined) return "—";
  return row.field_size ? `${row.finish_position}着 / ${row.field_size}頭` : `${row.finish_position}着`;
}

function renderHorseHistory(rows) {
  const tbody = rows.map(r => {
    const course = formatCourseText(r.course_type, r.distance) || "—";
    const bw = (r.body_weight !== null && r.body_weight !== undefined)
      ? `${r.body_weight}${r.body_weight_change ? `（${r.body_weight_change}）` : ""}`
      : "—";
    const kinryo = (r.weight_carried !== null && r.weight_carried !== undefined && !Number.isNaN(Number(r.weight_carried)))
      ? Number(r.weight_carried).toFixed(1)
      : "—";
    const pop = (r.win_popularity !== null && r.win_popularity !== undefined) ? `${r.win_popularity}人` : "—";
    const agari = (r.final_furlong_time !== null && r.final_furlong_time !== undefined && !Number.isNaN(Number(r.final_furlong_time)))
      ? Number(r.final_furlong_time).toFixed(1)
      : "—";
    return `
      <tr title="${escapeAttr(r.race_name || "")}">
        <td>${escapeHtml(formatDateMdW(r.race_date))}</td>
        <td>${escapeHtml(`${r.track || ""}${r.race_number ? `${r.race_number}R` : ""}`)}</td>
        <td>${raceClassLabelHtml(r)}${escapeHtml(r.race_name || "—")}</td>
        <td>${escapeHtml(course)}</td>
        <td class="hh-place">${escapeHtml(historyPlaceText(r))}</td>
        <td>${escapeHtml(pop)}</td>
        <td>${escapeHtml(r.jockey || "—")}</td>
        <td>${escapeHtml(kinryo)}</td>
        <td>${escapeHtml(bw)}</td>
        <td>${escapeHtml(r.time_text || "—")}</td>
        <td>${escapeHtml(r.corner_positions || "—")}</td>
        <td>${escapeHtml(agari)}</td>
        <td>${escapeHtml(r.margin || "—")}</td>
      </tr>`;
  }).join("");
  return `
    <div class="horse-history-scroll">
      <table class="horse-history-table">
        <thead>
          <tr><th>日付</th><th>場</th><th>レース名</th><th>コース</th><th>着順</th><th>人気</th><th>騎手</th><th>斤量</th><th>馬体重</th><th>タイム</th><th>通過</th><th>上がり</th><th>着差</th></tr>
        </thead>
        <tbody>${tbody}</tbody>
      </table>
    </div>`;
}

function normalizeHorseName(str) { return String(str ?? "").replace(/[\u3000\s]+/g, " ").trim(); }

// escapeHtml / escapeAttr / formatDate は utils.js のものを使用する
// (2026-09-07: ローカルの formatDate 定義を撤去。utils.js に統合し全画面で
//  「2026/08/24(日)」表記に統一した)

setupPredictionViewTabs();
setupAuth(loadRaces);
