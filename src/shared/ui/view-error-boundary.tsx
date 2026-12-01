'use client';

import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RotateCcw, Map, Eraser } from 'lucide-react';
import { Button } from './button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from './card';
import { AuditLogger } from '@/core/transport/audit-logger';
import { clearNonCriticalUiCaches } from '@/shared/lib/resilient-storage';

interface Props {
  children: ReactNode;
  viewName?: string;
  resetKey?: string | number;
  onReset?: () => void;
  onGoToMap?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorCount: number;
  cacheCleared: boolean;
}

export class ViewErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, errorCount: 0, cacheCleared: false };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidUpdate(prevProps: Props) {
    if (
      this.state.hasError &&
      this.props.resetKey !== undefined &&
      prevProps.resetKey !== this.props.resetKey
    ) {
      this.setState({ hasError: false, error: null, errorCount: 0, cacheCleared: false });
    }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(`[ViewErrorBoundary:${this.props.viewName || 'unknown'}]`, error, errorInfo);
    this.setState((prev) => ({ errorCount: prev.errorCount + 1 }));
    try {
      AuditLogger.log(
        'TRANSPORT',
        `[ИЗОЛЯЦИЯ СБОЯ] Модуль «${this.props.viewName || 'интерфейс'}»: ${error.message || 'ошибка рендеринга'}`
      );
    } catch {
      // ignore logger errors during crash recovery
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null });
    this.props.onReset?.();
  };

  handleSafeCacheReset = () => {
    try {
      clearNonCriticalUiCaches();
    } catch {
      // ignore
    }
    this.setState({ hasError: false, error: null, errorCount: 0, cacheCleared: true });
    this.props.onReset?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center min-h-[50vh] p-4 sm:p-6">
          <Card className="max-w-md w-full bg-card border-destructive/40 shadow-lg">
            <CardHeader className="text-center pb-2">
              <div className="size-12 rounded-full bg-destructive/15 text-destructive flex items-center justify-center mx-auto mb-3">
                <AlertTriangle className="size-6" />
              </div>
              <CardTitle className="text-lg sm:text-xl text-foreground font-semibold">
                Сбой отображения раздела
              </CardTitle>
              <CardDescription className="text-xs sm:text-sm text-muted-foreground">
                В модуле {this.props.viewName ? `«${this.props.viewName}»` : 'интерфейса'} произошла
                непредвиденная ошибка при рендеринге данных. Ваши маршруты, группы и очередь SOS сохранены.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-2">
              {this.state.error?.message && (
                <div className="p-2.5 rounded bg-muted border border-border text-xs font-mono text-foreground/85 break-words max-h-24 overflow-y-auto">
                  {this.state.error.message}
                </div>
              )}
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <Button
                  onClick={this.handleReset}
                  variant="default"
                  className="flex-1 gap-1.5 text-xs sm:text-sm h-9"
                >
                  <RotateCcw className="size-3.5" />
                  Повторить попытку
                </Button>
                {this.props.onGoToMap && (
                  <Button
                    onClick={this.props.onGoToMap}
                    variant="outline"
                    className="flex-1 gap-1.5 text-xs sm:text-sm h-9"
                  >
                    <Map className="size-3.5" />
                    На карту
                  </Button>
                )}
              </div>
              <Button
                onClick={this.handleSafeCacheReset}
                variant="ghost"
                size="sm"
                className="w-full gap-1.5 text-xs text-muted-foreground hover:text-foreground h-8"
              >
                <Eraser className="size-3.5" />
                Очистить временный кэш и перезапустить раздел
              </Button>
            </CardContent>
          </Card>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ViewErrorBoundary;
