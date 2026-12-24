import { requireAdmin } from "../_shared.js";

// 管理者向け: 登録済みユーザーの一覧。閲覧のほか、パスワードリセット
// (POST /api/admin/reset-user-password)の対象選択に使う id・
// password_reset_pending(リセット済み・本人の変更待ちフラグ)も返す。
// ユーザー削除機能は無し。
// 自己登録制(招待コード無し)のため、管理者が誰が登録したかを把握できるようにする。
// 2026-08-30追加: last_login_at(最終ログイン日時)も返す。ログイン成功時に
// functions/api/auth/login.js が更新し、新規登録時はfunctions/api/auth/register.js が
// 登録日時を初期値として設定する(未ログインのユーザーは想定上存在しないが、
// 念のためNULLの可能性も考慮してフロント側で「未ログイン」表示にフォールバックする)。
export async function onRequestGet(context) {
  const deny = requireAdmin(context);
  if (deny) return deny;

  const { env } = context;
  // 2026-12-25〜 last_active_at(最終操作日時)も返す。列がまだ無い(マイグレーション users_last_active の前)ときは無しで読む
  let results;
  try {
    ({ results } = await env.DB.prepare(
      `SELECT id, username, created_at, last_login_at, last_active_at, password_reset_pending
       FROM users ORDER BY created_at ASC, id ASC`
    ).all());
  } catch {
    ({ results } = await env.DB.prepare(
      `SELECT id, username, created_at, last_login_at, password_reset_pending
       FROM users ORDER BY created_at ASC, id ASC`
    ).all());
  }

  return Response.json({ ok: true, items: results || [] });
}