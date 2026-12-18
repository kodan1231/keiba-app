// functions/ の全ファイルと、サーバー・夜間の計算と共用の public の部品を実際に読み込む(2026-12-19)。push のたびに
// .github/workflows/ci.yml が動かす。手元でも `node scripts/check-imports.mjs`。
// node --check(構文チェック)では見つからない「読み込んで初めて分かる誤り」を見つける: 同じ名前の二重のエクスポート、
// 無い名前の import、読み込み先のファイルの名前の誤り、一番外側で投げる例外。読み込むだけで、関数は呼ばない(D1 も使わない)。
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith(".js")) files.push(p);
  }
};
walk("functions");
files.push("public/pace-search.js", "public/race-class.js", "public/recommend-marks.js", "scripts/lib/d1-rest.mjs");

let failed = 0;
for (const f of files) {
  try {
    await import(pathToFileURL(resolve(f)).href);
  } catch (e) {
    failed++;
    console.error(`✖ ${f}\n${String(e && e.stack || e).split("\n").slice(0, 4).join("\n")}\n`);
  }
}
console.log(`読み込みチェック: ${files.length} ファイル中 ${failed} 件の誤り`);
process.exit(failed ? 1 : 0);
