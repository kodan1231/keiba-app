// 管理者向け画面(admin.html)。
// 「未登録レース一覧」: CSVインポートで参照されたがまだレース登録されていない
// 日付・競馬場・レース番号を一覧表示し、レース登録画面へ事前入力付きで遷移できる。
// 「登録ユーザー一覧」: users テーブルの閲覧のみ(編集・削除機能は無し)。
//   2026-08-30追加: 登録日時に加えて最終ログイン日時(JST)も表示する。
// 「騎手名エイリアス管理」(2026-08-16追加): 表記ゆれの騎手名を正しい表記へ統一するための
// 対応表(jockey_aliases)の一覧表示・追加・削除、および既存データへの一括補正。
// 詳細はdocs/design/jockey-aliases.md「騎手名エイリアス管理」参照。

// escapeHtml / formatDateMdW は utils.js のものを使用する
// (2026-09-07: ローカルの formatDate("8/24(日)"形式)を撤去し utils.js の
//  formatDateMdW に統合。呼び出し側も formatDateMdW へ変更済み)

// D1の created_at (datetime('now')) はUTCの "YYYY-MM-DD HH:MM:SS" 形式(タイムゾーン情報なし)
// で保存されている。この文字列をそのまま new Date() に渡すと、末尾にタイムゾーン指定が
// 無い形式の解釈がブラウザによって異なる(UTCとして解釈されるとは限らない)ため、
// 常に明示的にUTCとして解釈したうえで日本時間(JST)に変換して表示する。
// last_login_at(2026-08-30追加)も同じ形式・同じ関数で表示する。
function formatDateTime(s) {
  if (!s) return "";
  const hasTz = /[Zz]|[+-]\d{2}:?\d{2}$/.test(s);
  const iso = hasTz ? s : `${s.replace(" ", "T")}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(s);

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(d).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});

  // 一部環境ではhour12:falseでも24時が"24"表記になることがあるため、"00"に正規化する。
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return `${parts.year}/${parts.month}/${parts.day} ${hour}:${parts.minute}`;
}

async function loadUnregisteredRaces() {
  const table = document.getElementById("unregistered-races-table");
  if (!table) return;
  const res = await authedFetch("/api/admin/unregistered-races");
  if (!res.ok) { table.innerHTML = "<tr><td>読み込みに失敗しました</td></tr>"; return; }
  const data = await res.json();
  const items = data.items || [];
  if (!items.length) {
    table.innerHTML = "<tr><td>未登録のレースはありません</td></tr>";
    return;
  }
  table.innerHTML = `
    <thead><tr><th>日付</th><th>競馬場</th><th>R</th><th>レース名</th><th>取込件数</th><th>購入額合計</th><th></th></tr></thead>
    <tbody>
      ${items.map((it) => `
        <tr>
          <td>${formatDateMdW(it.race_date)}</td>
          <td>${escapeHtml(it.track || "")}</td>
          <td>${it.race_number}R</td>
          <td>${escapeHtml(it.race_name || "")}</td>
          <td>${it.group_count}件</td>
          <td>${formatYen(it.total_amount)}</td>
          <td><a class="ghost-btn" href="races.html?new_date=${encodeURIComponent(it.race_date)}&new_track=${encodeURIComponent(it.track || "")}&new_race_number=${encodeURIComponent(it.race_number)}">登録する</a></td>
        </tr>
      `).join("")}
    </tbody>
  `;
}

// 最終操作日時(2026-12-25〜。以前は最終ログイン日時)。記録がまだ無い人は最終ログイン日時。10分ごとの記録なので最大10分ずれる
function lastActiveText(u) {
  const t = u.last_active_at && (!u.last_login_at || u.last_active_at >= u.last_login_at) ? u.last_active_at : u.last_login_at;
  return t ? formatDateTime(t) : "未ログイン";
}

// ランキング(2026-12-25 ユーザー要望「すぐに再計算する導線」)。前回数えた時刻(GET /api/stats/ranking。保存済みの1行)と「今すぐ数え直す」
// (夜間の計算を ranking_only で手動実行。pace-runner.js の runPaceViaGithub。ランキングだけを数えて終わる)
async function loadRankingAdmin() {
  const st = document.getElementById("ranking-admin-status");
  const btn = document.getElementById("ranking-admin-refresh");
  if (!st || !btn) return null;
  let computedAt = null;
  try {
    const res = await authedFetch("/api/stats/ranking", { cache: "no-store" });
    const d = res.ok ? await res.json() : null;
    computedAt = d?.computed_at || null;
    st.textContent = computedAt ? `前回 ${formatDateTime(computedAt)} に数えました` : "まだ数えていません";
  } catch {
    st.textContent = "前回の時刻を読めませんでした";
  }
  if (!btn.dataset.bound) {
    btn.dataset.bound = "1";
    btn.addEventListener("click", refreshRankingAdmin);
  }
  return computedAt;
}
async function refreshRankingAdmin() {
  const btn = document.getElementById("ranking-admin-refresh");
  const say = (t) => { const el = document.getElementById("ranking-admin-progress"); if (el) el.textContent = t; };
  if (btn) btn.disabled = true;
  try {
    const before = await loadRankingAdmin();
    const g = await runPaceViaGithub({ job: "ranking" }, (text) => say(text.replace("計算待ち 残り0件・", "")));
    if (g.via === "error") { say("頼めませんでした: " + g.message); return; }
    if (g.via === "fallback") { say("GitHub で数えられませんでした: " + g.reason); return; }
    const after = await loadRankingAdmin();
    say(after && after !== before ? "数え直しました。" : "数え直せませんでした(" + (g.conclusion || "保存されていません") + ")。" + (g.url ? "記録: " + g.url : ""));
  } catch (e) {
    say("数え直せませんでした: " + e.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function loadUsers() {
  const table = document.getElementById("users-table");
  if (!table) return;
  const res = await authedFetch("/api/admin/users");
  if (!res.ok) { table.innerHTML = "<tr><td>読み込みに失敗しました</td></tr>"; return; }
  const data = await res.json();
  const items = data.items || [];
  table.innerHTML = `
    <thead><tr><th>ユーザー名</th><th>登録日時(JST)</th><th>最終操作日時(JST)</th><th>操作</th></tr></thead>
    <tbody>
      ${items.map((u) => {
        const isSelf = u.username === window.currentUser?.username;
        return `
        <tr>
          <td>${escapeHtml(u.username)}${isSelf ? "(自分)" : ""}${u.password_reset_pending ? '<span class="ticket-sub" style="display:block">パスワードリセット済み(本人の変更待ち)</span>' : ""}</td>
          <td>${formatDateTime(u.created_at)}</td>
          <td>${lastActiveText(u)}</td>
          <td>${isSelf ? "" : `<button type="button" class="ghost-btn user-reset-pw-btn" data-user-id="${u.id}" data-username="${escapeHtml(u.username)}">パスワードリセット</button>`}</td>
        </tr>`;
      }).join("")}
    </tbody>
  `;

  table.querySelectorAll(".user-reset-pw-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openResetPasswordModal(btn.dataset.userId, btn.dataset.username);
    });
  });
}

// ---------- パスワードリセットモーダル(管理者用) ----------
// 指定ユーザーのパスワードを、管理者が入力した新しいパスワードへ置き換える。
// 本人へは全画面共通のバナーでパスワード変更を促す(functions/api/auth/check.js +
// public/auth.js。強制ではない)。詳細はdocs/design/auth-multiuser.md参照。

function ensureResetPasswordModal() {
  let overlay = document.getElementById("reset-password-modal");
  if (overlay) return overlay;

  overlay = document.createElement("div");
  overlay.id = "reset-password-modal";
  overlay.className = "modal-overlay";
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="modal">
      <h2>パスワードリセット</h2>
      <p class="ticket-sub">対象ユーザー: <strong id="reset-pw-target-name"></strong></p>
      <p class="ticket-sub">ここで設定した新しいパスワードを、本人に別途伝えてください。既存のログインセッションは維持されます。</p>
      <form id="reset-password-form">
        <label class="full">新しいパスワード(8文字以上)
          <input type="password" id="reset-pw-new" autocomplete="new-password" minlength="8" required />
        </label>
        <label class="full">新しいパスワード(確認)
          <input type="password" id="reset-pw-new-confirm" autocomplete="new-password" minlength="8" required />
        </label>
        <p id="reset-password-message" class="submit-message" hidden></p>
        <div class="modal-actions">
          <button type="button" id="reset-password-cancel-btn" class="ghost-btn">キャンセル</button>
          <button type="submit" class="stamp-btn">リセットする</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);

  const form = overlay.querySelector("#reset-password-form");
  const messageEl = overlay.querySelector("#reset-password-message");
  const newInput = overlay.querySelector("#reset-pw-new");
  const confirmInput = overlay.querySelector("#reset-pw-new-confirm");

  function close() {
    overlay.hidden = true;
    form.reset();
    messageEl.hidden = true;
    delete overlay.dataset.userId;
  }

  overlay.querySelector("#reset-password-cancel-btn").addEventListener("click", close);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  if (typeof registerEscToClose === "function") registerEscToClose(overlay, close);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    messageEl.hidden = true;

    const userId = overlay.dataset.userId;
    const next = newInput.value;
    const confirmVal = confirmInput.value;

    if (next !== confirmVal) {
      messageEl.hidden = false;
      messageEl.className = "submit-message error";
      messageEl.textContent = "新しいパスワード(確認)が一致しません。";
      return;
    }
    if (next.length < 8) {
      messageEl.hidden = false;
      messageEl.className = "submit-message error";
      messageEl.textContent = "新しいパスワードは8文字以上で入力してください。";
      return;
    }

    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;

    const res = await authedFetch("/api/admin/reset-user-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: Number(userId), new_password: next }),
    });
    const data = await res.json().catch(() => ({}));

    submitButton.disabled = false;
    messageEl.hidden = false;

    if (res.ok) {
      messageEl.className = "submit-message success";
      messageEl.textContent = `${data.username || ""} のパスワードをリセットしました。本人に新しいパスワードを伝え、ログイン後に変更するよう促してください。`;
      await loadUsers();
      setTimeout(close, 2000);
    } else {
      messageEl.className = "submit-message error";
      messageEl.textContent = data.error || "リセットに失敗しました。";
    }
  });

  return overlay;
}

function openResetPasswordModal(userId, username) {
  const overlay = ensureResetPasswordModal();
  overlay.dataset.userId = userId;
  overlay.querySelector("#reset-pw-target-name").textContent = username || "";
  overlay.hidden = false;
  const newInput = overlay.querySelector("#reset-pw-new");
  if (newInput) newInput.focus();
}

// ---------- APIトークン(2026-09-13追加) ----------
// docs/design/results-import.md「ユーザースクリプトによるHTML取込み」参照。

// netkeiba取込ブックマークレット(2026-10-08。docs/design/netkeiba-bookmarklet.md)。
// 開いている netkeiba のページの HTML を、馬券帳のレース管理画面(?nk=1)へ postMessage で渡す。
// 受け取り側(races-netkeiba-import.js)が準備できたら "nk-ready" を送ってくるので、それを待ってから送る。
// 自動で渡せなかったときのため、同じ内容をクリップボードにもコピーする。
// 2026-10-10: JRA公式(PC版 www.jra.go.jp/JRADB/…)の出走馬一覧・結果ページも対象にした(URL は共通のため、
// どのページかは受け取り側が中身で判定する)。対象を変えたので、登録済みのブックマークは登録し直す必要がある。
// 2026-10-13: netkeiba の過去レースのデータベース(db.netkeiba.com/race/<レースID 12桁>/)も対象にした(登録し直しが必要)。
function setupNetkeibaBookmarklet() {
  const link = document.getElementById("netkeiba-bookmarklet-link");
  if (!link) return;
  const origin = window.location.origin;
  // 2026-11-30: 地方(nar.netkeiba.com)の馬柱・結果以外のページ(レース一覧など)では、ページの中の race_id を集めて送り("nk-list")、
  // 馬券帳のタブから頼まれたレースのページ(同じホストの shutuba_past / result だけ)を1.5秒おきに読んで返す("nk-fetch" → "nk-fetched")。
  // docs/design/netkeiba-bookmarklet.md「地方の一括取り込み」。2026-12-07〜 中央(race.netkeiba.com)も同じ(「中央の一括取り込み」)
  // 2026-12-07〜 結果ページ(result.html)では HTML に加えてページの中の race_id も送り(race_ids)、まとめて取り込むなら
  // 一覧と同じく頼まれたページを読んで返す(「結果ページからまとめて」)
  // 2026-12-21〜 v:2。1ページずつ頼まれたら("nk-fetch1")すぐ読んで返すだけにし、1.5秒の間隔は表に出ている馬券帳のタブが取る。
  // 以前は netkeiba のタブが1.5秒ずつ待っていたが、裏に回ったタブのタイマーを Chrome が遅らせ、数レースごとに止まっていた
  // (タブを一度表に出すと進む)。"nk-fetch"(まとめて頼む)は以前の馬券帳のタブのために残す
  const code = `(()=>{const o=${JSON.stringify(origin)};const H=location.hostname,P=location.pathname;` +
    `const one=(["race.netkeiba.com","nar.netkeiba.com"].includes(H)&&["/race/shutuba_past.html","/race/result.html"].includes(P))||(H==="db.netkeiba.com"&&/^\\/race\\/\\d{12}\\/?$/.test(P))||(H==="www.jra.go.jp"&&P.startsWith("/JRADB/"));` +
    `const NK=["race.netkeiba.com","nar.netkeiba.com"].includes(H),isRes=NK&&P==="/race/result.html";const list=(!one&&NK)||isRes;` +
    `const ids=()=>[...new Set([new URLSearchParams(location.search).get("race_id"),...[...document.querySelectorAll('a[href*="race_id="]')].map(a=>(a.href.match(/race_id=(\\d{12})/)||[])[1])].filter(x=>/^\\d{12}$/.test(x||"")))];` +
    `if(!one&&!list){alert("netkeibaの馬柱(5走)・結果・過去レース(db.netkeiba.com)のページ、netkeibaのレース一覧、またはJRAの出走馬一覧・レース結果のページで押してください");return;}` +
    `let d;if(one){d={type:"nk-page",v:2,url:location.href,html:document.documentElement.outerHTML};if(isRes)d.race_ids=ids();try{navigator.clipboard.writeText(JSON.stringify(d)).catch(()=>{});}catch(e){}}` +
    `else{const r=ids();if(!r.length){alert("このページにレースが見つかりません。netkeibaのレース一覧のページで押してください");return;}d={type:"nk-list",v:2,url:location.href,race_ids:r};}` +
    `const w=window.open(o+"/races.html?nk=1","_blank");let busy=false,stop=false;` +
    `const dec=async r=>{const b=await r.arrayBuffer();let c=((r.headers.get("content-type")||"").match(/charset=([\\w-]+)/i)||[])[1];` +
    `if(!c)c=(new TextDecoder("windows-1252").decode(b.slice(0,4096)).match(/charset=["']?([\\w-]+)/i)||[])[1];try{return new TextDecoder(c||"utf-8").decode(b);}catch(e){return new TextDecoder().decode(b);}};` +
    `const h=async e=>{if(e.origin!==o||!w||e.source!==w)return;` +
    `if(e.data==="nk-ready"){w.postMessage(d,o);if(!list)removeEventListener("message",h);return;}` +
    `const get=async u=>{let x=null;try{x=new URL(u);}catch(err){}` +
    `if(!x||x.origin!==location.origin||!/^\\/race\\/(shutuba_past|result)\\.html$/.test(x.pathname)||!/^\\?race_id=\\d{12}$/.test(x.search)){w.postMessage({type:"nk-fetched",url:String(u),error:"対象外のURL"},o);return;}` +
    `try{const r=await fetch(x.href,{credentials:"include"});if(!r.ok)throw new Error("HTTP "+r.status);w.postMessage({type:"nk-fetched",url:x.href,html:await dec(r)},o);}` +
    `catch(err){w.postMessage({type:"nk-fetched",url:x.href,error:String(err&&err.message||err)},o);}};` +
    `const m=e.data;if(list&&m&&m.type==="nk-fetch-cancel"){stop=true;return;}` +
    `if(list&&m&&m.type==="nk-fetch1"&&typeof m.url==="string"){get(m.url);return;}` +
    `if(!list||busy||!m||m.type!=="nk-fetch"||!Array.isArray(m.urls))return;busy=true;stop=false;` +
    `for(const u of m.urls){if(stop)break;await get(u);await new Promise(s=>setTimeout(s,1500));}` +
    `busy=false;w.postMessage({type:"nk-fetch-done"},o);};` +
    `addEventListener("message",h);})()`;
  link.href = "javascript:" + encodeURIComponent(code);
  link.addEventListener("click", (e) => {
    e.preventDefault();
    alert("このリンクはブックマークバーへドラッグして登録してください(ここで押しても動きません)。");
  });
}

// ---------- D1の使用量(2026-10-08) ----------
// GET /api/admin/d1-usage(Cloudflare の分析API。D1 の読み取りには数えられない)。管理画面だけに出す
// (一般の利用者に不安を与えないため)。一括補正などの重い操作の前にも確認を出す(confirmHeavyOperation)。
const D1_WARN_RATIO = 0.5;
const D1_DANGER_RATIO = 0.8;

async function fetchD1Usage(fresh) {
  try {
    const res = await authedFetch(`/api/admin/d1-usage${fresh ? "?fresh=1" : ""}`);
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

function d1UsageLevel(ratio) {
  return ratio >= D1_DANGER_RATIO ? "danger" : ratio >= D1_WARN_RATIO ? "warn" : "ok";
}

function renderD1Usage(u) {
  const el = document.getElementById("d1-usage");
  if (!el) return;
  if (!u) { el.innerHTML = `<p class="submit-message error">使用量を取得できませんでした。</p>`; return; }
  if (!u.configured) {
    el.innerHTML = `<p class="ticket-sub">未設定です。Cloudflare で API トークン(権限「Account Analytics: Read」と「D1: Read」)を作り、Pages の秘密情報 <code>CF_ANALYTICS_TOKEN</code> に登録してください(手順は docs/design/ops.md「D1の使用量の確認」)。</p>`;
    return;
  }
  if (!u.ok) { el.innerHTML = `<p class="submit-message error">${escapeHtml(u.error || "取得に失敗しました")}</p>`; return; }
  const meter = (label, used, limit) => {
    const ratio = limit ? used / limit : 0;
    const pct = Math.min(100, ratio * 100);
    return `<div class="d1-meter d1-${d1UsageLevel(ratio)}">
      <div class="d1-meter-head"><span>${label}</span><b>${pct.toFixed(1)}%</b><span class="ticket-sub">${used.toLocaleString()} / ${limit.toLocaleString()}行</span></div>
      <div class="d1-meter-bar"><span style="width:${pct.toFixed(1)}%"></span></div>
    </div>`;
  };
  const rows = (u.databases || []).map((d) => `<tr>
      <td>${escapeHtml(d.name)}${d.isThisApp ? "(このアプリ)" : ""}</td>
      <td class="num">${d.rowsRead.toLocaleString()}</td><td class="num">${d.rowsWritten.toLocaleString()}</td></tr>`).join("");
  el.innerHTML = `
    ${meter("読み取り", u.total.rowsRead, u.limits.rowsRead)}
    ${meter("書き込み", u.total.rowsWritten, u.limits.rowsWritten)}
    <p class="ticket-sub">リセット: ${escapeHtml(formatDateTime(u.resetAt))}(日本時間) / 取得: ${escapeHtml(formatDateTime(u.fetchedAt))}</p>
    ${rows ? `<div class="table-wrap"><table class="stats-table"><thead><tr><th>データベース</th><th>読み取り</th><th>書き込み</th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}
    ${d1TopQueriesHtml(u.topQueries)}`;
}

// 今日の重い問い合わせ(このアプリのDB。読み取り行数の多い順に10件)。1回あたりの行数が大きいものは要注意。
function d1TopQueriesHtml(list) {
  if (!Array.isArray(list) || !list.length) return "";
  const rows = list.map((q) => `<tr>
      <td class="num">${q.rowsRead.toLocaleString()}</td>
      <td class="num">${q.count.toLocaleString()}</td>
      <td class="num">${Math.round(q.rowsRead / Math.max(1, q.count)).toLocaleString()}</td>
      <td class="d1-query-text">${escapeHtml(q.query)}</td></tr>`).join("");
  return `<details class="d1-top-queries"><summary>重い問い合わせ(今日・読み取り行数の多い順に10件)</summary>
    <div class="table-wrap"><table class="stats-table"><thead><tr><th>読み取り</th><th>回数</th><th>1回あたり</th><th>問い合わせ</th></tr></thead><tbody>${rows}</tbody></table></div>
  </details>`;
}

async function loadD1Usage(fresh) {
  renderD1Usage(await fetchD1Usage(fresh));
}

function setupD1UsageButton() {
  document.getElementById("d1-usage-refresh-btn")?.addEventListener("click", () => loadD1Usage(true));
  document.getElementById("app-version-refresh-btn")?.addEventListener("click", () => loadAppVersion(true));
}

// 一括補正など、D1 の読み取り・書き込みを大きく消費する操作の前の確認。今日の使用量を添え、
// 半分を超えていれば明日(日本時間9時以降)に回すよう促す。使用量が取れなくても確認だけは出す。
// 確認の画面がすぐ閉じた(押す間もなく false が返った)ときは、ブラウザがダイアログを止めているとみなす(2026-10-28。
// 「今すぐ計算」を押しても何も起きないように見えた件)。呼び出し側は heavyConfirmSuppressed() で知らせる
let lastHeavyConfirmSuppressed = false;
function heavyConfirmSuppressed() {
  return lastHeavyConfirmSuppressed;
}
async function confirmHeavyOperation(message) {
  const u = await fetchD1Usage(true);
  let usageText = "";
  if (u && u.configured && u.ok) {
    renderD1Usage(u);
    const r = u.total.rowsRead / u.limits.rowsRead;
    const w = u.total.rowsWritten / u.limits.rowsWritten;
    usageText = `\n\n今日のD1使用量: 読み取り ${(r * 100).toFixed(1)}% / 書き込み ${(w * 100).toFixed(1)}%`;
    if (Math.max(r, w) >= D1_WARN_RATIO) {
      usageText += "\n※ 既に半分を超えています。上限を超えると翌朝9時まで全画面が止まるため、日本時間9時以降に回すことをおすすめします。";
    }
  }
  const t0 = Date.now();
  const ok = confirm(message + usageText);
  lastHeavyConfirmSuppressed = !ok && Date.now() - t0 < 50;
  return ok;
}
// 止められているときの案内(画面の文言)
const HEAVY_CONFIRM_SUPPRESSED_TEXT = "確認の画面が出ませんでした(ブラウザがこのページのダイアログを止めている可能性があります)。タブを閉じて開き直してから、もう一度押してください";

// ---------- 重い機能の自動一時停止(2026-10-08) ----------
// API: GET/PUT /api/admin/service-guard(functions/api/admin/service-guard.js)。仕様は docs/design/ops.md「重い機能の自動一時停止」。
function renderServiceGuard(d) {
  const statusEl = document.getElementById("guard-status");
  if (!statusEl) return;
  if (!d || !d.settings) { statusEl.textContent = "設定を読み込めませんでした。"; return; }
  const s = d.settings;
  const pctOf = (r) => (r === null || r === undefined ? null : (r * 100).toFixed(1));
  const readPct = pctOf(d.state.readRatio), writePct = pctOf(d.state.writeRatio);
  const usageText = readPct !== null ? `読み取り ${readPct}%・書き込み ${writePct}%` : null;
  const overriding = s.overrideUntil && Date.parse(s.overrideUntil) > Date.now();
  let text;
  if (d.state.active && d.state.reason === "manual") text = "現在: 手動で一時停止中です。";
  else if (d.state.active) {
    const parts = [];
    if (d.state.readActive) parts.push(`読み取り ${readPct}% がしきい値 ${s.thresholdPercent}% 以上`);
    if (d.state.writeActive) parts.push(`書き込み ${writePct}% がしきい値 ${s.writeThresholdPercent}% 以上`);
    text = `現在: 一時停止中です(${parts.join("、")})。`;
  } else if (overriding) text = `現在: 解除中です(${formatDateTime(s.overrideUntil)}まで自動では止めません)。`;
  else if (!s.enabled) text = "現在: 自動一時停止は使っていません。";
  else text = `現在: 動作中です${usageText ? `(${usageText})` : ""}。`;
  if (!d.tokenConfigured) text += " ※ CF_ANALYTICS_TOKEN が未設定のため、使用量による自動停止は働きません(手動停止は使えます)。";
  statusEl.textContent = text;
  document.getElementById("guard-enabled").checked = s.enabled;
  document.getElementById("guard-threshold").value = s.thresholdPercent;
  document.getElementById("guard-write-threshold").value = s.writeThresholdPercent;
  document.getElementById("guard-manual").checked = s.manualPause;
  const checks = (name, selected) => d.features.map((f) => `
    <label class="guard-check"><input type="checkbox" name="${name}" value="${escapeAttr(f.key)}" ${selected.includes(f.key) ? "checked" : ""}/><span>${escapeHtml(f.label)}</span></label>`).join("");
  document.getElementById("guard-targets").innerHTML = checks("guard-target", s.targets);
  document.getElementById("guard-write-targets").innerHTML = checks("guard-write-target", s.writeTargets);
  document.getElementById("guard-clear-override-btn").hidden = !overriding;
}

async function loadServiceGuard() {
  try {
    const res = await authedFetch("/api/admin/service-guard");
    renderServiceGuard(res.ok ? await res.json() : null);
  } catch { renderServiceGuard(null); }
}

async function putServiceGuard(body, okText) {
  const msg = document.getElementById("guard-message");
  const res = await authedFetch("/api/admin/service-guard", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  msg.hidden = false;
  if (res.ok) {
    msg.className = "submit-message success";
    msg.textContent = okText;
    renderServiceGuard(data);
  } else {
    msg.className = "submit-message error";
    msg.textContent = data.error || "保存に失敗しました。";
  }
}

function setupServiceGuardForm() {
  const form = document.getElementById("guard-form");
  if (!form) return;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    putServiceGuard({
      enabled: document.getElementById("guard-enabled").checked,
      thresholdPercent: Number(document.getElementById("guard-threshold").value),
      targets: [...form.querySelectorAll('input[name="guard-target"]:checked')].map((i) => i.value),
      writeThresholdPercent: Number(document.getElementById("guard-write-threshold").value),
      writeTargets: [...form.querySelectorAll('input[name="guard-write-target"]:checked')].map((i) => i.value),
      manualPause: document.getElementById("guard-manual").checked,
    }, "保存しました(反映まで最大1分かかります)。");
  });
  document.getElementById("guard-override-btn").addEventListener("click", () => {
    if (!confirm("今日のリセット(日本時間9時)まで、使用量による自動一時停止をしません。使用量が上限を超えると全画面が止まるおそれがあります。解除しますか?")) return;
    putServiceGuard({ action: "override" }, "解除しました(反映まで最大1分かかります)。");
  });
  document.getElementById("guard-clear-override-btn").addEventListener("click", () => {
    putServiceGuard({ action: "clear_override" }, "解除をやめました(自動一時停止が有効です)。");
  });
}

async function loadApiTokenStatus() {
  const statusEl = document.getElementById("api-token-status");
  const issueBtn = document.getElementById("api-token-issue-btn");
  const revokeBtn = document.getElementById("api-token-revoke-btn");
  if (!statusEl) return;

  const res = await authedFetch("/api/admin/api-token");
  if (!res.ok) { statusEl.textContent = "読み込みに失敗しました"; return; }
  const data = await res.json();

  statusEl.textContent = data.hasToken
    ? `発行済み(${formatDateTime(data.createdAt)})`
    : "未発行";
  if (revokeBtn) revokeBtn.hidden = !data.hasToken;
  if (issueBtn) issueBtn.textContent = data.hasToken ? "トークンを再発行する" : "トークンを発行する";
}

function setupApiTokenButtons() {
  const issueBtn = document.getElementById("api-token-issue-btn");
  const revokeBtn = document.getElementById("api-token-revoke-btn");
  const valueEl = document.getElementById("api-token-value");
  if (!issueBtn) return;

  issueBtn.addEventListener("click", async () => {
    if (!confirm("トークンを発行しますか？既存のトークンがあれば無効になり、ユーザースクリプト側の設定も更新が必要になります。")) return;
    issueBtn.disabled = true;
    const res = await authedFetch("/api/admin/api-token", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    issueBtn.disabled = false;
    if (!res.ok) {
      alert(data.error || "発行に失敗しました。");
      return;
    }
    if (valueEl) {
      valueEl.hidden = false;
      valueEl.innerHTML = `新しいトークン(この画面を離れると二度と表示されません): <code>${escapeHtml(data.token)}</code>`;
    }
    await loadApiTokenStatus();
  });

  if (revokeBtn) {
    revokeBtn.addEventListener("click", async () => {
      if (!confirm("トークンを無効化しますか？ユーザースクリプトからの送信ができなくなります。")) return;
      revokeBtn.disabled = true;
      const res = await authedFetch("/api/admin/api-token", { method: "DELETE" });
      revokeBtn.disabled = false;
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "無効化に失敗しました。");
        return;
      }
      if (valueEl) { valueEl.hidden = true; valueEl.innerHTML = ""; }
      await loadApiTokenStatus();
    });
  }
}

// ---------- 登録済み一覧の開閉(2026-10-02追加) ----------
// 騎手名エイリアス・馬名エイリアス・重賞の登録済み一覧は件数が増えてきたため、
// <details class="admin-collapsible">(初期状態は閉じる。開閉状態は保存しない)で囲み、
// 見出しに件数を出す。一覧の再読み込み(追加・削除後)は<table>の中身だけを書き換えるため、
// 開閉状態はそのまま保たれる。null は読み込み失敗(件数を出さない)。
function setCollapsibleCount(tableId, count) {
  const el = document.querySelector(`.admin-collapsible-count[data-count-for="${tableId}"]`);
  if (el) el.textContent = count === null ? "" : `(${count}件)`;
}

// 騎手名・馬名・調教師名エイリアスは admin-aliases.js、重賞管理・比率・自動計算は admin-pace.js、
// ゲスト閲覧・おすすめの買い目・予想人気の検証・データ点検は admin-review.js(2026-12-23 リファクタリングで分けた)

// ---------- 今の版(2026-12-16 ユーザー要望。docs/design/ops.md「今の版の確認」) ----------
// GitHub の main の最新のコミットと、Cloudflare がそのコミットに付ける「Cloudflare Pages: <プロジェクト>」(公開の結果と時刻)を、
// サーバー(GET /api/admin/app-version)経由で読む。D1 は使わない。
// 最初はブラウザから GitHub を直接読んでいたが、iPhone で応答が返らず「読み込み中…」のままになったため、サーバー経由にした(2026-12-16)
const VERSION_APPS = [
  { project: "keiba-yosou-app", label: "予想・擬似購入" },
  { project: "keiba-search", label: "データ検索" },
  { project: "keiba-admin", label: "管理者用(この画面)", self: true },
];

function jstDateTimeText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

async function loadAppVersion(fresh = false) {
  const box = document.getElementById("app-version");
  if (!box) return;
  box.innerHTML = '<p class="ticket-sub">読み込み中…</p>';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000); // 返ってこないときに「読み込み中…」のままにしない
  try {
    const res = await authedFetch(`/api/admin/app-version${fresh ? "?fresh=1" : ""}`, { signal: ctrl.signal });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `読み込みに失敗しました(HTTP ${res.status})`);
    const c = d.commit;
    const runs = Array.isArray(d.runs) ? d.runs : [];
    const loadedAt = performance.timeOrigin; // この画面を開いた時刻
    const rows = VERSION_APPS.map((app) => {
      const r = runs.find((x) => x.name === `Cloudflare Pages: ${app.project}`);
      let state;
      if (!r) state = '<span class="version-wait">反映待ち(まだ始まっていない)</span>';
      else if (r.status !== "completed") state = '<span class="version-wait">反映中</span>';
      else if (r.conclusion === "success") {
        state = `<span class="version-ok">反映済み</span> ${escapeHtml(jstDateTimeText(r.completed_at))}`;
        if (app.self) {
          state += Date.parse(r.completed_at) > loadedAt
            ? ' <span class="version-ng">この画面は古い版です。</span><button type="button" class="ghost-btn" id="app-version-reload-btn">再読み込み</button>'
            : ' (この画面は最新の版です)';
        }
      } else state = `<span class="version-ng">失敗(${escapeHtml(r.conclusion || "")})</span>`;
      return `<tr><td>${escapeHtml(app.label)}</td><td>${state}</td></tr>`;
    }).join("");
    const msg = String(c.message || "");
    box.innerHTML = `<p>最新のコミット: <b>${escapeHtml(jstDateTimeText(c.date))}</b>
        <a href="${escapeAttr(c.html_url || "")}" target="_blank" rel="noopener"><code>${escapeHtml(c.sha.slice(0, 7))}</code></a><br>
        <span class="ticket-sub">${escapeHtml(msg.length > 120 ? msg.slice(0, 120) + "…" : msg)}</span></p>
      <div class="table-wrap"><table class="stats-table"><thead><tr><th>アプリ</th><th>反映</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    document.getElementById("app-version-reload-btn")?.addEventListener("click", () => location.reload());
  } catch (e) {
    const text = e?.name === "AbortError" ? "応答がありません。「最新にする」を押してください" : (e?.message || String(e));
    box.innerHTML = `<p class="ticket-sub">${escapeHtml(text)}</p>`;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- タブ(2026-10-14。docs/design/screens.md「管理画面」) ----------
// 開いたタブの欄だけ表示し、データはそのタブを初めて開いたときに読む(以前は画面を開くと全部の欄を読んでいた)。
// 開くタブ: URL の #タブ名 → 前回開いたタブ(この端末の localStorage)→ 状況。
const ADMIN_TAB_LOADERS = {
  status: () => [loadAppVersion(), loadD1Usage(false), loadServiceGuard()],
  import: () => [loadUnregisteredRaces(), loadDataAudit(), loadApiTokenStatus()], // 未登録レース一覧は取り込みタブ(2026-10-14)。データ点検(2026-12-12)
  alias: () => [loadJockeyAliases(), loadHorseAliases(), setupHorseIndex(), loadTrainerAliases()],
  // 2026-12-29 ユーザー要望: 「重賞・予想」→ 予想管理(比率・買い目・予想人気・コースの傾向)と重賞管理(中央・地方・海外の重賞・格付け・海外の成績。admin-grades.js)に分け、「競馬場」タブは無くした
  predict: () => [loadPaceWeights(), loadBetAdviceList(), loadPopularityReview(), loadCourseBiasAdmin()],
  graded: () => [loadGradedRaces(), loadNarGradedList(), loadOvsGradedAdmin(), loadGradeLevelsAdmin(), loadJraTransferAdmin(), loadOverseasAdmin()], // 重賞の一覧は中央・地方・海外を1つの表(admin-grades.js)
  users: () => [loadUsers(), loadRankingAdmin(), loadGuestAdmin()], // ゲスト閲覧もユーザータブ(2026-10-14。当初は「ゲスト」タブ)
};
// 以前のタブ名(ブックマーク・前回のタブの復元用)
const ADMIN_TAB_ALIASES = { guest: "users", track: "graded" }; // track: 「競馬場」タブ(〜2026-12-28)
const ADMIN_TAB_STORAGE_KEY = "admin_tab";
const adminTabLoaded = new Set();

function showAdminTab(tab) {
  tab = ADMIN_TAB_ALIASES[tab] || tab;
  if (!ADMIN_TAB_LOADERS[tab]) tab = "status";
  document.querySelectorAll("[data-admin-tab-btn]").forEach((b) => {
    const on = b.dataset.adminTabBtn === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll("[data-admin-tab]").forEach((s) => { s.hidden = s.dataset.adminTab !== tab; });
  try { localStorage.setItem(ADMIN_TAB_STORAGE_KEY, tab); } catch { /* 保存できなくても表示はできる */ }
  if (location.hash !== `#${tab}`) history.replaceState(null, "", `#${tab}`);
  if (!adminTabLoaded.has(tab)) {
    adminTabLoaded.add(tab);
    Promise.all(ADMIN_TAB_LOADERS[tab]()).catch((e) => console.error("admin tab load failed", e));
  }
}

// 大項目の開け閉め(2026-12-25 ユーザー要望。data-admin-fold の付いた節。今は全タブの全部)。見出しを押すと中身を隠す。
// 開け閉めはブラウザに見出しごとに覚える(localStorage の adminFolded。最初は開く)
const ADMIN_FOLD_STORAGE_KEY = "adminFolded";
function setupAdminFolds() {
  let folded = {};
  try { folded = JSON.parse(localStorage.getItem(ADMIN_FOLD_STORAGE_KEY) || "{}") || {}; } catch { folded = {}; }
  document.querySelectorAll("section[data-admin-fold]").forEach((sec) => {
    const h = sec.querySelector(":scope > .stats-section-title");
    if (!h) return;
    const key = h.textContent.trim();
    h.classList.add("admin-fold-title");
    h.tabIndex = 0;
    h.setAttribute("role", "button");
    const apply = (on) => {
      sec.classList.toggle("is-folded", on);
      h.setAttribute("aria-expanded", on ? "false" : "true");
    };
    apply(!!folded[key]);
    const toggle = () => {
      const on = !sec.classList.contains("is-folded");
      apply(on);
      if (on) folded[key] = true; else delete folded[key];
      try { localStorage.setItem(ADMIN_FOLD_STORAGE_KEY, JSON.stringify(folded)); } catch { /* 覚えられなくても開け閉めはできる */ }
    };
    h.addEventListener("click", toggle);
    h.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
  });
}

function setupAdminTabs() {
  setupAdminFolds();
  document.querySelectorAll("[data-admin-tab-btn]").forEach((b) => b.addEventListener("click", () => showAdminTab(b.dataset.adminTabBtn)));
  window.addEventListener("hashchange", () => showAdminTab(location.hash.slice(1)));
  let saved = null;
  try { saved = localStorage.getItem(ADMIN_TAB_STORAGE_KEY); } catch { /* 読めなければ状況タブ */ }
  showAdminTab(location.hash.slice(1) || saved || "status");
}


setupAuth(onReady);