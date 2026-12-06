# 生成 AI（Qwen Cloud）

プロフィール生成に使うテキスト生成 AI の設計。実装は `src/ai/qwen.ts`（API 呼び出し）と
`src/ai/flows/generate-philosophical-profile.ts`（プロバイダ切替・プロンプト組み立て）にあります。

## 前提

| 項目 | 値 |
|---|---|
| プロバイダ | Qwen Cloud（Alibaba Cloud 系、Singapore 法人運営） |
| モデル ID | `qwen4-35b-a3b`（MoE 35B / アクティブ約 3B、2026-12 リリース） |
| Base URL | `https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1`（`QWEN_BASE_URL` で上書き可） |
| プロトコル | OpenAI 互換（`/chat/completions`）。`@google/genai` は使えない |
| 認証 | `QWEN_CLOUD_API_KEY`（`sk-ws-` で始まる従量課金キー）。**キーのリージョンと Base URL は一致必須** |
| 課金 | 従量課金・後払い。ウェブ検索は別途「検索ツール費用」（初回 2,000 回まで無料枠） |
| 環境変数での切替 | `AI_PROVIDER`（`qwen` 既定 / `gemini`）、`QWEN_MODEL` で上書き可 |

東京リージョンのエンドポイント（`ap-northeast-1`）にシンガポールのキーを送ると **401**
になることを確認済み。リージョンを移す場合は、そのリージョンでキーを作り直すこと。

## 呼び出し

### 2 段階構成

1. **検索**: 曲・本・言葉の 3 グループに分けて **3 並列**でウェブ検索
   （`enable_search` + `forced_search` でモデル側に検索させる）
2. **生成**: 検索結果をプロンプトに埋め込んでプロフィール本文を生成

9 項目を 1 リクエストにまとめると、検索が 1 回しか走らず大半の項目が「検索結果なし」
になる。3 分割が現実的な最小構成。

### リクエストで必ず指定するもの

- `enable_thinking: false` … **thinking は既定で有効**。有効なままだと推論トークン分だけ
  遅く高くつく（実測: 6.5 秒 → 44 秒、推論 8,500 トークン）
- 検索時: `enable_search: true` + `search_options`
  - `search_strategy: 'max'` … 複数ソース横断。`turbo` より精度が高い
  - `forced_search: true` … 付けないとモデルが「検索不要」と判断して検索しない
  - `enable_source` / `enable_citation: true` … 本文に `[ref_n]` の引用が入る
  - `include_tool_usage: true` … `usage.x_tools.search.count` で検索回数を確認できる
- 生成時: `temperature: 0.4`（文体の安定と混入語の抑制のため）

### タイムアウト

Cloud Run のリクエストタイムアウトは 300 秒。検索は 90 秒、生成は 150 秒で打ち切る
（`src/ai/qwen.ts`）。

## 品質上の注意（実測）

このモデルは**日本語の生成中に中国語（簡体字）・韓国語・英単語が混ざる**ことがある。

| 条件 | 混入（簡体字 + 英単語） |
|---|---|
| 素の指示のみ | 5 文字 + 8 語 |
| 「日本語限定」を system で指示 | 15 文字 + 50 語（逆効果） |
| プロンプト末尾に日本語限定を明記 + `temperature: 0.4` | 9 文字 + 4 語 |

対策として `src/lib/prompt.ts` の `## 7. 言語（絶対厳守）` で日本語限定を明記している。
**完全には消えない**ため、出力の品質は継続的に目視確認すること。

## 出力の検証

プロフィールは自由記述の Markdown なので、JSON スキーマ検証は行わない。
代わりに以下を守っている。

- 先頭に付きがちな `profile:` / `profile: |` プレフィックスを除去
- 検索が 0 回だったグループはサーバーログに警告を出す（引用の無い本文が返るため）
- 検索自体が失敗しても生成は続行する（プロンプト側で「取得できませんでした」と明示）

## 前提が変わったときの要注意事項

| 前提 | 崩れた場合に設計がどう変わるか |
|---|---|
| 既定プロバイダは Qwen | Gemini に戻すなら `AI_PROVIDER=gemini`。ただし Cloud Run に `GOOGLE_GENAI_API_KEY` が残っている必要がある |
| Cloud Run に `GOOGLE_GENAI_API_KEY` と `QWEN_CLOUD_API_KEY` の両方を置く | 片方を消すとロールバック先が無くなる。`--set-env-vars` は環境変数を全置換するため、追加時は `--update-env-vars` を使う |
| 検索は 3 並列（3 回分の検索課金） | 9 項目 1 回に戻すと検索カバレッジが落ちる。項目を増やすなら並列数と課金を見直す |
| `qwen4-35b-a3b` を使う | より大きいモデル（`qwen4-max` 等）へ替えると混入語は減る見込みだが、単価が上がる。`QWEN_MODEL` で切替可 |
| thinking を切って使う | 有効にすると 1 回 44 秒・推論 8,500 トークン。Cloud Run のタイムアウト 300 秒では 2 段階で足りなくなる可能性がある |
| ウェブ検索は Qwen 側の検索基盤 | Google 検索ではないため、日本語の作品・歌詞のカバレッジは Gemini + Google Search より劣る。検索品質が問題になったら Step 1 だけ Gemini に戻す（ハイブリッド） |
