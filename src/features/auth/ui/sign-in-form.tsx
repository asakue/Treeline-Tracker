'use client';

import React, { useState } from 'react';
import { Mail, Lock, LogIn, AlertCircle, ArrowRight, ShieldCheck } from 'lucide-react';
import { Button } from '@/shared/ui/primitives/button';
import { Input } from '@/shared/ui/forms/input';
import { Label } from '@/shared/ui/primitives/label';
import { Checkbox } from '@/shared/ui/forms/checkbox';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { Rbac } from '@/core/security/rbac-service';
import { SessionError } from '@/core/security/auth/session-client';

interface SignInFormProps {
  onSuccess: () => void;
  onSwitchToSignUp: () => void;
  onSwitchToReset: () => void;
}

export function SignInForm({ onSuccess, onSwitchToSignUp, onSwitchToReset }: SignInFormProps) {
  const { toast } = useToast();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!email.trim() || !password.trim()) {
      setErrorMsg('Пожалуйста, введите email и пароль');
      return;
    }

    setIsLoading(true);

    try {
      // Credentials are verified server-side (Argon2id) and the session is stored in an
      // HttpOnly cookie. The role comes from the verified token only — never from the e-mail.
      const session = await Rbac.signIn(email.trim(), password);

      toast({
        title: 'Успешная авторизация',
        description: `Добро пожаловать в Дозор, ${session.displayName}!`,
      });
      onSuccess();
    } catch (error) {
      const message =
        error instanceof SessionError
          ? error.message
          : 'Сервис аутентификации недоступен. Попробуйте позже.';
      setErrorMsg(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleGuestLogin = async () => {
    const guestId = Math.floor(1000 + Math.random() * 9000);
    setIsLoading(true);
    setErrorMsg(null);
    try {
      await Rbac.signInAsGuest(`Позывной-${guestId}`, 'guide');
      toast({
        title: 'Автономный режим',
        description: `Активирован гостевой профиль Позывной-${guestId}`,
      });
      onSuccess();
    } catch (error) {
      setErrorMsg(
        error instanceof SessionError ? error.message : 'Не удалось открыть гостевой профиль'
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {errorMsg && (
        <div className="flex items-center gap-2 p-2.5 rounded-md bg-destructive/10 border border-destructive/20 text-destructive text-xs">
          <AlertCircle className="size-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="signin-email" className="text-xs font-medium text-muted-foreground">
          Электронная почта
        </Label>
        <div className="relative">
          <Mail className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            id="signin-email"
            type="email"
            placeholder="hiker@treeline.app"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="pl-9 h-9 text-sm bg-background border-border/70"
            disabled={isLoading}
            required
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="signin-password" className="text-xs font-medium text-muted-foreground">
            Пароль
          </Label>
          <button
            type="button"
            onClick={onSwitchToReset}
            className="text-xs text-primary hover:underline cursor-pointer"
          >
            Забыли пароль?
          </button>
        </div>
        <div className="relative">
          <Lock className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            id="signin-password"
            type="password"
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="pl-9 h-9 text-sm bg-background border-border/70"
            disabled={isLoading}
            required
          />
        </div>
      </div>

      <div className="flex items-center justify-between text-xs pt-1">
        <label className="flex items-center gap-2 cursor-pointer text-muted-foreground select-none">
          <Checkbox
            checked={rememberMe}
            onCheckedChange={(checked) => setRememberMe(Boolean(checked))}
          />
          <span>Запомнить сессию</span>
        </label>
        <span className="text-[11px] text-muted-foreground font-mono">TLS 1.3 / E2EE</span>
      </div>

      <div className="pt-2 space-y-2">
        <Button
          type="submit"
          className="w-full h-9 text-sm font-medium gap-2 cursor-pointer"
          disabled={isLoading}
        >
          <LogIn className="size-4" />
          <span>{isLoading ? 'Проверка ключей...' : 'Войти в систему'}</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          onClick={handleGuestLogin}
          className="w-full h-9 text-xs gap-2 border-border/60 hover:bg-accent/40 cursor-pointer"
        >
          <ShieldCheck className="size-3.5 text-muted-foreground" />
          <span>Автономный полевой вход (Без интернета)</span>
        </Button>
      </div>

      <div className="pt-3 border-t border-border/50 text-center text-xs text-muted-foreground">
        <span>Нет учетной записи? </span>
        <button
          type="button"
          onClick={onSwitchToSignUp}
          className="text-primary font-medium hover:underline inline-flex items-center gap-0.5 cursor-pointer"
        >
          Зарегистрироваться <ArrowRight className="size-3" />
        </button>
      </div>
    </form>
  );
}
