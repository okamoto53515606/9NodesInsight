'use client';

import { useEffect, useRef } from 'react';

/**
 * @fileoverview Cloudflare Turnstile ウィジェット（クライアント専用）。
 *
 * 公式スクリプトを明示レンダリングモード（`?render=explicit`）で読み込み、
 * 表示されたら検証済みトークンを `onToken` で親へ渡します。
 * トークンは 1 回の送信で消費されるため、`resetKey` を変更するとウィジェットを
 * リセットして新しいトークンを取り直します。
 */

const SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

const ERROR_MESSAGE =
  'ボット判定を読み込めませんでした。広告ブロッカー等を無効にしてページを再読み込みしてください。';

type TurnstileRenderOptions = {
  sitekey: string;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'compact' | 'flexible';
  language?: string;
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
  'timeout-callback'?: () => void;
};

type TurnstileApi = {
  render: (
    container: HTMLElement | string,
    options: TurnstileRenderOptions,
  ) => string | undefined;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-turnstile="true"]',
    );
    const script = existing ?? document.createElement('script');

    const handleLoad = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
        return;
      }
      turnstileScriptPromise = null;
      reject(
        new Error(
          'Turnstile スクリプトは読み込まれましたが API が初期化されていません。',
        ),
      );
    };
    const handleError = () => {
      turnstileScriptPromise = null;
      reject(new Error('Turnstile スクリプトの読み込みに失敗しました。'));
    };

    script.addEventListener('load', handleLoad, { once: true });
    script.addEventListener('error', handleError, { once: true });

    if (!existing) {
      script.src = SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.dataset.turnstile = 'true';
      document.head.appendChild(script);
    }
  });

  return turnstileScriptPromise;
}

type TurnstileWidgetProps = {
  siteKey: string;
  onToken: (token: string | null) => void;
  onError?: (message: string | null) => void;
  /** 値を変えるとウィジェットをリセットして新しいトークンを取り直す */
  resetKey?: number;
  className?: string;
};

export function TurnstileWidget({
  siteKey,
  onToken,
  onError,
  resetKey = 0,
  className,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  // コールバックの参照が毎回変わっても render をやり直さないよう、ref 経由で最新を参照する
  const onTokenRef = useRef(onToken);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  // マウント時・サイトキー変更時に描画する
  useEffect(() => {
    let cancelled = false;
    const container = containerRef.current;
    if (!container) {
      return;
    }

    loadTurnstileScript()
      .then((turnstile) => {
        if (cancelled || !containerRef.current) {
          return;
        }
        if (widgetIdRef.current) {
          turnstile.remove(widgetIdRef.current);
          widgetIdRef.current = null;
        }
        containerRef.current.innerHTML = '';
        widgetIdRef.current =
          turnstile.render(containerRef.current, {
            sitekey: siteKey,
            language: 'ja',
            callback: (token) => {
              onErrorRef.current?.(null);
              onTokenRef.current(token);
            },
            'expired-callback': () => onTokenRef.current(null),
            'timeout-callback': () => onTokenRef.current(null),
            'error-callback': () => {
              onTokenRef.current(null);
              onErrorRef.current?.(ERROR_MESSAGE);
            },
          }) ?? null;
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        console.error('[turnstile] 初期化に失敗しました:', error);
        onTokenRef.current(null);
        onErrorRef.current?.(ERROR_MESSAGE);
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [siteKey]);

  // resetKey の変更時のみリセットする（初回レンダリング直後は何もしない）
  const lastResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (lastResetKeyRef.current === resetKey) {
      return;
    }
    lastResetKeyRef.current = resetKey;
    onTokenRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
    }
  }, [resetKey]);

  return (
    <div
      ref={containerRef}
      className={className}
      // ウィジェットの高さぶんの領域を確保してレイアウトのガタつきを防ぐ
      style={{ minHeight: 65 }}
    />
  );
}
