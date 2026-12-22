// push のたびの「確実な誤り」だけのチェック(2026-12-19。.github/workflows/ci.yml が動かす。手元は `npx --yes eslint@9.39.5`)。
// 見た目・書き方の好みは見ない。宣言していない変数(2026-12-18 に取り込みが HTTP 500 になった stmtRaceIds のような誤り)・
// const への代入・同じキーの重複など、動かすと必ず壊れるものだけ。package.json が無いので外部のパッケージは読み込まない。
import { readFileSync, readdirSync } from "node:fs";

const ro = (names) => Object.fromEntries(names.map((n) => [n, "readonly"]));

// Cloudflare Workers(Pages Functions)と Node の両方にある組み込み
const SHARED = ro([
  "console", "fetch", "Request", "Response", "Headers", "URL", "URLSearchParams", "FormData", "Blob", "File",
  "TextEncoder", "TextDecoder", "crypto", "atob", "btoa", "setTimeout", "clearTimeout", "setInterval", "clearInterval",
  "queueMicrotask", "structuredClone", "AbortController", "AbortSignal", "ReadableStream", "WritableStream",
  "TransformStream", "CompressionStream", "DecompressionStream", "performance", "Intl", "WebAssembly", "caches",
  "DOMException", "Event", "EventTarget", "navigator",
]);
const NODE = ro(["process", "Buffer", "global", "globalThis", "require", "module", "__dirname", "__filename", "setImmediate"]);
const BROWSER = ro([
  "window", "document", "location", "history", "localStorage", "sessionStorage", "alert", "confirm", "prompt",
  "DOMParser", "Node", "NodeFilter", "HTMLElement", "HTMLInputElement", "HTMLSelectElement", "Element", "CustomEvent",
  "KeyboardEvent", "MouseEvent", "MutationObserver", "IntersectionObserver", "ResizeObserver", "requestAnimationFrame",
  "cancelAnimationFrame", "getComputedStyle", "matchMedia", "screen", "FileReader", "Image", "XMLHttpRequest",
  "BroadcastChannel", "open", "close", "print", "scrollTo", "innerWidth", "innerHeight", "devicePixelRatio",
  "opener", "self", "top", "parent", "origin", "isSecureContext", "Option", "ClipboardItem", "pdfjsLib", "GM_xmlhttpRequest",
  "GM", "GM_getValue", "GM_setValue", "GM_info", "unsafeWindow",
]);

// public/ の従来のスクリプト(<script src>)は、同じページの他のファイルの関数・変数を使う。全ファイルの一番外側の宣言を
// まとめて「ある」ものとして扱う(ファイルをまたいだ名前の誤りまでは見ない。ファイルの中の誤りは見つかる)
const PUBLIC_MODULES = ["public/pace-search.js", "public/race-class.js", "public/recommend-marks.js", "public/finish-calc.js", "public/bet-advice.js", "public/race-sim.js"];
const publicGlobals = {};
for (const name of readdirSync("public")) {
  if (!name.endsWith(".js") || PUBLIC_MODULES.includes(`public/${name}`)) continue;
  const src = readFileSync(`public/${name}`, "utf8");
  for (const m of src.matchAll(/^(?:async\s+)?(?:function\s*\*?\s*|class\s+|const\s+|let\s+|var\s+)([A-Za-z_$][\w$]*)/gm)) publicGlobals[m[1]] = "writable";
  // 関数の中から window.名前 = … で外に出したもの(cart.js 等)
  for (const m of src.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) publicGlobals[m[1]] = "writable";
  // 一番外側の分割代入(const { a, b } = …)
  for (const m of src.matchAll(/^(?:const|let|var)\s*\{([^}]*)\}\s*=/gm)) {
    for (const part of m[1].split(",")) {
      const id = part.split(":").pop().split("=")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(id)) publicGlobals[id] = "writable";
    }
  }
}

const RULES = {
  "no-undef": "error",
  "no-const-assign": "error",
  "no-dupe-keys": "error",
  "no-dupe-args": "error",
  "no-dupe-class-members": "error",
  "no-duplicate-case": "error",
  "no-func-assign": "error",
  "no-import-assign": "error",
  "no-obj-calls": "error",
  "no-redeclare": "error",
  "no-self-assign": "error",
  "no-unsafe-negation": "error",
  "use-isnan": "error",
  "valid-typeof": "error",
};

export default [
  { ignores: ["**/node_modules/**", "archive/**", "sample/**", "gen_hash.mjs"] },
  {
    files: ["functions/**/*.js", "scripts/**/*.mjs", "tests/**/*.mjs", "eslint.config.mjs", ...PUBLIC_MODULES],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: { ...SHARED, ...NODE } },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: RULES,
  },
  {
    files: ["public/**/*.js"],
    ignores: PUBLIC_MODULES,
    languageOptions: { ecmaVersion: "latest", sourceType: "script", globals: { ...SHARED, ...BROWSER, ...publicGlobals } },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    // 従来のスクリプトでは、同じ名前の一番外側の宣言が「ページ全体の名前」と重なって見えるため no-redeclare は見ない
    rules: { ...RULES, "no-redeclare": "off" },
  },
];
