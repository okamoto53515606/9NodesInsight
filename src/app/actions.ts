'use server';

import {
  generatePhilosophicalProfile,
} from '@/ai/flows/generate-philosophical-profile';
import type { GeneratePhilosophicalProfileInput } from '@/ai/schemas';
import { verifyTurnstileToken } from '@/lib/turnstile';

export async function getPhilosophicalProfile(
  input: GeneratePhilosophicalProfileInput,
  turnstileToken?: string | null
) {
  // ボット対策（Cloudflare Turnstile）。
  // TURNSTILE_SECRET_KEY が未設定の環境では検証せずに通過する（ローカル開発用）。
  const turnstile = await verifyTurnstileToken(turnstileToken);
  if (!turnstile.ok) {
    console.warn(
      '[turnstile] 検証に失敗したため生成を中止しました:',
      turnstile.reason,
      turnstile.errorCodes
    );
    return {
      success: false as const,
      error:
        'ボット対策の検証に失敗しました。ページを再読み込みして、もう一度お試しください。',
    };
  }

  try {
    const profile = await generatePhilosophicalProfile(input);
    return { success: true, data: profile };
  } catch (error) {
    console.error('Error in getPhilosophicalProfile:', error);
    const errorMessage = String(error);
    return { success: false, error: `分析に失敗しました。詳細: ${errorMessage}` };
  }
}
