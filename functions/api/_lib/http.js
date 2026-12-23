// HTTPリクエスト/レスポンスの定型処理。
// 2026-09-07新設: 各エンドポイントに散在していた以下の定型コードを集約する。
//   - JSONボディのparse + 失敗時の400レスポンス
//     (`let data; try { data = await request.json(); } catch { return ... }` が13ファイル)
//   - 正の整数IDのバリデーション + 不正時の400レスポンス(6ファイル)
//   - エラーJSONレスポンスの組み立て
// 以前は predictions/index.js だけが独自の `jsonError` を持ち、他は
// `Response.json({ error }, { status })` と `new Response(JSON.stringify({ error }), ...)` が
// 混在していた。本モジュールは前者(`Response.json`相当。Content-Typeが必ず付く)へ統一する。
//
// 使い方はいずれも「成功時は値・失敗時は { error: Response } を返す」形に揃えており、
// 呼び出し側は `const { data, error } = await readJsonBody(request); if (error) return error;`
// のように書く。

/**
 * エラーJSON(`{ error: message, ...extra }`)を指定ステータスで返す。
 * @param {string} message - 画面に表示するエラーメッセージ
 * @param {number} [status=400]
 * @param {object} [extra] - error以外に含める追加フィールド(requires_confirmation 等)
 * @returns {Response}
 */
export function jsonError(message, status = 400, extra) {
  return Response.json({ error: message, ...(extra || {}) }, { status });
}

/**
 * リクエストボディをJSONとしてparseする。
 * @param {Request} request
 * @returns {Promise<{ data: any } | { error: Response }>} 成功時 { data }、失敗時 { error }(400)
 */
export async function readJsonBody(request) {
  try {
    return { data: await request.json() };
  } catch {
    return { error: jsonError("リクエストが不正です", 400) };
  }
}

/**
 * 正の整数ID(1以上)をparse・検証する。
 * @param {*} raw - `params.id` やクエリパラメータの生値
 * @param {string} [label="ID"] - エラーメッセージに使う名称(例: "race_id" → "race_idが不正です")
 * @returns {{ id: number } | { error: Response }} 成功時 { id }、失敗時 { error }(400)
 */
export function parsePositiveIntId(raw, label = "ID") {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return { error: jsonError(`${label}が不正です`, 400) };
  }
  return { id };
}

// db.batch()に一度に積む文の数の上限(安全のためのチャンク分割)。
// 2026-09-19新設: 元々 functions/api/tickets/bulk.js にローカル実装していたものを
// 共通化した。管理画面の「既存データの馬名/騎手名を一括補正する」ボタン
// (_lib/horse-alias.js・_lib/jockey-alias.js の normalizeExisting*)は対象行数が
// races/race_results/tickets等の全件規模になり得るため(数万件の実績あり。
// CLAUDE.md「大きな一括処理」参照)、チャンク分割せずに db.batch() へ一括で
// 渡すとD1側の1リクエストあたりの処理量の上限に抵触するおそれがある。
// db.batch()自体は1回のサブリクエストにまとまるため、通常規模の処理なら
// 分割しなくても1回で収まるが、想定外に大量の文が積まれた場合に備えて分割する
// (1回のdb.batch()呼び出しごとに1サブリクエストを消費するため、分割しすぎると
// かえってサブリクエスト数上限に近づく点に注意。目安として超えることがまず無い
// 200件をチャンクサイズとした)。
// 戻り値: 各文の結果(db.batch の戻り値を順につないだもの。meta.changes で書き換えた行数が分かる。2026-12-18)
export async function runBatchInChunks(db, statements, chunkSize = 200) {
  const out = [];
  for (let i = 0; i < statements.length; i += chunkSize) {
    const res = await db.batch(statements.slice(i, i + chunkSize));
    if (Array.isArray(res)) out.push(...res);
  }
  return out;
}

// 更新する列のうち、今の行と値が違うものだけを返す(2026-10-16)。pairs: [[列名, 新しい値], ...]、existing: 今の行(SELECT した行)。
// races 等には「どの列が UPDATE されても」キャッシュの範囲を消すトリガーがあり、SQLite のトリガーは値が同じでも SET に列があれば動く。
// 同じ内容の取り込み直しのたびにキャッシュが消えて作り直し(数千〜数万行の読み取り)になっていたため、変わった列だけ更新する。
// 比べ方: null と undefined は同じ、それ以外は文字列にして比べる(JSON の列は同じ組み立てなら同じ文字列になる)
export function changedPairs(existing, pairs) {
  const same = (a, b) => (a === null || a === undefined ? b === null || b === undefined : b !== null && b !== undefined && String(a) === String(b));
  return pairs.filter(([col, val]) => !same(existing ? existing[col] : undefined, val));
}

// JSON を安全に解く(2026-12-23 リファクタリング。以前は parseJsonSafe〈graded-race-search.js〉・parseJson〈race-lineup-cache.js〉・
// safeJson〈admin/pace-weights〉と、try を直接書いた箇所がいくつもあった)。
// null・undefined・空文字は fallback、文字列でなければそのまま返す、解けなければ fallback
export function parseJsonSafe(text, fallback = null) {
  if (text === null || text === undefined || text === "") return fallback;
  if (typeof text !== "string") return text;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
