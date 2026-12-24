// 認証関連のヘルパー関数(パスワードハッシュ化・管理者判定・セッションCookie発行/検証)。
// 2026-09-01: functions/api/_shared.js から分割(リファクタリング。トークン消費削減のため
// 機能単位でファイルを分けた。functions/api/_shared.js は本ファイルを含む各モジュールを
// re-export するだけの薄いファイルとして残しており、既存のimport文(`from "../_shared.js"`等)は
// 変更不要)。

// ---- パスワードハッシュ化 ----
// Web Crypto の PBKDF2(SHA-256, 100000回)でハッシュ化する。
// 保存形式: "pbkdf2$<反復回数>$<salt(base64)>$<ハッシュ(base64)>"
// (バージョン管理のためアルゴリズム名・反復回数を保存文字列に含めている)
const PBKDF2_ITERATIONS = 100000;

function bufToBase64(buf) {
  let binary = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}
function base64ToBuf(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bufToBase64(salt)}$${bufToBase64(derived)}`;
}

export async function verifyPassword(password, stored) {
  if (!stored || typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = parseInt(parts[1], 10);
  if (!Number.isInteger(iterations) || iterations <= 0) return false;
  let salt, expected;
  try {
    salt = base64ToBuf(parts[2]);
    expected = parts[3];
  } catch {
    return false;
  }
  const keyMaterial = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    256
  );
  const actual = bufToBase64(derived);
  // タイミング攻撃を避けるため、長さが同じ場合は必ず全バイトを比較する。
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// ---- 個人用アクセストークン(2026-09-13追加) ----
// JRAレース結果ページ上で動くユーザースクリプト(docs/design/results-import.md
// 「ユーザースクリプトによるHTML取込み」参照)は、このアプリと同一オリジンではないため
// セッションCookieを使えない。代わりに管理画面で発行する個人用トークンを
// `Authorization: Bearer <token>` ヘッダーで送ってもらい、functions/_middleware.js で
// セッションCookieの代替として検証する。トークン自体はDBにハッシュ(SHA-256)でのみ
// 保存し、平文は発行直後のレスポンス1回きりしか返さない(パスワードと同じ考え方)。
export function generateApiToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `kbt_${bufToBase64url(bytes.buffer)}`;
}

export async function hashApiToken(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// トークンからユーザー(id・username)を引く。一致しなければnull。
export async function verifyApiToken(db, token) {
  if (!token) return null;
  const hash = await hashApiToken(token);
  const row = await db.prepare("SELECT id, username FROM users WHERE api_token_hash = ?").bind(hash).first();
  return row || null;
}

// ---- 管理者判定 ----
// 管理者かどうかはDBのフラグではなく、Cloudflare Pagesの環境変数
// ADMIN_USERNAMES(カンマ区切りのユーザー名リスト)で判定する。
// 環境変数を編集するだけで管理者を増減できるようにするための設計。
export function isAdminUsername(env, username) {
  if (!username) return false;
  const list = String(env.ADMIN_USERNAMES || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.includes(username);
}

// 管理者専用エンドポイントの先頭で呼び出す。管理者でなければ403のResponseを返す。
// 管理者であればnullを返すので、呼び出し側は `if (deny) return deny;` のように使う。
export function requireAdmin(context) {
  if (!context.data?.isAdmin) {
    return Response.json({ error: "管理者のみ実行できます" }, { status: 403 });
  }
  return null;
}

// ---- セッションCookieの発行・検証 ----
// user_id・username・有効期限をセッションペイロードに含める。
// 署名鍵は env.APP_PASSWORD を流用する(ログイン用パスワードとしては使わないが、
// セッション署名用の秘密鍵としてはそのまま使い続ける)。
const SESSION_DAYS = 30;

function strToBase64url(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function base64urlToStr(str) {
  const fixed = str.replace(/-/g, "+").replace(/_/g, "/");
  return decodeURIComponent(escape(atob(fixed)));
}
function bufToBase64url(buf) {
  const bin = String.fromCharCode(...new Uint8Array(buf));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function base64urlToBuffer(str) {
  const fixed = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(fixed);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf;
}

export async function createSessionToken(env, { userId, username }) {
  const exp = Date.now() + 1000 * 60 * 60 * 24 * SESSION_DAYS;
  const payloadB64 = strToBase64url(JSON.stringify({ uid: userId, username, exp }));
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(env.APP_PASSWORD), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payloadB64));
  const token = `${payloadB64}.${bufToBase64url(sig)}`;
  return { token, maxAgeSeconds: 60 * 60 * 24 * SESSION_DAYS };
}

// 最終操作日時(users.last_active_at。2026-12-25 ユーザー要望)。ログインしている人の API の呼び出しのたびに、ミドルウェアが waitUntil で呼ぶ。
// D1 の書き込みを増やさないよう、1人につき ACTIVITY_INTERVAL_MIN 分に1回まで: 同じ実行環境では覚えた時刻で飛ばし、SQL の条件でも
// 前の記録から10分たっていない行は書き換えない(主キーで1行読むだけ。1人1日最大144行の書き込み)。列が無い・失敗しても握りつぶす
const ACTIVITY_INTERVAL_MIN = 10;
const lastActivityWrite = new Map(); // userId → 最後に書きに行った時刻(ミリ秒)
export async function touchUserActivity(db, userId, now = Date.now()) {
  if (!db || !Number.isInteger(userId)) return false;
  const prev = lastActivityWrite.get(userId);
  if (prev != null && now - prev < ACTIVITY_INTERVAL_MIN * 60 * 1000) return false;
  lastActivityWrite.set(userId, now);
  try {
    await db.prepare(
      `UPDATE users SET last_active_at = datetime('now')
        WHERE id = ? AND (last_active_at IS NULL OR last_active_at < datetime('now', '-${ACTIVITY_INTERVAL_MIN} minutes'))`
    ).bind(userId).run();
    return true;
  } catch (e) {
    console.error("last_active_at update failed", e);
    return false;
  }
}

export async function verifySessionToken(cookieHeader, secret) {
  if (!cookieHeader) return null;
  // 名前の頭を揃えて読む(別の Cookie の名前の末尾が「session」でも拾わない)
  const match = cookieHeader.match(/(?:^|;\s*)session=([^;]+)/);
  if (!match) return null;
  const s = await verifyTokenString(match[1], secret);
  return s ? { userId: s.userId, username: s.username } : null;
}

// 署名付きの文字列(セッションの中身)を確かめる。正しく期限内なら { userId, username, exp }
async function verifyTokenString(token, secret) {
  const [payloadB64, sigB64] = String(token || "").split(".");
  if (!payloadB64 || !sigB64) return null;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  const valid = await crypto.subtle.verify("HMAC", key, base64urlToBuffer(sigB64), enc.encode(payloadB64));
  if (!valid) return null;

  try {
    const payload = JSON.parse(base64urlToStr(payloadB64));
    if (!(payload.exp > Date.now())) return null;
    // uid が無い旧形式のセッションは無効として扱う。
    if (!Number.isInteger(payload.uid)) return null;
    return { userId: payload.uid, username: payload.username || null, exp: payload.exp };
  } catch {
    return null;
  }
}

// ---- ユーザーの切り替え(2026-12-23。docs/design/auth-multiuser.md「ユーザーの切り替え」) ----
// その端末でログインしたユーザーのログイン情報(セッションと同じ署名付きの文字列)を HttpOnly の Cookie kbacc に
// 「~」区切りで最大5件持つ。Path=/api/auth なので、ログイン・切り替えの API にだけ送られる。D1 は読まない
export const SAVED_ACCOUNTS_COOKIE = "kbacc";
export const MAX_SAVED_ACCOUNTS = 5;

function savedTokensOf(cookieHeader) {
  const m = String(cookieHeader || "").match(/(?:^|;\s*)kbacc=([^;]+)/);
  if (!m) return [];
  return m[1].split("~").filter(Boolean).slice(0, 20); // 20: 壊れた値でも確かめる数を抑える
}

// 覚えているユーザー(期限内で署名が正しいものだけ。同じユーザーは新しい方)。[{ userId, username, exp, token }]
export async function readSavedAccounts(cookieHeader, secret) {
  const out = [];
  const seen = new Set();
  for (const token of savedTokensOf(cookieHeader)) {
    const s = await verifyTokenString(token, secret);
    if (!s || seen.has(s.userId)) continue;
    seen.add(s.userId);
    out.push({ ...s, token });
  }
  return out;
}

// 覚えているユーザーの Cookie(Set-Cookie の値)。list は新しい順。空なら消す
export function savedAccountsCookie(list) {
  const items = list.slice(0, MAX_SAVED_ACCOUNTS);
  if (!items.length) return `${SAVED_ACCOUNTS_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=0`;
  const maxAge = Math.max(60, Math.floor((Math.max(...items.map((a) => a.exp)) - Date.now()) / 1000));
  return `${SAVED_ACCOUNTS_COOKIE}=${items.map((a) => a.token).join("~")}; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=${maxAge}`;
}

// ログイン・新規登録の直後に、そのユーザーを一覧の先頭に足した Cookie(Set-Cookie の値)
export async function addSavedAccountCookie(cookieHeader, secret, token) {
  const s = await verifyTokenString(token, secret);
  const list = await readSavedAccounts(cookieHeader, secret);
  const rest = s ? list.filter((a) => a.userId !== s.userId) : list;
  return savedAccountsCookie(s ? [{ ...s, token }, ...rest] : rest);
}

// セッションの Cookie(Set-Cookie の値)。期限は exp(ミリ秒)まで
export function sessionCookieOf(token, exp) {
  const maxAge = Math.max(60, Math.floor((exp - Date.now()) / 1000));
  return `session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}
