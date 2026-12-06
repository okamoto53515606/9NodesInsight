# 9NodesInsight

ユーザーが入力した「好きな曲3つ」「本3つ」「言葉3つ」「AIへの一言」の計10項目から、ジャンルという表面的な分類を排除し、深層にある「本質的な価値観・こだわり」をLLM（Qwen Cloud / `qwen4-35b-a3b`）でプロファイリングする診断アプリです。

> 生成は環境変数 `AI_PROVIDER` で切り替えます（既定 `qwen`、`gemini` でロールバック）。設計は [`docs/qwen.md`](./docs/qwen.md) を参照してください。

*   [紹介記事](https://www.okamomedia.tokyo/articles/gemini9nodes-insight)
*   [プロンプト履歴](https://github.com/okamoto53515606/9NodesInsight/tree/main/prompt_history)
*   [3人のAIによる辛口レビュー（okamoちゃんねる）](https://channel.okamomedia.tokyo/threads/2026-04-02/)
*   **運用中のサイト:** [insight.okamomedia.tokyo](https://insight.okamomedia.tokyo/)
