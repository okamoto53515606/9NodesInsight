# 生成 AI（Qwen Cloud）

プロフィール生成に使うテキスト生成 AI の設計。実装は `src/ai/qwen.ts`（API 呼び出し）と
`src/ai/flows/generate-philosophical-profile.ts`（プロバイダ切替・プロンプト組み立て）にあります。

## 前提

| 項目 | 値 |
|---|---|
| プロバイダ | Qwen Cloud（Alibaba Cloud 系、Singapore 法人運営） |
| モデル ID | `qwen4-35b-a3b`（MoE 35B / アクティブ約 3B、2026-12 リリース） |
| Base URL | `https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1`（`QWEN_BASE_URL` で上書き可） |
| プロトコル | OpenAI 互換。生成は `/chat/completions`、**検索は `/responses`（Responses API）**。`@google/genai` は使えない |
| 認証 | `QWEN_CLOUD_API_KEY`（`sk-ws-` で始まる従量課金キー）。**キーのリージョンと Base URL は一致必須** |
| 課金 | 従量課金・後払い。ウェブ検索は 1 回ごとに検索ツール費用（Singapore は $10 / 1,000 回） |
| 環境変数での切替 | `AI_PROVIDER`（`qwen` 既定 / `gemini`）、`QWEN_MODEL` で上書き可 |

東京リージョンのエンドポイント（`ap-northeast-1`）にシンガポールのキーを送ると **401**
になることを確認済み。リージョンを移す場合は、そのリージョンでキーを作り直すこと。

## 呼び出し

### 2 段階構成

1. **検索**: 曲・本・言葉の 3 グループに分けて **3 並列**でウェブ検索
2. **生成**: 検索結果をプロンプトに埋め込んでプロフィール本文を生成

検索は **Responses API（`/responses`）+ `tools: [{ type: 'web_search' }]`** で行う。
Chat Completions の `enable_search` はこのモデルでは効かない（`usage.x_tools.search.count`
は返るのに、検索結果が本文に反映されず、モデルが「検索機能が使えません」と答える）。

9 項目を 1 リクエストにまとめると検索は走るが、精度が落ちて 67 秒かかる。3 分割が
速度と精度のバランスが良い。

### リクエストで必ず指定するもの

- `enable_thinking: false` … **thinking は既定で有効**。有効なままだと推論トークン分だけ
  遅く高くつく（実測: 6.5 秒 → 44 秒、推論 8,500 トークン）
- 検索時: `tools: [{ type: 'web_search' }]`
  - `max_tool_calls: 3` … **必須**。指定しないと 1 グループで 13〜16 回も検索し、
    80 秒以上かかる上に検索課金が膨らむ。3 項目に対して 3 回（ 1 項目 1 回）が目安
  - 参照 URL は `output[]` の `web_search_call.action.sources` から取る（本文には
    `[ref_n]` のような引用記号は付かない）
- 生成時: `temperature: 0.4`（文体の安定と混入語の抑制のため）

### タイムアウト

Cloud Run のリクエストタイムアウトは 300 秒。検索は 120 秒、生成は 150 秒で打ち切る
（`src/ai/qwen.ts`）。実測は検索 3 並列で 20〜32 秒、生成 7〜9 秒、合計 38〜49 秒。

## 品質上の注意（実測）

このモデルは**日本語の生成中に中国語（簡体字）・韓国語・英単語が混ざる**ことがある。

| 条件 | 混入（簡体字 + 英単語） |
|---|---|
| 素の指示のみ | 5 文字 + 8 語 |
| 「日本語限定」を system で指示 | 15 文字 + 50 語（逆効果） |
| プロンプト末尾に日本語限定を明記 + `temperature: 0.4` | 9 文字 + 4 語 |

対策として `src/lib/prompt.ts` の `## 7. 言語（絶対厳守）` で日本語限定を明記している。
**完全には消えない**ため、出力の品質は継続的に目視確認すること。

検索結果の質はプロトコルに大きく依存する。Chat Completions の `enable_search` では
中国語サイトを根拠にした誤答（「夜に駆ける」をヨルシカと回答するなど）が頻発したが、
Responses API の `web_search` では日本語ソースが使われ、固有名詞の誤りも大幅に減る。

## 出力の検証

プロフィールは自由記述の Markdown なので、JSON スキーマ検証は行わない。
代わりに以下を守っている。

- 先頭に付きがちな `profile:` / `profile: |` プレフィックスを除去
- 検索が 0 回だったグループ、拒否（「検索機能が利用できません」）や逆質問で返ってきた
  グループは、1 回だけ再試行し、それでもダメなら **Google Search（Gemini）で代替**する
- 検索自体が失敗しても生成は続行する（プロンプト側で「取得できませんでした」と明示）

## 前提が変わったときの要注意事項

| 前提 | 崩れた場合に設計がどう変わるか |
|---|---|
| 既定プロバイダは Qwen | Gemini に戻すなら `AI_PROVIDER=gemini`。ただし Cloud Run に `GOOGLE_GENAI_API_KEY` が残っている必要がある |
| Cloud Run に `GOOGLE_GENAI_API_KEY` と `QWEN_CLOUD_API_KEY` の両方を置く | 片方を消すとロールバック先が無くなる。`--set-env-vars` は環境変数を全置換するため、追加時は `--update-env-vars` を使う |
| 検索は 3 並列 × `max_tool_calls: 3`（1 リクエストあたり最大 9 検索） | 検索回数を増やすと精度は上がるが、1 検索ごとに課金され、時間も伸びる。1 リクエスト 9 検索で約 $0.09 |
| 検索は Responses API（`/responses`） | Chat Completions の `enable_search` に戻すと検索結果が本文に反映されず、中国語サイトを根拠にした誤答が戻る |
| `qwen4-35b-a3b` を使う | より大きいモデル（`qwen4-max` 等）へ替えると混入語は減る見込みだが、単価が上がる。`QWEN_MODEL` で切替可 |
| thinking を切って使う | 有効にすると 1 回 44 秒・推論 8,500 トークン。Cloud Run のタイムアウト 300 秒では 2 段階で足りなくなる可能性がある |
| ウェブ検索は Qwen 側の検索基盤 | Google 検索ではないため、日本語の作品・歌詞のカバレッジは Gemini + Google Search より劣る場面がある。検索が失敗・拒否されたグループは Google Search で自動代替する |
