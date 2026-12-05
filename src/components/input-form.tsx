'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import type { GeneratePhilosophicalProfileInput } from '@/ai/schemas';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { TurnstileWidget } from '@/components/turnstile-widget';
import { Logo } from './icons';
import { Loader2 } from 'lucide-react';

const formSchema = z.object({
  song1: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  song2: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  song3: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  book1: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  book2: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  book3: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  word1: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  word2: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  word3: z.string().min(1, '入力は必須です。').max(100, '100文字以内で入力してください。'),
  messageToAI: z
    .string()
    .min(1, '入力は必須です。')
    .max(100, '100文字以内で入力してください。'),
});

type FormValues = z.infer<typeof formSchema>;

const formFields: {
  category: 'song' | 'book' | 'word';
  label: string;
  example?: string;
  keys: (keyof FormValues)[];
  placeholders: string[];
}[] = [
  {
    category: 'song',
    label: '好きな曲',
    example: '（例）Vaundy「怪獣の花唄」',
    keys: ['song1', 'song2', 'song3'],
    placeholders: ['好きな曲 1', '好きな曲 2', '好きな曲 3'],
  },
  {
    category: 'book',
    label: '好きな本',
    example: '（例）東野圭吾「白鳥とコウモリ」',
    keys: ['book1', 'book2', 'book3'],
    placeholders: ['好きな本 1', '好きな本 2', '好きな本 3'],
  },
  {
    category: 'word',
    label: '好きな言葉',
    keys: ['word1', 'word2', 'word3'],
    placeholders: ['好きな言葉 1', '好きな言葉 2', '好きな言葉 3'],
  },
];

export function InputForm({
  onSubmit,
  initialData,
  turnstileResetKey = 0,
}: {
  onSubmit: (
    data: GeneratePhilosophicalProfileInput,
    turnstileToken: string | null
  ) => void;
  initialData?: GeneratePhilosophicalProfileInput | null;
  turnstileResetKey?: number;
}) {
  const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileError, setTurnstileError] = useState<string | null>(null);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      song1: initialData?.favoriteSongs?.[0] || '',
      song2: initialData?.favoriteSongs?.[1] || '',
      song3: initialData?.favoriteSongs?.[2] || '',
      book1: initialData?.favoriteBooks?.[0] || '',
      book2: initialData?.favoriteBooks?.[1] || '',
      book3: initialData?.favoriteBooks?.[2] || '',
      word1: initialData?.favoriteWords?.[0] || '',
      word2: initialData?.favoriteWords?.[1] || '',
      word3: initialData?.favoriteWords?.[2] || '',
      messageToAI: initialData?.messageToAI || '',
    },
  });

  const { isSubmitting } = form.formState;

  function handleFormSubmit(values: FormValues) {
    // トークンは 1 回の送信で消費されるため、未取得のまま送らないようにする
    if (turnstileSiteKey && !turnstileToken) {
      setTurnstileError(
        'ボット判定の完了を待ってから、もう一度「分析を開始」を押してください。'
      );
      return;
    }

    const inputForAI: GeneratePhilosophicalProfileInput = {
      favoriteSongs: [values.song1, values.song2, values.song3],
      favoriteBooks: [values.book1, values.book2, values.book3],
      favoriteWords: [values.word1, values.word2, values.word3],
      messageToAI: values.messageToAI,
    };
    onSubmit(inputForAI, turnstileToken);
  }

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-4">
      <Card className="w-full max-w-2xl">
        <CardHeader className="text-center">
          <div className="mx-auto mb-2 flex items-center gap-2">
            <Logo className="h-8 w-8 text-primary" />
            <CardTitle className="text-3xl font-headline">
              9Nodes Insight
            </CardTitle>
          </div>
          <CardDescription>
            10個の入力から、あなたの深層にある「本質的なこだわり」を分析します。
          </CardDescription>
        </CardHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleFormSubmit)}>
            <CardContent className="space-y-8">
              {formFields.map(({ category, label, keys, placeholders, example }) => (
                <div key={category} className="space-y-4">
                  <div className="flex items-baseline gap-2">
                    <h3 className="font-semibold text-lg text-primary">{label}</h3>
                    <span className="text-sm text-muted-foreground">※3つ入力してください</span>
                    {example && (
                      <span className="text-sm text-muted-foreground">{example}</span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    {keys.map((key, index) => (
                      <FormField
                        key={key}
                        control={form.control}
                        name={key}
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="sr-only">{`${label} ${
                              index + 1
                            }`}</FormLabel>
                            <FormControl>
                              <Input
                                placeholder={placeholders[index]}
                                {...field}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    ))}
                  </div>
                </div>
              ))}

              <FormField
                control={form.control}
                name="messageToAI"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="font-semibold text-lg text-primary">
                      AIへの一言
                    </FormLabel>
                    <FormControl>
                      <Textarea
                        placeholder="AIに伝えたいメッセージを自由にご記入ください。"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
            <CardFooter className="flex flex-col gap-3">
              {turnstileSiteKey && (
                <div className="w-full space-y-1">
                  <TurnstileWidget
                    siteKey={turnstileSiteKey}
                    onToken={setTurnstileToken}
                    onError={setTurnstileError}
                    resetKey={turnstileResetKey}
                    className="flex justify-center"
                  />
                  {turnstileError ? (
                    <p className="text-center text-sm text-destructive">
                      {turnstileError}
                    </p>
                  ) : (
                    !turnstileToken && (
                      <p className="text-center text-xs text-muted-foreground">
                        ボット判定を確認しています…
                      </p>
                    )
                  )}
                </div>
              )}
              <Button
                type="submit"
                className="w-full"
                size="lg"
                disabled={isSubmitting}
              >
                {isSubmitting && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                分析を開始
              </Button>
            </CardFooter>
          </form>
        </Form>
      </Card>
    </div>
  );
}
