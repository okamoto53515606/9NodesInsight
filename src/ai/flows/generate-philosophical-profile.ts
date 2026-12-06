'use server';

/**
 * 哲学的プロフィール生成フロー（Server Action）
 *
 * @description
 * 'use server' ファイルでは async 関数のみ export 可能。
 * スキーマ定義は @/ai/schemas に分離しています。
 *
 * 二段階生成:
 * 1. ウェブ検索 → 客観的情報を収集（Qwen: 3 並列 / Gemini: Google Search）
 * 2. 検索結果を踏まえてプロフィール生成
 *
 * プロバイダは `AI_PROVIDER` で切り替える（既定 `qwen`、`gemini` でロールバック）。
 */

import { genai, GENERATE_MODEL, SEARCH_MODEL } from '@/ai/genai';
import { generateWithQwen, searchWithQwen } from '@/ai/qwen';
import type {
  GeneratePhilosophicalProfileInput,
  GeneratePhilosophicalProfileOutput,
} from '@/ai/schemas';
import {
  PHILOSOPHICAL_PROFILE_PROMPT,
  SEARCH_QUERY_PROMPT,
} from '@/lib/prompt';

type Provider = 'qwen' | 'gemini';

/** `AI_PROVIDER=gemini` のときだけ Gemini。未設定・想定外の値は Qwen。 */
function activeProvider(): Provider {
  return process.env.AI_PROVIDER === 'gemini' ? 'gemini' : 'qwen';
}

// ── メイン関数（Server Action として export） ──────────────────

export async function generatePhilosophicalProfile(
  input: GeneratePhilosophicalProfileInput,
): Promise<GeneratePhilosophicalProfileOutput> {
  // Step 1: ウェブ検索で客観的情報を収集
  const searchResult = await searchWeb(input);

  // Step 2: 検索結果を踏まえてプロフィールを生成
  const profileText = await generateProfile(input, searchResult);

  return { profile: profileText, searchContext: searchResult };
}

// ── Step 1: ウェブ検索 ─────────────────────────────────────────

function buildSearchPrompt(items: string[]): string {
  return SEARCH_QUERY_PROMPT.replace('{{items}}', items.join('\n'));
}

async function searchWeb(
  input: GeneratePhilosophicalProfileInput,
): Promise<string> {
  if (activeProvider() === 'qwen') {
    return searchWithQwenProvider(input);
  }
  return searchWithGemini(input);
}

/**
 * Qwen での検索。
 *
 * 9 項目を 1 リクエストにまとめると検索が 1 回しか走らず、多くの項目が
 * 「検索結果なし」になる（実測）。曲・本・言葉の 3 グループに分けて並列実行する。
 */
async function searchWithQwenProvider(
  input: GeneratePhilosophicalProfileInput,
): Promise<string> {
  const groups = [
    input.favoriteSongs.map((s) => `曲「${s}」`),
    input.favoriteBooks.map((b) => `本「${b}」`),
    input.favoriteWords.map((w) => `言葉「${w}」`),
  ];

  console.log(
    '[searchWeb] Starting Qwen web search with model:',
    process.env.QWEN_MODEL || 'qwen4-35b-a3b',
  );

  const results = await Promise.all(
    groups.map(async (items, index) => {
      try {
        const result = await searchWithQwen(buildSearchPrompt(items));
        if (result.searchCount === 0) {
          // 検索が走らなかった（モデル判断 or 15 RPS 超過）。引用の無い本文が返る。
          console.warn(
            `[searchWeb] group ${index} finished without a search call (${result.elapsedMs}ms)`,
          );
        }
        console.log(
          `[searchWeb] group ${index}: ${result.text.length} chars, searches=${result.searchCount}, ${result.elapsedMs}ms`,
        );
        return result.text;
      } catch (error) {
        console.error(`[searchWeb] group ${index} failed:`, error);
        return '';
      }
    }),
  );

  return results.filter((text) => text.trim().length > 0).join('\n\n---\n\n');
}

async function searchWithGemini(
  input: GeneratePhilosophicalProfileInput,
): Promise<string> {
  const searchPrompt = buildSearchPrompt([
    ...input.favoriteSongs.map((s) => `曲「${s}」`),
    ...input.favoriteBooks.map((b) => `本「${b}」`),
    ...input.favoriteWords.map((w) => `言葉「${w}」`),
  ]);

  try {
    const ai = genai();
    console.log('[searchWeb] Starting Google Search with model:', SEARCH_MODEL);

    const response = await ai.models.generateContent({
      model: SEARCH_MODEL,
      contents: searchPrompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const text = response.text ?? '';
    console.log('[searchWeb] Search completed, length:', text.length);
    return text;
  } catch (error) {
    console.error('[searchWeb] Failed:', error);
    return ''; // 検索失敗時は検索なしで続行
  }
}

// ── Step 2: プロフィール生成 ──────────────────────────────────

async function generateProfile(
  input: GeneratePhilosophicalProfileInput,
  searchContext: string,
): Promise<string> {
  const prompt = buildProfilePrompt(input, searchContext);

  const text =
    activeProvider() === 'qwen'
      ? await generateProfileWithQwen(prompt)
      : await generateProfileWithGemini(prompt);

  // モデルが誤って "profile:" や "profile: |" プレフィックスを付けた場合に除去
  return text.replace(/^profile:\s*\|?\s*/i, '').trim();
}

function buildProfilePrompt(
  input: GeneratePhilosophicalProfileInput,
  searchContext: string,
): string {
  let prompt = PHILOSOPHICAL_PROFILE_PROMPT;

  prompt = prompt.replace(
    '{{favoriteSongs}}',
    input.favoriteSongs.map((s, i) => `${i + 1}. ${s}`).join('\n'),
  );
  prompt = prompt.replace(
    '{{favoriteBooks}}',
    input.favoriteBooks.map((b, i) => `${i + 1}. ${b}`).join('\n'),
  );
  prompt = prompt.replace(
    '{{favoriteWords}}',
    input.favoriteWords.map((w, i) => `${i + 1}. ${w}`).join('\n'),
  );
  prompt = prompt.replace('{{messageToAI}}', input.messageToAI);
  prompt = prompt.replace(
    '{{searchContext}}',
    searchContext || '（ウェブ検索による追加情報は取得できませんでした）',
  );

  return prompt;
}

async function generateProfileWithQwen(prompt: string): Promise<string> {
  console.log(
    '[generateProfile] Starting generation with Qwen:',
    process.env.QWEN_MODEL || 'qwen4-35b-a3b',
  );

  const result = await generateWithQwen(prompt);
  console.log(
    `[generateProfile] Qwen generation completed, length: ${result.text.length} (${result.elapsedMs}ms)`,
  );
  return result.text;
}

async function generateProfileWithGemini(prompt: string): Promise<string> {
  const ai = genai();
  console.log(
    '[generateProfile] Starting generation with Gemini:',
    GENERATE_MODEL,
  );

  const response = await ai.models.generateContent({
    model: GENERATE_MODEL,
    contents: prompt,
    config: {
      responseMimeType: 'text/plain',
    },
  });

  const text = response.text ?? '';
  console.log(
    '[generateProfile] Gemini generation completed, length:',
    text.length,
  );
  return text;
}
