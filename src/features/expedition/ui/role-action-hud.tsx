'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Shield,
  Siren,
  MapPin,
  Search,
  Radio,
  Sliders,
  Terminal,
  AlertTriangle,
  Users,
  Waypoints,
} from 'lucide-react';
import { Button } from '@/shared/ui/primitives/button';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { Rbac, type AuthSession } from '@/core/security/rbac-service';
import { useAppContext } from '@/entities/app';
import { cn } from '@/shared/lib/utils';

interface RoleActionHudProps {
  onOpenChaos?: () => void;
  onOpenAudit?: () => void;
}

const SOS_HOLD_MS = 1500;

const SSR_DEFAULT_SESSION: AuthSession = {
  uid: 'guest',
  email: null,
  displayName: 'Турист',
  isAnonymous: true,
  role: 'hiker',
  isMfaVerified: false,
  tokenExpiry: 0,
  provider: 'anonymous',
};

export function RoleActionHud({ onOpenChaos, onOpenAudit }: RoleActionHudProps) {
  const { toast } = useToast();
  const { setView } = useAppContext();
  const [session, setSession] = useState<AuthSession>(SSR_DEFAULT_SESSION);
  const [isHoldingSos, setIsHoldingSos] = useState(false);

  const sosTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setSession(Rbac.getSession());
    return Rbac.subscribe((sess) => setSession(sess));
  }, []);

  const cancelSosHold = useCallback(() => {
    if (sosTimerRef.current) {
      clearTimeout(sosTimerRef.current);
      sosTimerRef.current = null;
    }
    setIsHoldingSos(false);
  }, []);

  // Cleanup timer on unmount to avoid leaked SOS trigger
  useEffect(() => {
    return () => {
      if (sosTimerRef.current) {
        clearTimeout(sosTimerRef.current);
      }
    };
  }, []);

  const startSosHold = useCallback(() => {
    if (sosTimerRef.current) return;
    setIsHoldingSos(true);
    sosTimerRef.current = setTimeout(() => {
      sosTimerRef.current = null;
      setIsHoldingSos(false);
      toast({
        title: 'Сигнал бедствия SOS активирован',
        description:
          'Открыта консоль экстренной помощи. Подтвердите отправку координат по LoRa Mesh / 112.',
        variant: 'destructive',
      });
      setView('emergency');
    }, SOS_HOLD_MS);
  }, [setView, toast]);

  const role = session.role;

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-1.5 py-1 bg-secondary/50 rounded-lg border border-border text-xs select-none max-w-full">
      {role === 'hiker' && (
        <>
          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-mono text-[11px] font-semibold shrink-0 whitespace-nowrap">
            <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            <span>ТРЕК АКТИВЕН</span>
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              toast({
                title: 'Точка привала сохранена',
                description: 'Текущие координаты зафиксированы в локальном журнале.',
              });
            }}
            className="h-7 px-2 text-xs gap-1.5 text-foreground/90 hover:bg-background/80"
          >
            <MapPin className="size-3.5 text-primary" />
            <span>Отметить привал</span>
          </Button>

          <Button
            variant="destructive"
            size="sm"
            onPointerDown={startSosHold}
            onPointerUp={cancelSosHold}
            onPointerLeave={cancelSosHold}
            onPointerCancel={cancelSosHold}
            className={cn(
              'h-7 px-2.5 text-xs font-bold gap-1.5 relative overflow-hidden transition-transform',
              isHoldingSos && 'scale-95 ring-2 ring-destructive/60'
            )}
            title="Удерживайте 1.5 секунды для активации экстренного режима SOS"
          >
            <span
              className={cn(
                'absolute inset-0 bg-white/25 origin-left transition-transform ease-linear pointer-events-none',
                isHoldingSos ? 'scale-x-100 duration-[1500ms]' : 'scale-x-0 duration-100'
              )}
            />
            <Siren className="size-3.5 relative z-10" />
            <span className="relative z-10">
              {isHoldingSos ? 'Удерживайте...' : 'SOS (1.5с)'}
            </span>
          </Button>
        </>
      )}

      {role === 'guide' && (
        <>
          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 font-mono text-[11px] font-semibold">
            <span className="size-1.5 rounded-full bg-amber-500" />
            <span>ШТАБ ГРУППЫ</span>
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setView('routes')}
            className="h-7 px-2 text-xs gap-1.5 hover:bg-background/80"
          >
            <Waypoints className="size-3.5 text-primary" />
            <span>Маршруты</span>
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setView('tracker')}
            className="h-7 px-2 text-xs gap-1.5 hover:bg-background/80"
          >
            <Users className="size-3.5 text-primary" />
            <span>Отряд</span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              toast({
                title: 'Перекличка группы (Check-in)',
                description: 'Запрос подтверждения статуса разослан всем узлам группы.',
              });
            }}
            className="h-7 px-2 text-xs gap-1.5 bg-background/70 border-border hover:bg-background"
          >
            <Radio className="size-3.5 text-amber-500" />
            <span>Пинг группы</span>
          </Button>
        </>
      )}

      {role === 'rescuer' && (
        <>
          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-600 dark:text-rose-400 font-mono text-[11px] font-semibold">
            <span className="size-1.5 rounded-full bg-rose-500 animate-ping" />
            <span>ПСО / SAR</span>
          </div>

          <Button
            variant="default"
            size="sm"
            onClick={() => setView('search')}
            disabled={!Rbac.hasPermission('canAccessSARAI')}
            title={
              Rbac.hasPermission('canAccessSARAI')
                ? 'Расчёт поисковых секторов'
                : 'Требуется подтверждение MFA'
            }
            className="h-7 px-2.5 text-xs font-semibold gap-1.5 bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-60"
          >
            <Search className="size-3.5" />
            <span>ИИ-Поиск SAR</span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setView('emergency')}
            className="h-7 px-2 text-xs gap-1.5 bg-background/70 border-border"
          >
            <AlertTriangle className="size-3.5 text-rose-500" />
            <span>Консоль SOS</span>
          </Button>
        </>
      )}

      {role === 'admin' && (
        <>
          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-600 dark:text-sky-400 font-mono text-[11px] font-semibold">
            <span className="size-1.5 rounded-full bg-sky-500" />
            <span>ADMIN</span>
          </div>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setView('analytics')}
            className="h-7 px-2 text-xs gap-1.5 hover:bg-background/80"
          >
            <Terminal className="size-3.5 text-sky-500" />
            <span>Аналитика</span>
          </Button>

          {onOpenChaos && (
            <Button
              variant="outline"
              size="sm"
              onClick={onOpenChaos}
              className="h-7 px-2 text-xs gap-1.5 bg-background/70 border-border"
            >
              <Sliders className="size-3.5 text-muted-foreground" />
              <span>Хаос</span>
            </Button>
          )}

          {onOpenAudit && (
            <Button
              variant="outline"
              size="sm"
              onClick={onOpenAudit}
              className="h-7 px-2 text-xs gap-1.5 bg-background/70 border-border"
            >
              <Shield className="size-3.5 text-muted-foreground" />
              <span>Аудит</span>
            </Button>
          )}
        </>
      )}
    </div>
  );
}
