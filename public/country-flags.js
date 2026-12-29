// 海外の競馬場の国旗(2026-12-29 ユーザー要望「重賞管理の表内、競馬場について海外は国旗にできる？」・仕様確認済み)。
// 国旗の絵文字は Windows のパソコンでは国旗にならず「AE」のような2文字になるため、簡単な絵(SVG)をここに持つ(細かい模様は省いた形)。
// 使うのは管理画面「重賞管理」の表だけ(public/admin-grades.js)。絵の無い国は今までどおり国名の文字。
// 競馬場名は「メイダン（UAE）」のように国を括弧で持つ(docs/design/overseas-runs.md)。
const COUNTRY_FLAG_SVG = (() => {
  const v = (colors) => colors.map((c, i) => `<rect x="${i * 10}" width="10" height="20" fill="${c}"/>`).join(""); // 縦3色
  const h = (colors) => colors.map((c, i) => `<rect y="${(i * 20) / 3}" width="30" height="${20 / 3 + 0.1}" fill="${c}"/>`).join(""); // 横3色
  const union = (w, hh) => `<svg x="0" y="0" width="${w}" height="${hh}" viewBox="0 0 60 30" preserveAspectRatio="none"><rect width="60" height="30" fill="#012169"/>`
    + '<path d="M0,0 60,30 M60,0 0,30" stroke="#fff" stroke-width="6"/><path d="M0,0 60,30 M60,0 0,30" stroke="#c8102e" stroke-width="2"/>'
    + '<path d="M30,0v30M0,15h60" stroke="#fff" stroke-width="10"/><path d="M30,0v30M0,15h60" stroke="#c8102e" stroke-width="6"/></svg>';
  const petals = [0, 72, 144, 216, 288].map((a) => `<ellipse cx="15" cy="6.6" rx="2" ry="3.6" fill="#fff" transform="rotate(${a} 15 10)"/>`).join("");
  const usStripes = Array.from({ length: 7 }, (_, i) => `<rect y="${(i * 40) / 13}" width="30" height="${20 / 13}" fill="#b22234"/>`).join("");
  return {
    UAE: `<rect width="30" height="20" fill="#000"/><rect width="30" height="13.4" fill="#fff"/><rect width="30" height="6.7" fill="#00732f"/><rect width="8" height="20" fill="#ff0000"/>`,
    サウジアラビア: '<rect width="30" height="20" fill="#006c35"/><rect x="7" y="6" width="16" height="3" rx="1" fill="#fff"/><rect x="8" y="12.5" width="14" height="1.4" fill="#fff"/>',
    香港: `<rect width="30" height="20" fill="#de2910"/>${petals}`,
    フランス: v(["#0055a4", "#fff", "#ef4135"]),
    イギリス: union(30, 20),
    アイルランド: v(["#169b62", "#fff", "#ff883e"]),
    アメリカ: `<rect width="30" height="20" fill="#fff"/>${usStripes}<rect width="13" height="${(20 / 13) * 7}" fill="#3c3b6e"/>`,
    オーストラリア: `<rect width="30" height="20" fill="#012169"/>${union(15, 10)}<circle cx="7.5" cy="15.5" r="1.8" fill="#fff"/>`
      + ["22.5,4", "19,9", "26,8.5", "22.5,16"].map((p) => `<circle cx="${p.split(",")[0]}" cy="${p.split(",")[1]}" r="1.1" fill="#fff"/>`).join(""),
    バーレーン: '<rect width="30" height="20" fill="#ce1126"/><path d="M0,0H9L12,2 9,4 12,6 9,8 12,10 9,12 12,14 9,16 12,18 9,20H0Z" fill="#fff"/>',
    カタール: '<rect width="30" height="20" fill="#8a1538"/><path d="M0,0H9L12,1.1 9,2.2 12,3.3 9,4.4 12,5.5 9,6.6 12,7.7 9,8.8 12,10 9,11.1 12,12.2 9,13.3 12,14.4 9,15.5 12,16.6 9,17.7 12,18.8 9,20H0Z" fill="#fff"/>',
    ドイツ: h(["#000", "#dd0000", "#ffce00"]),
    イタリア: v(["#009246", "#fff", "#ce2b37"]),
  };
})();
// 括弧の中の国名の書き方の違いをそろえる
const COUNTRY_FLAG_ALIASES = { アラブ首長国連邦: "UAE", 米国: "アメリカ", 英国: "イギリス", サウジ: "サウジアラビア" };

// 競馬場名 → { name: 括弧の前, country: 括弧の中, svg: 国旗の SVG | null }。括弧が無ければ null
function overseasTrackParts(track) {
  const m = String(track ?? "").normalize("NFKC").match(/^(.*?)\s*[（(]\s*(.+?)\s*[）)]\s*$/);
  if (!m) return null;
  const country = m[2];
  const key = COUNTRY_FLAG_ALIASES[country] || country;
  const body = COUNTRY_FLAG_SVG[key];
  return { name: m[1], country, svg: body ? `<svg class="country-flag" viewBox="0 0 30 20" preserveAspectRatio="none" role="img" aria-label="${escapeAttr(country)}"><title>${escapeHtml(country)}</title>${body}</svg>` : null };
}

// 表に出す競馬場の HTML(海外で国旗があれば「国旗 メイダン」、無ければ元の文字)
function overseasTrackHtml(track) {
  const p = overseasTrackParts(track);
  if (!p || !p.svg) return escapeHtml(track ?? "");
  return `<span class="track-with-flag" title="${escapeAttr(track)}">${p.svg}${escapeHtml(p.name)}</span>`;
}
