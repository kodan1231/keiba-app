// 勝負レースの種類(2026-12-05 ユーザー要望・仕様確認済み。docs/design/screens.md「勝負レース(★・堅・荒・見)」)。
// prediction_notes.is_key_race の数値で持つ: 0 なし・1 ★(以前からの勝負レース。そのまま残す)・2 堅・3 荒・4 見。
// 画面(public/prediction.js・public/buy.js の KEY_RACE_TYPES)と同じ並び
export const KEY_RACE_TYPES = ["", "★", "堅", "荒", "見"];

// 数値 → 種類("" | "★" | "堅" | "荒" | "見")。知らない値は ★ 扱い(0以外は勝負レース)
export function keyRaceTypeOf(value) {
  const n = Number(value) || 0;
  if (n <= 0) return "";
  return KEY_RACE_TYPES[n] || "★";
}

// 種類 → 数値。不正なら null
export function keyRaceValueOf(type) {
  const i = KEY_RACE_TYPES.indexOf(String(type ?? ""));
  return i >= 0 ? i : null;
}
