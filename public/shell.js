// マストヘッド(ヘッダーナビ)とログイン画面のマークアップを実行時に生成して注入する。
//
// 2026-09-08新設: 以前は6つのHTML(index/history/stats/prediction/races/admin)が
// ログイン画面(#login-screen)とヘッダー(header.masthead)を丸ごと重複保持しており、
// ナビ項目の追加・並べ替えやログイン画面の文言変更のたびに6ファイルを編集する必要が
// あった。ESモジュールを使わないグローバルスクリプト構成のため、各HTMLで utils.js の
// 直後・auth.js より前に読み込む(auth.js は #login-username 等・data-admin-only 要素を
// 参照するため、それらが生成済みである必要がある)。
//
// 各HTMLが持つべきものは以下だけ:
//   <body data-page="stats">                         ... 現在ページ(ナビのactive判定用)
//   <div id="login-screen" class="screen" hidden></div>  ... 空プレースホルダ
//   <div id="app-screen" class="screen" hidden>
//     <header class="masthead"></header>              ... 空。中身はここで生成
//     <main> ... ページ本体 ... </main>
//   </div>
//
// すでに中身が入っている場合(移行途中等)は上書きしないため、段階的な移行も安全。

(function () {
  // ナビ項目。順序=表示順。page はHTML側 <body data-page="..."> と一致させる。
  // adminOnly:true の項目には data-admin-only hidden を付け、auth.js が
  // ログインユーザーの管理者判定に応じて表示/非表示を切り替える。
  // guestOnly: ゲスト(ゲスト用URLから入った閲覧専用の利用者。2026-10-14。docs/design/guest.md)にだけ出す。
  // guestOk: ゲストにも出す(それ以外はゲストには出さない。body.guest-mode の CSS で隠す)。
  // app: その画面があるアプリ(2026-10-14。アプリの入口の分離。docs/design/app-split.md)。別のアプリの画面は utils.js の appUrl で
  // そのアプリのURLへのリンクにする。roles: そのアプリ(currentAppRole)のときだけナビに出す(省略は全部。手元の "all" は全部出す)
  const NAV_ITEMS = [
    { page: "guest", href: "guest.html", app: "search", label: "今週のレース", guestOnly: true, guestOk: true, roles: ["search"] },
    { page: "buy", href: "index.html", app: "main", label: "馬券購入", roles: ["main"] },
    { page: "history", href: "history.html", app: "main", label: "馬券履歴", roles: ["main"] },
    { page: "stats", href: "stats.html", app: "main", label: "集計", roles: ["main"] },
    // データ検索は 2026-12-23 から馬券帳(main)の中でも開ける(同じ URL のまま。iPhone のホーム画面のアプリで別の URL へ移るとブラウザの枠が出るため)
    { page: "data-search", href: "data-search.html", label: "データ検索", guestOk: true, roles: ["main", "search"] },
    { page: "races", href: "races.html", app: "admin", label: "レース管理", adminOnly: true, roles: ["main", "admin"] },
    { page: "admin", href: "admin.html", app: "admin", label: "管理", adminOnly: true, roles: ["main", "admin"] },
    // 予想・擬似購入用アプリへ戻るリンク。データ検索用にも出す(2026-10-15 ユーザー要望。ゲストにも出すので guestOk)。
    // データ検索用では、馬券帳の画面から移ってきたとき(=馬券帳にログインしている人)だけ出す(下の cameFromMain)
    { page: "main-home", href: "index.html", app: "main", label: "馬券帳へ", guestOk: true, roles: ["admin", "search"] },
  ];
  const appRole = typeof currentAppRole === "function" ? currentAppRole() : "all";
  // データ検索用アプリ: 馬券帳(予想・擬似購入用)の画面から移ってきたか(2026-10-15)。データ検索用は別のURLなので馬券帳のログイン状態は
  // 見られない。代わりに、移ってきたときの referrer(どのサイトから来たか)が馬券帳なら、このタブの間だけ印(sessionStorage)を付ける。
  // 馬券帳はログインしないと開けないので、実質「馬券帳にログインしている人」だけ。直接・ブックマークから開いたゲストには出さない
  const cameFromMain = (() => {
    if (appRole !== "search") return false;
    const KEY = "kb_from_main";
    try {
      const main = typeof APP_URLS === "object" ? APP_URLS.main : "";
      if (main && document.referrer && document.referrer.startsWith(main)) sessionStorage.setItem(KEY, "1");
      return sessionStorage.getItem(KEY) === "1";
    } catch {
      return false;
    }
  })();

  // ページ固有のヘッダーアクションボタン(かごバッジと退場ボタンの間に挿入)。
  // ボタンのidは従来のHTMLと同一。イベント登録は各ページのJS(app.js/races.js等)が
  // 実行時に getElementById で行うため、ここで生成しても従来通り動作する。
  const PAGE_ACTIONS = {
    // history の「CSVインポート」は 2026-10-15 に馬券履歴画面のカレンダーの並びへ移した(history.html。ヘッダーの段がずれるため)
    // races の「出走馬一覧PDFをインポート」「JRAレース結果PDFをインポート」は 2026-10-16 に削除(使っていないため)
    races:
      '<button id="new-race-btn" class="stamp-btn" data-admin-only hidden>＋ レースを登録</button>',
  };

  // ヘッダーのアイコン(2026-12-23。線の色は文字の色に合わせる)
  const ICON_CART = `<svg class="btn-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L20.5 8H6.2"/><circle cx="9.5" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/></svg>`;
  // スマホの下のアイコン(2026-12-23)
  const svgIcon = (body) => `<svg class="btn-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON_TICKET = svgIcon('<path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 5v12" stroke-dasharray="2 2"/>');
  const ICON_HISTORY = svgIcon('<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/>');
  const ICON_SEARCH = svgIcon('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>');
  const ICON_USER = `<svg class="btn-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>`;

  const LOGIN_HTML = `
    <div class="ticket">
      <p class="ticket-eyebrow">MEMBERS ONLY</p>
      <h1 class="ticket-title">馬券帳</h1>
      <p class="ticket-sub">ユーザー名とパスワードを入力して入場してください</p>
      <div id="login-saved" class="login-saved" hidden></div>
      <form id="login-form">
        <input type="text" id="login-username" placeholder="ユーザー名" autocomplete="username" required />
        <input type="password" id="login-password" placeholder="パスワード" autocomplete="current-password" required />
        <button type="submit" id="login-submit-btn">入場する</button>
      </form>
      <p id="login-error" class="error-text" hidden></p>
      <p id="login-mode-hint" class="ticket-sub" style="font-size:.8em"></p>
      <button type="button" id="login-mode-toggle" class="ghost-btn">初めての方はこちら(新規登録)</button>
    </div>`;

  const currentPage = (document.body && document.body.dataset.page) || "";

  const navHtml = NAV_ITEMS.filter((item) => {
    if (appRole === "all") return item.page !== "main-home";
    if (item.page === "main-home" && appRole === "search" && !cameFromMain) return false;
    return !item.roles || item.roles.includes(appRole);
  }).map((item) => {
    const cls = "nav-link" + (item.page === currentPage ? " active" : "");
    // 管理者用アプリでは全員が管理者なので adminOnly で隠さない
    const adminAttr = item.adminOnly && appRole !== "admin" ? " data-admin-only hidden" : "";
    const guestAttr = (item.guestOnly && appRole !== "search" ? " data-guest-only hidden" : "") + (item.guestOk ? " data-guest-ok" : "");
    const href = typeof appUrl === "function" && item.app ? appUrl(item.app, item.href) : item.href;
    return `<a href="${href}" class="${cls}"${adminAttr}${guestAttr}>${item.label}</a>`;
  }).join("");

  const mastheadHtml = `
    <div class="masthead-inner">
      <h1 class="masthead-title">馬券帳</h1>
      <nav class="masthead-nav">${navHtml}</nav>
    </div>
    <div class="masthead-actions">
      <button type="button" id="cart-badge-btn" class="ghost-btn cart-badge-btn svg-icon-btn" title="かご" aria-label="かご">${ICON_CART}<span id="cart-badge-count" class="cart-badge-count" hidden>0</span></button>
      ${PAGE_ACTIONS[currentPage] || ""}
      <span id="current-username" class="current-username"></span>
      <span class="user-switch-wrap"><button type="button" id="user-switch-btn" class="ghost-btn svg-icon-btn" title="ユーザーを切り替える" aria-label="ユーザーを切り替える">${ICON_USER}</button></span>
      <button id="logout-btn" class="ghost-btn" hidden>退場</button><!-- 2026-12-23〜 人のアイコンの一覧の中の「退場」から押す(public/auth.js) -->
    </div>`;

  const loginScreen = document.getElementById("login-screen");
  if (loginScreen && loginScreen.children.length === 0) {
    loginScreen.innerHTML = LOGIN_HTML;
  }

  const masthead = document.querySelector("#app-screen .masthead");
  if (masthead && masthead.children.length === 0) {
    masthead.innerHTML = mastheadHtml;
  }

  // ---- スマホの下のアイコン(2026-12-23。docs/design/screens.md「スマホの下のアイコン」) ----
  // 馬券帳(予想・擬似購入用)のアプリと手元の all、データ検索用のアプリでは馬券帳から移ってきたとき(cameFromMain)。
  // 幅 600px 以下で上のメニューの段を消し、下に4つのアイコンを常に出す(CSS)。
  // 「ユーザー」は public/auth.js がユーザーの一覧を開く。データ検索用のアプリはログインしない(全員ゲスト)ので、
  // 馬券帳の画面へ戻って一覧を開く(#user。auth.js)
  const appScreen = document.getElementById("app-screen");
  const onSearchFromMain = appRole === "search" && cameFromMain;
  if (appScreen && (appRole === "main" || appRole === "all" || onSearchFromMain)) {
    const mainUrl = (path) => (typeof appUrl === "function" ? appUrl("main", path) : path);
    const BOTTOM_ITEMS = [
      { pages: ["buy", "prediction"], href: mainUrl("index.html"), label: "予想・購入", icon: ICON_TICKET },
      { pages: ["history", "stats"], href: mainUrl("history.html"), label: "履歴", icon: ICON_HISTORY },
      { pages: ["data-search"], href: "data-search.html", label: "データ検索", icon: ICON_SEARCH }, // 馬券帳・データ検索用のどちらにもある
    ];
    const nav = document.createElement("nav");
    nav.className = "bottom-nav";
    nav.innerHTML = BOTTOM_ITEMS.map((it) =>
      `<a href="${it.href}" class="bottom-nav-item${it.pages.includes(currentPage) ? " active" : ""}">${it.icon}<span>${it.label}</span></a>`
    ).join("") + (onSearchFromMain
      ? `<a href="${mainUrl("index.html")}#user" class="bottom-nav-item">${ICON_USER.replace('width="20" height="20"', 'width="24" height="24"')}<span>ユーザー</span></a>`
      : `<button type="button" id="bottom-user-btn" class="bottom-nav-item">${ICON_USER.replace('width="20" height="20"', 'width="24" height="24"')}<span>ユーザー</span></button>`);
    appScreen.append(nav);
    document.body.classList.add("has-bottom-nav");

    // 購入履歴・集計: スマホでは「履歴」のアイコンにまとめ、画面の上に切り替えを出す
    if ((currentPage === "history" || currentPage === "stats") && masthead) {
      const tabs = document.createElement("div");
      tabs.className = "mobile-subtabs";
      tabs.innerHTML = [["history", "history.html", "購入履歴"], ["stats", "stats.html", "集計"]]
        .map(([page, href, label]) => `<a href="${href}" class="mobile-subtab${page === currentPage ? " active" : ""}">${label}</a>`).join("");
      masthead.insertAdjacentElement("afterend", tabs);
    }

    // 予想登録・馬券購入: 右下に浮かぶかご(件数は cart.js が .cart-badge-count を全部書き換える)
    if (currentPage === "buy" || currentPage === "prediction") {
      const fab = document.createElement("button");
      fab.type = "button";
      fab.className = "cart-fab cart-badge-btn";
      fab.title = "馬券かご";
      fab.setAttribute("aria-label", "馬券かご");
      fab.innerHTML = `${ICON_CART.replace('width="20" height="20"', 'width="26" height="26"')}<span class="cart-badge-count" hidden>0</span>`;
      fab.addEventListener("click", () => { if (typeof window.openCart === "function") window.openCart(); });
      appScreen.append(fab);
    }
  }
})();
