# Cloudflare Turnstile（ボット対策）

「分析を開始」による Gemini API 呼び出し（Server Action `getPhilosophicalProfile`）への
自動アクセス（ボット・スクレイピング・API の無断利用）を抑止する仕組み。
Turnstile は reCAPTCHA のような画像パズルを基本的に出さず、ブラウザの挙動から
人間かどうかを判定する。

- 実装: `src/lib/turnstile.ts`（サーバー検証）/
  `src/components/turnstile-widget.tsx`（ウィジェット）
- 検証失敗時は Gemini を呼ばず、エラーメッセージを返す

## 1. 前提（現状の構成）

| 項目 | 内容 |
| --- | --- |
| デプロイ先 | Cloud Run `ninenodes-insight`（`asia-northeast1` / project `okamo1-153103`） |
| 公開 URL | `https://insight.okamomedia.tokyo`（Cloud Run のドメインマッピング） |
| Cloudflare の関与 | **DNS のみ**（グレークラウド）。リクエストは Cloudflare のエッジを経由しない |
| プラン | Free（1 万 assessments/月まで） |
| ウィジェット | モード `Managed` / ホスト名は `insight.okamomedia.tokyo` のみ |
| 送信経路 | ブラウザ → Server Action（`/` への POST）→ `verifyTurnstileToken` → Gemini |

## 2. 処理の流れ

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant W as Turnstile
  participant N as Next.js (Cloud Run)
  participant C as Cloudflare siteverify
  participant G as Gemini API

  B->>W: ウィジェット描画（explicit render）
  W-->>B: トークン（1 回限り有効）
  B->>N: Server Action（入力 + トークン）
  N->>C: POST /siteverify（secret, response）
  C-->>N: success: true/false
  alt 検証成功
    N->>G: generatePhilosophicalProfile
    G-->>N: プロフィール
    N-->>B: 結果
  else 検証失敗
    N-->>B: エラーメッセージ（Gemini は呼ばない）
  end
```

トークンは 1 回しか使えないため、送信のたびにウィジェットをリセットして
新しいトークンを取得する（`resetKey`）。取得前は送信できない。

## 3. キーの扱い

| 環境変数 | 用途 | 設定場所 |
| --- | --- | --- |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | ウィジェットの描画（ブラウザに公開される値） | **ビルド時**（`--build-arg`） |
| `TURNSTILE_SECRET_KEY` | `siteverify` の呼び出し（**サーバー専用**） | Cloud Run の環境変数（`--update-env-vars`） |

**サイトキーは `next build` 時に JS へ埋め込まれるため、Cloud Run の実行時環境変数では
反映されない。** 変更したら必ず再ビルドが必要。シークレットキーは実行時に読むため、
`--update-env-vars` だけで反映できる。

`.env` に 2 つを書いておけば、`cloudbuild.yaml` の `_NEXT_PUBLIC_TURNSTILE_SITE_KEY`
とデプロイ時の `--update-env-vars` にそれぞれ渡す（手順は
[`cloudrun-deploy.md`](./cloudrun-deploy.md) を参照）。

## 4. 挙動の設計

| 状況 | 挙動 | 理由 |
| --- | --- | --- |
| `TURNSTILE_SECRET_KEY` 未設定 | 検証をスキップ | ローカル開発でトークン無しでも動かすため |
| トークンが無い / 無効 | 生成を中止してエラーを返す | ボット抑止の本旨 |
| Cloudflare が 5 秒以内に応答しない / ネットワーク断 | **許可**（fail-open）+ エラーログ | 一時障害で正規ユーザーを締め出す損失のほうが大きい |
| `siteverify` が HTTP エラー | 拒否 + エラーログ | 設定不備（無効なシークレット等）に気づけるようにする |

Pre-clearance（検証済み訪問者のスキップ）は**オフ**。本サイトは Cloudflare の
プロキシを経由しないため意味を持たない。

## 5. ローカル開発

- ウィジェットは登録済みホスト名でしか動かないため、`localhost` では描画に失敗する。
  ローカルで画面を確認したい場合は `.env.development.local` などで
  `TURNSTILE_SECRET_KEY` を空にすると、サーバー側検証がスキップされて
  フォームの動作確認ができる（ウィジェット自体は表示されない）。
- Cloudflare のテストキー（常に成功する `1x00000000000000000000AA` など）を使う方法もある。

## 6. 動作確認

```bash
# トークン無しの siteverify は missing-input-response を返す（シークレットが有効な証拠）
curl -s -X POST https://challenges.cloudflare.com/turnstile/v0/siteverify \
  -d "secret=$TURNSTILE_SECRET_KEY"

# ページが 200 を返すこと
curl -s -o /dev/null -w "%{http_code}\n" https://insight.okamomedia.tokyo/
```

画面上では、フォーム下部にウィジェットが描画され（Managed モードは通常クリック不要）、
トークン取得後に「分析を開始」が押せることを確認する。

うまく動かないときの切り分け:

| 症状 | 原因 |
| --- | --- |
| ウィジェットに「Web サイトに接続できません」/ コンソールに `Error: 110200` | ウィジェットのホスト名にそのドメインが未登録（Cloudflare 側で追加する） |
| 「ボット判定を確認しています…」のまま、コンソールに `postMessage` の警告が繰り返し出る | タブが非表示（`document.visibilityState === "hidden"`）でチャレンジが完了していない。表示した状態で再読み込みする |
| チェックボックスが表示される | Managed モードの想定動作（リスクが高いと判定された訪問者）。クリックで通過する |

## 7. 前提が変わったときの注意点

| 前提 | 変わった場合に必要な対応 |
| --- | --- |
| シークレットキー未設定時は検証スキップ | 本番でも強制したい → 未設定を起動時にエラーにする（現状はスキップ） |
| Cloudflare 障害時は fail-open | 停止を許容できない要件 → `src/lib/turnstile.ts` の catch を拒否に変更（正規ユーザーも弾かれる） |
| サイトキーはビルド時に埋め込み | キーを変更する → **再ビルド必須**。`gcloud run services update` だけでは反映されない |
| ホスト名は `insight.okamomedia.tokyo` のみ | 別ドメインや `localhost` でも動かす → Cloudflare 側でウィジェットのホスト名を追加 |
| Turnstile はレート制限ではない | 連打・大量アクセスが問題になる → 別途レート制限が必要（Cloud Run は `--max-instances=1`、将来的には Cloud Armor 等） |
| Managed モード | 摩擦をさらに減らす → `Non-interactive` / `Invisible` に変更（失敗時の UX は悪化しうる） |

## 参考

- [Cloudflare Turnstile ドキュメント](https://developers.cloudflare.com/turnstile/)
- [Plans（無料枠・上限）](https://developers.cloudflare.com/turnstile/plans/)
- [クライアント側エラーコード](https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/)
