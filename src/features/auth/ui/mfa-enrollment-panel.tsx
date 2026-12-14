'use client';

/**
 * @fileoverview Real TOTP enrollment: secret, confirmation, one-time recovery codes.
 *
 * The interface used to ask for a code without ever telling the user how to get one, and accepted
 * any six digits. This panel does what an authenticator setup must do — and it says where the trust
 * lives: the server generates the secret, the server checks the code, the server stores only hashes
 * of the recovery codes.
 */

import { useState } from 'react';
import { CheckCircle2, Copy, KeyRound, ShieldOff, TriangleAlert } from 'lucide-react';
import { Button } from '@/shared/ui/primitives/button';
import { Input } from '@/shared/ui/forms/input';
import { Label } from '@/shared/ui/primitives/label';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { Rbac } from '@/core/security/rbac-service';

interface MfaEnrollmentPanelProps {
  /** Enrollment already exists for this account (from the verified server session). */
  mfaEnabled?: boolean;
  /** Second factor confirmed for the current session. */
  isVerified?: boolean;
}

export function MfaEnrollmentPanel({ mfaEnabled = false, isVerified = false }: MfaEnrollmentPanelProps) {
  const { toast } = useToast();
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [otpauthUrl, setOtpauthUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<'enroll' | 'confirm' | 'disable' | null>(null);
  const [enabled, setEnabled] = useState(mfaEnabled);

  const startEnrollment = async () => {
    if (!password) {
      toast({ title: 'Нужен пароль', description: 'Подтвердите настройку текущим паролем.', variant: 'destructive' });
      return;
    }
    setBusy('enroll');
    try {
      const enrollment = await Rbac.beginMfaEnrollment(password);
      setSecret(enrollment.secret);
      setOtpauthUrl(enrollment.otpauthUrl);
      setPassword('');
      toast({ title: 'Секрет готов', description: 'Добавьте его в приложение-аутентификатор и введите код.' });
    } catch (error) {
      toast({
        title: 'Не удалось начать настройку',
        description: error instanceof Error ? error.message : 'Сервер отклонил запрос.',
        variant: 'destructive',
      });
    } finally {
      setBusy(null);
    }
  };

  const confirmEnrollment = async () => {
    if (!secret) return;
    setBusy('confirm');
    try {
      const result = await Rbac.confirmMfaEnrollment(code);
      setRecoveryCodes(result.recoveryCodes);
      setEnabled(true);
      setSecret(null);
      setOtpauthUrl(null);
      setCode('');
      toast({ title: 'Второй фактор включён', description: 'Сохраните коды восстановления — они показываются один раз.' });
    } catch (error) {
      toast({
        title: 'Код не подошёл',
        description: error instanceof Error ? error.message : 'Проверьте время на устройстве.',
        variant: 'destructive',
      });
    } finally {
      setBusy(null);
    }
  };

  const disable = async () => {
    setBusy('disable');
    try {
      const ok = await Rbac.disableMfa(code);
      if (ok) {
        setEnabled(false);
        setRecoveryCodes(null);
        setCode('');
        toast({ title: 'Второй фактор отключён' });
      } else {
        toast({ title: 'Код не подошёл', description: 'Второй фактор остался включённым.', variant: 'destructive' });
      }
    } finally {
      setBusy(null);
    }
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: 'Скопировано' });
    } catch {
      toast({ title: 'Не удалось скопировать', description: 'Выделите значение вручную.', variant: 'destructive' });
    }
  };

  return (
    <div className="p-3 rounded-md bg-accent/15 border border-border/60 space-y-3" data-testid="mfa-enrollment">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <KeyRound className="size-3.5 text-primary" aria-hidden />
          <span>Второй фактор (TOTP)</span>
        </div>
        <span
          className={`inline-flex items-center gap-1 text-[11px] font-medium ${
            enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
          }`}
        >
          {enabled ? <CheckCircle2 className="size-3" aria-hidden /> : <TriangleAlert className="size-3" aria-hidden />}
          {enabled ? (isVerified ? 'включён, сессия подтверждена' : 'включён, сессия не подтверждена') : 'не включён'}
        </span>
      </div>

      {!enabled && !secret && (
        <>
          <p className="text-[11px] text-muted-foreground">
            Секрет генерирует сервер, код проверяется на сервере. Пароль нужен, чтобы чужой сеанс не мог
            привязать к аккаунту свой аутентификатор.
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              type="password"
              autoComplete="current-password"
              placeholder="Текущий пароль"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-8 text-xs bg-background border-border/70"
            />
            <Button
              type="button"
              size="sm"
              className="h-8 text-xs gap-1.5 shrink-0"
              onClick={() => void startEnrollment()}
              disabled={busy !== null}
            >
              <KeyRound className="size-3.5" aria-hidden />
              {busy === 'enroll' ? 'Готовим секрет…' : 'Включить'}
            </Button>
          </div>
        </>
      )}

      {secret && (
        <>
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Секрет для приложения-аутентификатора</Label>
            <div className="flex items-center gap-2">
              <code className="flex-1 font-mono text-[11px] break-all rounded border border-border/70 bg-muted/40 px-2 py-1.5">
                {secret}
              </code>
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={() => void copy(secret)}>
                <Copy className="size-3.5" aria-hidden />
              </Button>
            </div>
            {otpauthUrl && (
              <p className="text-[10px] text-muted-foreground break-all">
                Или добавьте по ссылке: <span className="font-mono">{otpauthUrl}</span>
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <Input
              placeholder="Код из приложения"
              inputMode="numeric"
              maxLength={8}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="h-8 font-mono text-center tracking-widest text-sm bg-background border-border/70 w-36"
            />
            <Button
              type="button"
              size="sm"
              className="h-8 text-xs gap-1.5 flex-1"
              onClick={() => void confirmEnrollment()}
              disabled={busy !== null || code.trim().length < 6}
            >
              <CheckCircle2 className="size-3.5" aria-hidden />
              {busy === 'confirm' ? 'Проверяем…' : 'Подтвердить и включить'}
            </Button>
          </div>
        </>
      )}

      {recoveryCodes && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-1.5">
          <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
            Коды восстановления — сохраните сейчас, больше они не покажутся
          </p>
          <div className="grid grid-cols-2 gap-1 font-mono text-[11px]">
            {recoveryCodes.map((recovery) => (
              <span key={recovery}>{recovery}</span>
            ))}
          </div>
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => void copy(recoveryCodes.join('\n'))}>
            <Copy className="size-3" aria-hidden /> Скопировать все
          </Button>
        </div>
      )}

      {enabled && (
        <div className="flex gap-2">
          <Input
            placeholder="Код для отключения"
            inputMode="text"
            maxLength={16}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="h-8 font-mono text-center text-sm bg-background border-border/70 w-40"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 text-xs gap-1.5"
            onClick={() => void disable()}
            disabled={busy !== null || code.trim().length < 6}
          >
            <ShieldOff className="size-3.5" aria-hidden />
            {busy === 'disable' ? 'Отключаем…' : 'Отключить'}
          </Button>
        </div>
      )}
    </div>
  );
}
