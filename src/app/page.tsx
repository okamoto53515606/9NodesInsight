'use client';

import { useState } from 'react';
import type {
  GeneratePhilosophicalProfileInput,
  GeneratePhilosophicalProfileOutput,
} from '@/ai/schemas';
import { getPhilosophicalProfile } from '@/app/actions';
import { InputForm } from '@/components/input-form';
import { LoadingScreen } from '@/components/loading-screen';
import { ResultDisplay } from '@/components/result-display';
import { useToast } from '@/hooks/use-toast';

export default function Home() {
  const [step, setStep] = useState<'form' | 'loading' | 'result'>('form');
  const [
    formData,
    setFormData,
  ] = useState<GeneratePhilosophicalProfileInput | null>(null);
  const [result, setResult] = useState<GeneratePhilosophicalProfileOutput | null>(null);
  // 1回の生成で Turnstile トークンは消費されるため、完了ごとにウィジェットをリセットする
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const { toast } = useToast();

  const handleStart = async (
    data: GeneratePhilosophicalProfileInput,
    turnstileToken: string | null
  ) => {
    setFormData(data);
    setStep('loading');

    const response = await getPhilosophicalProfile(data, turnstileToken);

    if (response.success && response.data) {
      setResult(response.data);
      setStep('result');
    } else {
      setStep('form');
      toast({
        title: 'エラー',
        description: response.error || '分析に失敗しました。時間をおいて再度お試しください。',
        variant: 'destructive',
        duration: Infinity,
      });
    }
    setTurnstileResetKey((key) => key + 1);
  };

  const handleReset = () => {
    setStep('form');
    setFormData(null);
    setResult(null);
  };

  const renderStep = () => {
    switch (step) {
      case 'loading':
        return <LoadingScreen formData={formData!} />;
      case 'result':
        return result ? (
          <ResultDisplay profile={result} onReset={handleReset} />
        ) : null;
      case 'form':
      default:
        return (
          <InputForm
            onSubmit={handleStart}
            initialData={formData}
            turnstileResetKey={turnstileResetKey}
          />
        );
    }
  };

  return (
    <main className="w-full">
      {renderStep()}
    </main>
  );
}
