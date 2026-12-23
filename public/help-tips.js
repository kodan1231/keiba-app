// データ検索の画面の説明文を「?」にまとめる(2026-12-23。docs/design/data-search.md「説明の ? アイコン」)。
// 見出しの下の説明文(.stats-note・#hi-ranking-note)を隠し、見出しの横に「?」を出す。押すと吹き出しで説明を出す。
// 見出しの無い説明文は、その場所に「?」だけを置く。データの状態を知らせる注意書きは .stats-note-keep を付けて対象から外す。
// 説明文は各画面のスクリプトが後から書き換える・作ることがあるので、MutationObserver で追いかける(中身が空なら「?」も出さない)
(function () {
  const root = document.querySelector('body[data-page="data-search"] main');
  if (!root) return;
  const SELECTOR = ".stats-note:not(.stats-note-keep), #hi-ranking-note";

  // 説明文の直前の見出し(直前の要素が見出しか、見出しを含む段なら、その最後の見出し)
  function headingFor(note) {
    const prev = note.previousElementSibling;
    if (!prev) return null;
    if (/^H[23]$/.test(prev.tagName)) return prev;
    const hs = prev.querySelectorAll("h2, h3");
    return hs.length ? hs[hs.length - 1] : null;
  }

  let pop = null;
  function closePop() {
    if (pop) { pop.remove(); pop = null; }
  }
  function openPop(btn, note) {
    if (pop && pop.dataset.owner === btn.dataset.helpId) { closePop(); return; }
    closePop();
    pop = document.createElement("div");
    pop.className = "help-pop";
    pop.dataset.owner = btn.dataset.helpId;
    pop.setAttribute("role", "tooltip");
    pop.innerHTML = note.innerHTML; // 各画面が組み立てた説明文(エスケープ済み)をそのまま写す
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth;
    pop.style.left = `${Math.round(Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8)))}px`;
    const below = r.bottom + 6;
    pop.style.top = below + pop.offsetHeight > window.innerHeight - 8 && r.top > pop.offsetHeight + 14
      ? `${Math.round(r.top - pop.offsetHeight - 6)}px`
      : `${Math.round(below)}px`;
  }

  let seq = 0;
  function convert(note) {
    if (note.dataset.helpDone) return;
    note.dataset.helpDone = "1";
    note.classList.add("help-note-src");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "help-btn";
    btn.textContent = "?";
    btn.title = "説明";
    btn.setAttribute("aria-label", "説明を表示");
    btn.dataset.helpId = String(++seq);
    const h = headingFor(note);
    if (h && h.id) {
      // id のある見出しは各画面が textContent で書き換えるので、中ではなく直後に置く(見出しの段は横並び)
      h.after(btn);
    } else if (h) {
      h.append(btn);
    } else {
      const row = document.createElement("div");
      row.className = "help-row";
      row.append(btn);
      note.before(row);
    }
    const sync = () => { btn.hidden = !note.textContent.trim(); };
    sync();
    new MutationObserver(sync).observe(note, { childList: true, characterData: true, subtree: true });
    btn.addEventListener("click", (e) => { e.stopPropagation(); openPop(btn, note); });
  }

  function scan(node) {
    if (!(node instanceof Element)) return;
    if (node.matches(SELECTOR)) convert(node);
    node.querySelectorAll(SELECTOR).forEach(convert);
  }
  scan(root);
  new MutationObserver((list) => {
    for (const m of list) m.addedNodes.forEach(scan);
  }).observe(root, { childList: true, subtree: true });

  document.addEventListener("click", (e) => { if (pop && !pop.contains(e.target)) closePop(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); });
  window.addEventListener("resize", closePop);
  window.addEventListener("scroll", (e) => { if (pop && !(e.target instanceof Node && pop.contains(e.target))) closePop(); }, true);
})();
