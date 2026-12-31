import { readSetting, writeSetting, saveComputedSetting } from "./app-settings.js";
import { JRA_TRACKS } from "../../../public/race-class.js";
import { ADVICE_SIGS, ADVICE_CONFS } from "../../../public/bet-advice.js";
// おすすめの買い目の「実際の購入の回収率」(2026-12-29 ユーザー要望「ここまで推が出るようにする」「80%未満の場合は非推奨となるように表示する」・
// 仕様確認済み「実際の購入の回収率」。docs/design/screens.md「推・非推奨は実際の購入の回収率で」)。
// 管理画面で選んだ利用者(おすすめの買い目どおりに買っている利用者。既定は aitestuser)の購入を、目印(硬・無印・荒)× 自信度(高・中・低)×
// 中央・地方の組ごとに数える。回収率が ADVICE_PUSH_RET(90)%以上の組は「推」、ADVICE_NG_RET(80)%未満の組は「非推奨」、30レース(ADVICE_ACTUAL_MIN_RACES)未満の組は無印(public/bet-advice.js の adviceActualOf)。
// 夜間の計算(scripts/pace-nightly.mjs の 3.。ランキングと同じ購入の読み取り)が数えて POST /api/cron/bet-advice-actual で app_settings の1行に保存し、
// おすすめの買い目の表を読むときに一緒に読む(functions/api/_lib/bet-advice-table.js。2分使い回し)。
// 組はレースの今の目印・自信度(表 race_signals。過去のレースも夜間に今の式で書き直している)。中央の重賞も中央の組で数える。
// 数えるのは払戻が確定した購入(payout が null でない)だけ。返還(refunded)・取りやめのレースは除く。1レースでも未確定の購入があればそのレースは除く
export const ACTUAL_KEY = "bet_advice_actual";
export const ACTUAL_USERS_KEY = "bet_advice_actual_users";
export const DEFAULT_ACTUAL_USERS = ["aitestuser"];

// 数える利用者の名前。設定が無ければ DEFAULT_ACTUAL_USERS
export async function loadActualUsers(db) {
  const v = await readSetting(db, ACTUAL_USERS_KEY);
  return Array.isArray(v?.usernames) ? v.usernames.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()) : DEFAULT_ACTUAL_USERS;
}
export async function saveActualUsers(db, usernames) {
  const list = [...new Set((usernames || []).map((s) => String(s).trim()).filter(Boolean))].slice(0, 20);
  await writeSetting(db, ACTUAL_USERS_KEY, { updated_at: new Date().toISOString(), usernames: list });
  return list;
}

// tickets: [{ user_id, race_id, track, amount, payout, refunded }]、userIds: Set、signalOf: race_id → { signals, conf } | undefined、cancelled: Set(race_id)
// → { races, cells: { "jra|荒|": { n: レース数, a: 購入, p: 払戻, hit: 払戻のあったレース数 } } }(キーは adviceActualOf と同じ。無印・自信度中は空)
export function computeAdviceActual({ tickets, userIds, signalOf, cancelled = new Set() }) {
  const byRace = new Map();
  for (const t of tickets || []) {
    if (!userIds.has(Number(t.user_id)) || t.race_id == null) continue;
    const id = Number(t.race_id);
    if (cancelled.has(id)) continue;
    const o = byRace.get(id) || { track: t.track, a: 0, p: 0, open: false };
    if (t.payout == null) o.open = true;
    else if (!Number(t.refunded)) { o.a += Number(t.amount) || 0; o.p += Number(t.payout) || 0; }
    byRace.set(id, o);
  }
  const cells = {};
  let races = 0;
  for (const [id, o] of byRace) {
    if (o.open || !(o.a > 0)) continue;
    const s = signalOf(id);
    if (!s || !s.conf) continue; // 自信度の無いレースは組が決まらない
    const sig = ADVICE_SIGS.includes(s.signals) ? s.signals : "";
    const conf = s.conf === "中" ? "" : s.conf;
    if (!ADVICE_CONFS.includes(conf)) continue;
    const area = JRA_TRACKS.includes(String(o.track || "").trim()) ? "jra" : "nar";
    const c = (cells[`${area}|${sig}|${conf}`] ||= { n: 0, a: 0, p: 0, hit: 0 });
    c.n++;
    c.a += o.a;
    c.p += o.p;
    if (o.p > 0) c.hit++;
    races++;
  }
  return { races, cells };
}

export async function saveAdviceActual(db, payload) {
  return saveComputedSetting(db, ACTUAL_KEY, payload);
}
export async function readAdviceActual(db) {
  const v = await readSetting(db, ACTUAL_KEY);
  return v && v.cells && typeof v.cells === "object" ? v : null;
}
