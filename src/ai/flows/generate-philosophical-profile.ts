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
import type { QwenSearchResult } from '@/ai/qwen';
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
 * 9 項目を 1 リクエストにまとめると精度が落ちて遅い（実測 67 秒）。
 * 曲・本・言葉の 3 グループに分けて並列実行する。
 *
 * 検索自体が返らない・逆質問が返るケースに備えて、
 * ①拒否を検知して 1 回だけ再試行 → ②それでもダメなら Google Search で代替する。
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
    '[searchWeb] Starting Qwen web search (Responses API) with model:',
    process.env.QWEN_MODEL || 'qwen4-35b-a3b',
  );

  const results = await Promise.all(
    groups.map(async (items, index) => {
      try {
        let result = await searchWithQwen(buildSearchPrompt(items));

        if (isUnusableSearchResult(result.text) || result.searchCount === 0) {
          console.warn(
            `[searchWeb] group ${index} unusable (searches=${result.searchCount}), retrying with correction`,
          );
          result = await searchWithQwen(
            `${buildSearchPrompt(items)}\n${SEARCH_CORRECTION}`,
          );
        }

        if (!isUnusableSearchResult(result.text) && result.searchCount > 0) {
          console.log(
            `[searchWeb] group ${index}: ${result.text.length} chars, searches=${result.searchCount}, sources=${result.sources.length}, ${result.elapsedMs}ms`,
          );
          return formatWithSources(result);
        }

        console.warn(
          `[searchWeb] group ${index} still unusable, falling back to Google Search`,
        );
      } catch (error) {
        console.error(`[searchWeb] group ${index} failed:`, error);
      }

      return searchGroupWithGemini(items, index);
    }),
  );

  return results.filter((text) => text.trim().length > 0).join('\n\n---\n\n');
}

/** 本文の末尾に参照 URL を添える（検索が実際に走ったことの痕跡になる）。 */
function formatWithSources(result: QwenSearchResult): string {
  if (result.sources.length === 0) return result.text;
  const list = result.sources
    .slice(0, 8)
    .map((url) => `- ${url}`)
    .join('\n');
  return `${result.text}\n\n### 参照元\n${list}`;
}

/** 検索が実行されなかった／拒否された回答を見分けるための目印。 */
const SEARCH_REFUSAL_PATTERN =
  /(検索機能|ウェブ検索)[^。]{0,20}(できません|利用できません|使えません)|検索(を|が)?行[うえ](こと)?が?できません|利用できません/;

/** 拒否ではなく「逆質問」で返ってくるケースの目印。 */
const SEARCH_CLARIFY_PATTERN =
  /申し訳(ありません|ございません)|確認させてください|明確では(ご|あ)ざいません|どの作品を指すのか/;

/** 再試行時に添える指示。 */
const SEARCH_CORRECTION = `
# 訂正
前回は「検索機能が使えない」「確認させてください」という回答でした。
あなたはウェブ検索を実行できます。ユーザーに質問返しをせず、
必ず検索を実行して、検索結果から確認できた事実だけを書いてください。
見つからない項目は「検索結果なし」とだけ書いてください。
`;

/**
 * 検索結果として使えない回答かどうか。
 *
 * - 明示的な拒否（「検索機能が利用できません」など）
 * - 逆質問で返ってきた回答
 * - 本文が極端に短い（検索結果を踏まえていない）
 *
 * Responses API の `web_search` は本文に `[ref_n]` を付けないため、引用の有無では
 * 判定しない（参照 URL は `action.sources` から別途取得する）。
 */
function isUnusableSearchResult(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 150) return true;
  if (SEARCH_REFUSAL_PATTERN.test(trimmed)) return true;
  if (SEARCH_CLARIFY_PATTERN.test(trimmed)) return true;
  return false;
}

async function searchGroupWithGemini(
  items: string[],
  index: number,
): Promise<string> {
  try {
    const ai = genai();
    const response = await ai.models.generateContent({
      model: SEARCH_MODEL,
      contents: buildSearchPrompt(items),
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const text = response.text ?? '';
    console.log(
      `[searchWeb] group ${index} Google Search fallback: ${text.length} chars`,
    );
    return text;
  } catch (error) {
    console.error(`[searchWeb] group ${index} Google Search fallback failed:`, error);
    return '';
  }
}

async function searchWithGemini(
  input: GeneratePhilosophicalProfileInput,
): Promise<string> {
  console.log('[searchWeb] Starting Google Search with model:', SEARCH_MODEL);
  return searchGroupWithGemini(
    [
      ...input.favoriteSongs.map((s) => `曲「${s}」`),
      ...input.favoriteBooks.map((b) => `本「${b}」`),
      ...input.favoriteWords.map((w) => `言葉「${w}」`),
    ],
    0,
  );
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
