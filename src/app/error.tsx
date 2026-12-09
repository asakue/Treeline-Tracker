'use client';

import { useEffect } from 'react';
import { Button } from '@/shared/ui/primitives/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/primitives/card';
import { AlertTriangle, RotateCcw, Eraser } from 'lucide-react';
import { resilientStorage } from '@/shared/lib/resilient-storage';

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Application route error:', error);
  }, [error]);

  const handleSafeRecovery = () => {
    try {
      resilientStorage.clearNonCriticalUiCaches();
    } catch {
      // ignore
    }
    reset();
  };

  return (
    <div className="flex items-center justify-center min-h-screen bg-background p-4">
      <Card className="w-full max-w-md text-center bg-card border-destructive/40 shadow-xl">
        <CardHeader>
          <div className="mx-auto bg-destructive/15 p-3 rounded-full w-fit">
            <AlertTriangle className="size-8 text-destructive" />
          </div>
          <CardTitle className="mt-4 text-2xl text-foreground">Что-то пошло не так</CardTitle>
          <CardDescription className="text-muted-foreground">
            В приложении произошла непредвиденная ошибка. Оффлайн-данные, маршруты и очередь SOS не пострадали.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {error?.message && (
            <div className="p-2.5 rounded-lg bg-muted border border-border text-xs font-mono text-foreground/85 break-words text-left max-h-24 overflow-y-auto">
              {error.message}
            </div>
          )}
          <Button onClick={() => reset()} className="w-full gap-2">
            <RotateCcw className="size-4" />
            Повторить попытку
          </Button>
          <Button
            variant="outline"
            onClick={handleSafeRecovery}
            className="w-full gap-2 text-xs sm:text-sm"
          >
            <Eraser className="size-4" />
            Сбросить временный кэш и восстановить
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}