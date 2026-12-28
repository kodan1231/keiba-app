// 夜間のランキング(scripts/pace-nightly.mjs の 3.・ランキングだけの回)が使う、購入・CSV 取込の写し(2026-12-29。docs/design/ops.md「購入の写し」)。
// 以前は回ごとに D1 から全員の購入(tickets)・取込のグループ・明細を全件読み直していた(1晩 約6万行。購入が増えるほど増える)。
// 今は前の回の写しを GitHub Actions のキャッシュから持ち帰り、「利用者×月」の版数(表 user_month_versions。トリガー trg_umv_*。
// @STEP: user_month_versions)が変わった月だけ D1 から読み直して差し替える。
//
// **購入は利用者の情報なので、写しは暗号にして置く**(AES-256-GCM。鍵は KEIBA_CRON_SECRET から作る)。公開リポジトリのキャッシュは
// 他の人の Pull Request の実行からも読めるおそれがあるが、その実行には秘密の値が渡らないので中身は読めない。
// races・race_results の写し(d1-snapshot.mjs)は公開されている競走の情報だけなので暗号にしていない。
//
// 版数は中身より先に読む(読んでいる間に変わった月は、写しの版数が古いままになり、次の回にもう一度読む)。
// 全件を読むとき: 写しが無い・読めない(鍵が違う)・形が違う・全件を読んでから7日を超えた・変わった月が多い・版数の表が無い(マイグレーション前)。
// 版数の表が無いときは写しを保存しない(変わった月が分からないため)。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";

export const TICKET_SNAPSHOT_VERSION = 1;
export const SNAP_TICKET_COLS = ["id", "user_id", "race_id", "race_date", "track", "race_number", "bet_type", "amount", "payout", "refunded", "selections"];
export const SNAP_GROUP_COLS = ["id", "user_id", "race_id", "race_date", "track", "race_number"];
export const SNAP_ITEM_COLS = ["id", "group_id", "bet_type", "amount", "payout", "selections"];
export const TICKET_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
// 変わった月がこれより多ければ全件を読む(1つの月につき問い合わせ3回。一括の補正の後など)
export const DELTA_MAX_MONTHS = 300;
const SIG = `${TICKET_SNAPSHOT_VERSION}|${SNAP_TICKET_COLS.join(",")}|${SNAP_GROUP_COLS.join(",")}|${SNAP_ITEM_COLS.join(",")}`;

const toRow = (cols, o) => cols.map((c) => o[c] ?? null);
const fromRow = (cols, a) => Object.fromEntries(cols.map((c, i) => [c, a[i]]));
const byId = (a, b) => Number(a.id) - Number(b.id);

// 月(トリガー trg_umv_* と同じ規則): 日付の頭7文字。日付が無い・1900 より前は "none"
export function monthOf(raceDate) {
  return raceDate != null && String(raceDate) >= "1900" ? String(raceDate).slice(0, 7) : "none";
}
const bucketOf = (userId, raceDate) => `${Number(userId)}|${monthOf(raceDate)}`;
// その月の購入を引く条件(functions/api/_lib/ticket-view-version.js の monthCondition と同じ)
export function monthWhere(col, ym) {
  if (/^\d{4}-\d{2}$/.test(ym)) {
    const [y, m] = ym.split("-").map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    return { sql: `${col} >= ? AND ${col} < ?`, binds: [ym, next] };
  }
  return { sql: `(${col} IS NULL OR ${col} < '1900')`, binds: [] };
}

