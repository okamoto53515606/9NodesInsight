/**
 * @fileoverview Qwen Cloud（OpenAI 互換 API）クライアント。
 *
 * Qwen Cloud は OpenAI 互換 / Anthropic 互換 / DashScope の3プロトコルのみを提供し、
 * Gemini プロトコルは無い。そのため `@google/genai` は使えず、素の HTTP で呼び出す
 * （依存パッケージの追加なし）。
 *
 * このモデル固有の注意点:
 * - **`qwen4-35b-a3b` のウェブ検索は Responses API（`/responses`）の `web_search`
 *   ツールのみ対応**。Chat Completions の `enable_search` はこのモデルでは効かず、
 *   `usage.x_tools.search.count` は返るのに実際の検索結果が本文に反映されない
 *   （モデルが「検索機能が使えません」と答える）。検索は必ず `/responses` を使う。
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
 * 収める必要があるため、個別の上限は generation で 150 秒、検索で 120 秒とする。
 * 実測: 3 項目の検索で 21 秒、9 項目を 1 回にまとめると 67 秒。
 */
const SEARCH_TIMEOUT_MS = 120_000;
const GENERATE_TIMEOUT_MS = 150_000;

export interface QwenResult {
  text: string;
  /** 実際に検索が走った回数（`web_search_call` の個数）。0 なら未実行。 */
  searchCount: number;
  elapsedMs: number;
}

export interface QwenSearchResult extends QwenResult {
  /** `web_search_call.action.sources` から集めた参照 URL（重複除去済み） */
  sources: string[];
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: { content?: string | null };
    finish_reason?: string;
  }>;
}

interface ResponsesOutputItem {
  type?: string;
  action?: { query?: string; sources?: Array<{ url?: string }> };
  content?: Array<{ type?: string; text?: string }>;
}

interface ResponsesResponse {
  output?: ResponsesOutputItem[];
  error?: unknown;
}

/** Base URL とモデル名を環境変数から解決する。 */
function resolveEndpoint() {
  const apiKey = process.env.QWEN_CLOUD_API_KEY;
  if (!apiKey) {
    throw new Error('QWEN_CLOUD_API_KEY is not set');
  }
  return {
    apiKey,
    baseUrl: (process.env.QWEN_BASE_URL || QWEN_DEFAULT_BASE_URL).replace(
      /\/+$/,
      '',
    ),
    model: process.env.QWEN_MODEL || QWEN_MODEL,
  };
}

/**
 * Qwen Cloud の OpenAI 互換 Chat Completions を 1 回呼ぶ（生成用）。
 */
async function chatCompletion(
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ json: ChatCompletionResponse; elapsedMs: number }> {
  const { apiKey, baseUrl, model } = resolveEndpoint();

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
 * ウェブ検索を実行して 1 回調べる（Step 1 用）。
 *
 * **Responses API + `web_search` ツール**を使う。Chat Completions の
 * `enable_search` はこのモデルでは検索結果が本文に反映されない。
 *
 * 9 項目を 1 回にまとめると検索は走るが精度が落ちて 67 秒かかる（実測）。
 * 呼び出し側で 3 件ずつに分割すること。
 *
 * `maxToolCalls` で検索回数を制限しないと、モデルが 1 グループで 13〜16 回も
 * 検索して 80 秒以上かかる（検索は 1 回ごとに課金される）。1 項目 1 回を目安に
 * 既定は 3 にしている。
 */
export async function searchWithQwen(
  prompt: string,
  options: { timeoutMs?: number; maxToolCalls?: number } = {},
): Promise<QwenSearchResult> {
  const { apiKey, baseUrl, model } = resolveEndpoint();

  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}/responses`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      input: [{ role: 'user', content: prompt }],
      tools: [{ type: 'web_search' }],
      max_tool_calls: options.maxToolCalls ?? 3,
      // 既定で有効なため明示的に無効化する（無効化しないと content が空になることがある）
      enable_thinking: false,
    }),
    signal: AbortSignal.timeout(options.timeoutMs ?? SEARCH_TIMEOUT_MS),
  });
  const elapsedMs = Date.now() - startedAt;
  const bodyText = await response.text();

  if (!response.ok) {
    throw new Error(
      `Qwen API error: HTTP ${response.status} ${bodyText.slice(0, 500)}`,
    );
  }

  let json: ResponsesResponse;
  try {
    json = JSON.parse(bodyText) as ResponsesResponse;
  } catch {
    throw new Error(`Qwen API returned non-JSON body: ${bodyText.slice(0, 200)}`);
  }

  const output = json.output ?? [];
  const searchCalls = output.filter((item) => item.type === 'web_search_call');
  const sources = [
    ...new Set(
      searchCalls.flatMap(
        (item) => item.action?.sources?.map((s) => s.url ?? '') ?? [],
      ),
    ),
  ].filter((url) => url.length > 0);

  const text = output
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content ?? [])
    .map((content) => content.text ?? '')
    .join('')
    .trim();

  if (!text) {
    throw new Error('Empty response from Qwen (no message output)');
  }

  return { text, sources, searchCount: searchCalls.length, elapsedMs };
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
