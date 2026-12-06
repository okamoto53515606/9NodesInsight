/**
 * @fileoverview Qwen Cloud（OpenAI 互換 API）クライアント。
 *
 * Qwen Cloud は OpenAI 互換 / Anthropic 互換 / DashScope の3プロトコルのみを提供し、
 * Gemini プロトコルは無い。そのため `@google/genai` は使えず、素の HTTP で呼び出す
 * （依存パッケージの追加なし）。
 *
 * このモデル固有の注意点:
 * - ウェブ検索は `enable_search: true` + `search_options` で有効化する。
 *   既定ではモデルが「検索不要」と判断すると検索しないため、リサーチ用途では
 *   `forced_search: true` を付ける。
 * - `enable_thinking` は既定で有効。有効なままだと推論トークン分だけ遅く高くつく
 *   （実測: 6.5 秒 → 44 秒、推論 8,500 トークン）ため明示的に無効化する。
 * - 日本語の生成で中国語（簡体字）・英語の単語が混ざることがある。プロンプト側で
 *   日本語限定を強く指定する（`src/lib/prompt.ts` を参照）。
 * - API キーはリージョンに紐づく。キーと Base URL のリージョンが違うと 401。
 *   東京のエンドポイントにシンガポールのキーを送ると 401 になることを確認済み。
 *
 * サーバー専用モジュール。`QWEN_CLOUD_API_KEY` を参照するためクライアントから
 * import しないこと。
 */

/** 使用するモデル。OpenAI 互換 API の `model` パラメータに渡す ID。 */
export const QWEN_MODEL = 'qwen4-35b-a3b';

/**
 * Pay-as-you-go キー（`sk-ws-`）用の既定エンドポイント。
 * 無料枠が適用されるのは **Singapore リージョン**のみ。
 * 東京など他リージョンを使う場合は `QWEN_BASE_URL` で上書きする（無料枠は付かない）。
 */
export const QWEN_DEFAULT_BASE_URL =
  'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1';

/**
 * Cloud Run のリクエストタイムアウトは 300 秒。検索1回＋生成1回でその範囲に
 * 収める必要があるため、個別の上限は generation で 150 秒、検索で 90 秒とする。
 */
const SEARCH_TIMEOUT_MS = 90_000;
const GENERATE_TIMEOUT_MS = 150_000;

export interface QwenSearchOptions {
  /** 検索戦略。`max` は複数ソースを横断するため精度が高いが遅い。 */
  strategy?: 'turbo' | 'max';
  timeoutMs?: number;
}

export interface QwenResult {
  text: string;
  /** 実際に検索が走った回数（`usage.x_tools.search.count`）。0 なら未実行。 */
  searchCount: number;
  elapsedMs: number;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: { content?: string | null };
    finish_reason?: string;
  }>;
  usage?: {
    x_tools?: { search?: { count?: number; strategy?: string } };
  };
}

/**
 * Qwen Cloud の OpenAI 互換エンドポイントを 1 回呼ぶ。
 *
 * 検索ありの場合、`search_info.search_results` は Chat Completions のレスポンス
 * 本文には含まれないため、引用の実体はモデルの本文（`[ref_n]` 付き）に依存する。
 */
async function chatCompletion(
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ json: ChatCompletionResponse; elapsedMs: number }> {
  const apiKey = process.env.QWEN_CLOUD_API_KEY;
  if (!apiKey) {
    throw new Error('QWEN_CLOUD_API_KEY is not set');
  }

  const baseUrl = (process.env.QWEN_BASE_URL || QWEN_DEFAULT_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const model = process.env.QWEN_MODEL || QWEN_MODEL;

  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model, enable_thinking: false, ...body }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const elapsedMs = Date.now() - startedAt;
  const bodyText = await response.text();

  if (!response.ok) {
    // 状態コードとレスポンス本文の先頭だけを載せる（キーは含まれない）
    throw new Error(
      `Qwen API error: HTTP ${response.status} ${bodyText.slice(0, 500)}`,
    );
  }

  let json: ChatCompletionResponse;
  try {
    json = JSON.parse(bodyText) as ChatCompletionResponse;
  } catch {
    throw new Error(`Qwen API returned non-JSON body: ${bodyText.slice(0, 200)}`);
  }

  return { json, elapsedMs };
}

function pickContent(json: ChatCompletionResponse): string {
  const content = json.choices?.[0]?.message?.content;
  if (!content) {
    const finishReason = json.choices?.[0]?.finish_reason ?? 'unknown';
    throw new Error(`Empty response from Qwen (finish_reason=${finishReason})`);
  }
  return content;
}

/**
 * ウェブ検索を強制して 1 回調べる（Step 1 用）。
 *
 * 9 項目を 1 回にまとめると検索が 1 回しか走らず、大半の項目が「検索結果なし」に
 * なることを実測で確認済み。呼び出し側で 3 件ずつに分割すること。
 */
export async function searchWithQwen(
  prompt: string,
  options: QwenSearchOptions = {},
): Promise<QwenResult> {
  const { json, elapsedMs } = await chatCompletion(
    {
      messages: [{ role: 'user', content: prompt }],
      include_tool_usage: true,
      enable_search: true,
      search_options: {
        search_strategy: options.strategy ?? 'max',
        forced_search: true,
        enable_source: true,
        enable_citation: true,
        citation_format: '[ref_<number>]',
      },
    },
    options.timeoutMs ?? SEARCH_TIMEOUT_MS,
  );

  return {
    text: pickContent(json),
    searchCount: json.usage?.x_tools?.search?.count ?? 0,
    elapsedMs,
  };
}

/**
 * テキストを 1 回生成する（Step 2 用）。
 *
 * 日本語のポップな文体を保ちつつ混入語を抑えるため、temperature は低めにする。
 */
export async function generateWithQwen(
  prompt: string,
  options: { temperature?: number; timeoutMs?: number } = {},
): Promise<QwenResult> {
  const { json, elapsedMs } = await chatCompletion(
    {
      messages: [{ role: 'user', content: prompt }],
      temperature: options.temperature ?? 0.4,
    },
    options.timeoutMs ?? GENERATE_TIMEOUT_MS,
  );

  return { text: pickContent(json), searchCount: 0, elapsedMs };
}
