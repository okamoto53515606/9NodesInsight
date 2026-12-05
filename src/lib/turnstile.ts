/**
 * @fileoverview Cloudflare Turnstile（ボット対策）のサーバー側検証。
 *
 * - シークレットキー（TURNSTILE_SECRET_KEY）が未設定の場合は検証をスキップします。
 *   ローカル開発でトークン無しでも動かせるようにするためのフォールバックです。
 * - Cloudflare 側の一時的な障害やタイムアウト時は「拒否」ではなく「許可」に倒します
 *   （fail-open）。Turnstile はあくまでボット抑止であり、障害で正規ユーザーを
 *   締め出すほうが損失が大きいためです。エラーログは必ず残します。
 */

const SITEVERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Cloudflare 側の応答遅延でリクエストが固まらないようにするための上限（ミリ秒） */
const VERIFY_TIMEOUT_MS = 5_000;

export type TurnstileVerifyResult =
  | { ok: true; skipped: boolean }
  | {
      ok: false;
      reason: 'missing-token' | 'invalid-token' | 'verification-failed';
      errorCodes?: string[];
    };

/** サーバー側で Turnstile を強制するかどうか（シークレットキーの有無で決まる） */
export function isTurnstileEnabled(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY);
}

/**
 * Turnstile のトークンを Cloudflare に問い合わせて検証します。
 *
 * トークンは 1 回しか使えません（成功後は失効する）。クライアント側で送信のたびに
 * ウィジェットをリセットして新しいトークンを取得する必要があります。
 */
export async function verifyTurnstileToken(
  token?: string | null,
): Promise<TurnstileVerifyResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY;

  if (!secret) {
    return { ok: true, skipped: true };
  }

  if (!token) {
    return { ok: false, reason: 'missing-token' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS);

  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token }),
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!response.ok) {
      console.error(
        `[turnstile] siteverify が HTTP ${response.status} を返しました`,
      );
      return { ok: false, reason: 'verification-failed' };
    }

    const data = (await response.json()) as {
      success?: boolean;
      'error-codes'?: string[];
    };

    if (data.success === true) {
      return { ok: true, skipped: false };
    }

    // timeout-or-duplicate / invalid-input-response などはここに来る
    return {
      ok: false,
      reason: 'invalid-token',
      errorCodes: data['error-codes'],
    };
  } catch (error) {
    // ネットワーク断・タイムアウト時は正規ユーザーを締め出さないよう許可しつつログを残す
    console.error(
      '[turnstile] 検証リクエストに失敗したためスキップします:',
      error,
    );
    return { ok: true, skipped: true };
  } finally {
    clearTimeout(timeout);
  }
}