function keyOf(secret) {
  return crypto.createHash("sha256").update(`keiba-nightly-ticket-snapshot|${secret}`).digest();
}
export function encryptSnapshot(obj, secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", keyOf(secret), iv);
  const body = Buffer.concat([c.update(zlib.gzipSync(JSON.stringify(obj))), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function decryptSnapshot(buf, secret) {
  const d = crypto.createDecipheriv("aes-256-gcm", keyOf(secret), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(zlib.gunzipSync(Buffer.concat([d.update(buf.subarray(28)), d.final()])).toString("utf8"));
}

// 写しのファイルを読む。使えなければ { snap: null, reason }
export function readTicketSnapshot(file, secret, now = Date.now()) {
  let j;
  try {
    j = decryptSnapshot(fs.readFileSync(file), secret);
  } catch (e) {
    return { snap: null, reason: e.code === "ENOENT" ? "写しが無い" : "写しを読めない(鍵が違う・壊れている)" };
  }
  if (j?.sig !== SIG || !j.versions || !Array.isArray(j.tickets) || !Array.isArray(j.groups) || !Array.isArray(j.items)) return { snap: null, reason: "写しの形が違う" };
  if (!(now - Date.parse(j.full_at) < TICKET_SNAPSHOT_MAX_AGE_MS)) return { snap: null, reason: "全件を読んでから7日を超えた" };
  return { snap: j, reason: null };
}

// 写しのうち、変わった月(changed: "利用者|月" の Set)の行を、D1 から読み直した行で差し替える。
// 明細は、差し替えるグループ(写しの側と読み直した側の両方)のものを入れ替える
export function applyTicketDelta(snap, changed, fetched) {
  const tickets = snap.tickets.map((a) => fromRow(SNAP_TICKET_COLS, a)).filter((t) => !changed.has(bucketOf(t.user_id, t.race_date)));
  const oldGroups = snap.groups.map((a) => fromRow(SNAP_GROUP_COLS, a));
  const dropGroup = new Set(oldGroups.filter((g) => changed.has(bucketOf(g.user_id, g.race_date))).map((g) => Number(g.id)));
  for (const g of fetched.groups) dropGroup.add(Number(g.id));
  const groups = oldGroups.filter((g) => !dropGroup.has(Number(g.id)));
  const items = snap.items.map((a) => fromRow(SNAP_ITEM_COLS, a)).filter((it) => !dropGroup.has(Number(it.group_id)));
  tickets.push(...fetched.tickets);
  groups.push(...fetched.groups);
  items.push(...fetched.items);
  return { tickets: tickets.sort(byId), groups: groups.sort(byId), items: items.sort(byId) };
}

// 夜間のランキングの購入・取込を用意する。
//   readVersions() → [{ user_id, ym, version }](表が無ければ throw)
//   readAll(sql) → 全行(主キーの順。全件を読むとき。sql は "SELECT 列 FROM 表")
//   query(sql, binds) → 行
// 戻り値: { tickets, groups, items, mode: "full" | "delta", changed, reason, save() | null }(行は主キーの順。以前の全件と同じ形)
export async function loadTicketData({ file, secret, readVersions, readAll, query, now = Date.now(), log = console.log }) {
  let versionRows = null;
  try {
    versionRows = await readVersions();
  } catch (e) {
    log(`購入の写し: 月の版数を読めない(全件を読み、写しは保存しない) ${e.message}`);
  }
  const versions = versionRows ? Object.fromEntries(versionRows.map((r) => [`${Number(r.user_id)}|${r.ym}`, Number(r.version)])) : null;
  const { snap, reason } = secret ? readTicketSnapshot(file, secret, now) : { snap: null, reason: "秘密の値が無い" };
  let changed = null;
  if (snap && versions) {
    changed = new Set();
    for (const k of new Set([...Object.keys(versions), ...Object.keys(snap.versions)])) {
      if (versions[k] !== snap.versions[k]) changed.add(k);
    }
  }
  let data, mode, why = null;
  if (changed && changed.size <= DELTA_MAX_MONTHS) {
    const fetched = { tickets: [], groups: [], items: [] };
    for (const k of changed) {
      const [uid, ym] = k.split("|");
      const userId = Number(uid);
      const tw = monthWhere("race_date", ym);
      fetched.tickets.push(...await query(`SELECT ${SNAP_TICKET_COLS.join(", ")} FROM tickets WHERE user_id = ? AND ${tw.sql}`, [userId, ...tw.binds]));
      fetched.groups.push(...await query(`SELECT ${SNAP_GROUP_COLS.join(", ")} FROM imported_ticket_groups WHERE user_id = ? AND ${tw.sql}`, [userId, ...tw.binds]));
      fetched.items.push(...await query(
        `SELECT ${SNAP_ITEM_COLS.join(", ")} FROM imported_ticket_items WHERE group_id IN (SELECT id FROM imported_ticket_groups WHERE user_id = ? AND ${tw.sql})`,
        [userId, ...tw.binds],
      ));
    }
    data = applyTicketDelta(snap, changed, fetched);
    mode = "delta";
  } else {
    why = !secret ? "秘密の値が無い" : !versions ? "月の版数が無い" : !snap ? reason : `変わった月が ${changed.size} と多い`;
    data = {
      tickets: await readAll(`SELECT ${SNAP_TICKET_COLS.join(", ")} FROM tickets`),
      groups: await readAll(`SELECT ${SNAP_GROUP_COLS.join(", ")} FROM imported_ticket_groups`),
      items: await readAll(`SELECT ${SNAP_ITEM_COLS.join(", ")} FROM imported_ticket_items`),
    };
    mode = "full";
  }
  const fullAt = mode === "full" ? new Date(now).toISOString() : snap.full_at;
  const save = versions && secret
    ? () => {
      const buf = encryptSnapshot({
        sig: SIG, full_at: fullAt, saved_at: new Date(now).toISOString(), versions,
        tickets: data.tickets.map((t) => toRow(SNAP_TICKET_COLS, t)),
        groups: data.groups.map((g) => toRow(SNAP_GROUP_COLS, g)),
        items: data.items.map((it) => toRow(SNAP_ITEM_COLS, it)),
      }, secret);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      return buf.length;
    }
    : null;
  return { ...data, mode, changed: changed ? changed.size : null, reason: why, save };
}
