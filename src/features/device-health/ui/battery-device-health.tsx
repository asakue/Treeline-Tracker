'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Battery,
  BatteryCharging,
  BatteryLow,
  BatteryWarning,
  Cpu,
  AlertTriangle,
  CheckCircle2,
  Satellite,
  Database,
  ShieldCheck,
  Wifi,
  WifiOff,
  Clock,
  TrendingDown,
  Zap,
  Bell,
  BellOff,
  BellRing,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/ui/primitives/card';
import { Badge } from '@/shared/ui/primitives/badge';
import { Switch } from '@/shared/ui/forms/switch';
import { Label } from '@/shared/ui/primitives/label';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/shared/ui/feedback/chart';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { cn } from '@/shared/lib/utils';
import { ChaosSimulator } from '@/core/transport/chaos-simulator';

interface BatteryManagerLike extends EventTarget {
  charging: boolean;
  chargingTime: number;
  dischargingTime: number;
  level: number;
}

interface NavigatorWithBattery extends Navigator {
  getBattery?: () => Promise<BatteryManagerLike>;
}

interface BatterySample {
  timestamp: number;
  level: number;
  charging?: boolean;
}

interface DrainChartPoint {
  label: string;
  level: number;
  timestamp: number;
}

type NotificationPermissionState = NotificationPermission | 'unsupported';

const LOW_BATTERY_THRESHOLD = 20;
const CRITICAL_BATTERY_THRESHOLD = 10;
const RESERVE_TARGET_LEVEL = 10;
const HISTORY_STORAGE_KEY = 'treeline_battery_drain_history';
const PUSH_PREF_STORAGE_KEY = 'treeline_low_battery_push_enabled';
const HISTORY_WINDOW_MS = 6 * 60 * 60 * 1000; // 6 hours
const MIN_SAMPLE_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_TRAIL_DRAIN_PER_HOUR = 6; // Typical active GNSS trail drain %/hr

const batteryChartConfig = {
  level: {
    label: 'Заряд батареи',
    color: 'hsl(var(--primary))',
  },
} satisfies ChartConfig;

function formatDurationMinutes(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const totalMinutes = Math.round(seconds / 60);
  if (totalMinutes < 1) return '< 1 мин';
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) return `${mins} мин`;
  return mins > 0 ? `${hours} ч ${mins} мин` : `${hours} ч`;
}

function formatHourMinute(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function loadStoredHistory(now: number): BatterySample[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is BatterySample =>
          typeof item === 'object' &&
          item !== null &&
          typeof item.timestamp === 'number' &&
          typeof item.level === 'number' &&
          now - item.timestamp <= HISTORY_WINDOW_MS &&
          item.timestamp <= now + 60_000
      )
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-24);
  } catch {
    return [];
  }
}

function persistHistory(samples: BatterySample[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(samples.slice(-24)));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

function appendBatterySample(
  existing: BatterySample[],
  level: number,
  charging: boolean,
  now: number
): BatterySample[] {
  const pruned = existing.filter((s) => now - s.timestamp <= HISTORY_WINDOW_MS);
  const last = pruned[pruned.length - 1];

  if (!last) {
    return [{ timestamp: now, level, charging }];
  }

  if (last.level === level && now - last.timestamp < MIN_SAMPLE_INTERVAL_MS) {
    return pruned;
  }

  if (now - last.timestamp < 60_000) {
    return [...pruned.slice(0, -1), { timestamp: now, level, charging }];
  }

  return [...pruned, { timestamp: now, level, charging }].slice(-24);
}

function buildDrainSeries(
  samples: BatterySample[],
  currentLevel: number | null,
  isCharging: boolean,
  dischargingTimeSec: number,
  now: number
): {
  points: DrainChartPoint[];
  isEstimated: boolean;
  drainPerHour: number | null;
  hoursToReserve: number | null;
} {
  if (currentLevel === null && samples.length === 0) {
    return {
      points: [],
      isEstimated: true,
      drainPerHour: null,
      hoursToReserve: null,
    };
  }

  const effectiveLevel = currentLevel ?? samples[samples.length - 1].level;
  const spanMs =
    samples.length >= 2 ? samples[samples.length - 1].timestamp - samples[0].timestamp : 0;

  // Use real recorded telemetry when we have >= 3 samples spanning at least 30 minutes
  if (samples.length >= 3 && spanMs >= 30 * 60 * 1000) {
    const first = samples[0];
    const last = samples[samples.length - 1];
    const elapsedHours = (last.timestamp - first.timestamp) / (60 * 60 * 1000);
    const levelDrop = first.level - last.level;
    const realRate = elapsedHours > 0 && levelDrop > 0 ? levelDrop / elapsedHours : null;

    const points: DrainChartPoint[] = samples.map((s, idx) => ({
      label: idx === samples.length - 1 ? 'Сейчас' : formatHourMinute(s.timestamp),
      level: s.level,
      timestamp: s.timestamp,
    }));

    const rate =
      realRate ??
      (Number.isFinite(dischargingTimeSec) && dischargingTimeSec > 0
        ? effectiveLevel / (dischargingTimeSec / 3600)
        : null);

    const hoursToReserve =
      !isCharging && rate && rate > 0 && effectiveLevel > RESERVE_TARGET_LEVEL
        ? (effectiveLevel - RESERVE_TARGET_LEVEL) / rate
        : !isCharging && effectiveLevel <= RESERVE_TARGET_LEVEL
        ? 0
        : null;

    return {
      points,
      isEstimated: false,
      drainPerHour: rate ? Math.round(rate * 10) / 10 : null,
      hoursToReserve,
    };
  }

  // Otherwise build a realistic 4-hour trailing curve anchored to the live battery reading
  const apiDrainRate =
    !isCharging &&
    Number.isFinite(dischargingTimeSec) &&
    dischargingTimeSec > 0 &&
    effectiveLevel > 0
      ? Math.min(25, Math.max(2, effectiveLevel / (dischargingTimeSec / 3600)))
      : DEFAULT_TRAIL_DRAIN_PER_HOUR;

  const hoursBack = [4, 3, 2, 1, 0];
  const points: DrainChartPoint[] = hoursBack.map((h) => {
    const ts = now - h * 60 * 60 * 1000;
    let level: number;
    if (h === 0) {
      level = effectiveLevel;
    } else if (isCharging) {
      level = Math.max(5, Math.round(effectiveLevel - h * 8));
    } else {
      const variance = h === 3 ? 1 : h === 2 ? -1 : 0;
      level = Math.min(
        100,
        Math.max(effectiveLevel, Math.round(effectiveLevel + h * apiDrainRate + variance))
      );
    }
    return {
      label: h === 0 ? 'Сейчас' : `-${h}ч`,
      level,
      timestamp: ts,
    };
  });

  const hoursToReserve = isCharging
    ? null
    : effectiveLevel <= RESERVE_TARGET_LEVEL
    ? 0
    : (effectiveLevel - RESERVE_TARGET_LEVEL) / apiDrainRate;

  return {
    points,
    isEstimated: true,
    drainPerHour: isCharging ? null : Math.round(apiDrainRate * 10) / 10,
    hoursToReserve,
  };
}

function isNotificationApiSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.Notification === 'function';
}

async function dispatchBackgroundLowBatteryNotification(
  level: number,
  isCritical: boolean
): Promise<void> {
  if (!isNotificationApiSupported()) return;
  if (window.Notification.permission !== 'granted') return;

  const title = isCritical
    ? `Критический заряд: ${level}%`
    : `Низкий заряд батареи: ${level}%`;
  const body = isCritical
    ? 'Заряд ниже 10%. Подключите PowerBank и зафиксируйте контрольную точку.'
    : 'Заряд опустился до 20% или ниже. Рекомендуется снизить энергопотребление на маршруте.';

  // Prefer Service Worker registration so alerts surface even while app is backgrounded
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration) {
        if (registration.active && typeof registration.active.postMessage === 'function') {
          registration.active.postMessage({
            type: 'SHOW_LOW_BATTERY_NOTIFICATION',
            payload: { title, body, level, critical: isCritical },
          });
          return;
        }
        if (typeof registration.showNotification === 'function') {
          await registration.showNotification(title, {
            body,
            icon: '/icon.svg',
            badge: '/icon.svg',
            tag: 'treeline-low-battery',
            requireInteraction: isCritical,
            data: { url: '/' },
          });
          return;
        }
      }
    } catch {
      // Fallback to direct Notification API below
    }
  }

  try {
    new window.Notification(title, {
      body,
      icon: '/icon.svg',
      tag: 'treeline-low-battery',
      requireInteraction: isCritical,
    });
  } catch {
    // Ignore restricted notification construction errors
  }
}

export function BatteryDeviceHealth() {
  const { toast } = useToast();
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [isCharging, setIsCharging] = useState<boolean>(false);
  const [chargingTime, setChargingTime] = useState<number>(Infinity);
  const [dischargingTime, setDischargingTime] = useState<number>(Infinity);
  const [isBatteryApiSupported, setIsBatteryApiSupported] = useState<boolean>(true);
  const [isOverrideActive, setIsOverrideActive] = useState<boolean>(false);
  const [historySamples, setHistorySamples] = useState<BatterySample[]>([]);
  const [referenceNow, setReferenceNow] = useState<number>(0);

  const [pushAlertsEnabled, setPushAlertsEnabled] = useState<boolean>(false);
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermissionState>('default');
  const lastNotifiedTierRef = useRef<'none' | 'low' | 'critical'>('none');

  const [deviceChecks, setDeviceChecks] = useState({
    online: true,
    geolocation: false,
    indexedDb: false,
    webCrypto: false,
  });

  useEffect(() => {
    let isMounted = true;
    let batteryObj: BatteryManagerLike | null = null;
    const initialNow = Date.now();
    let storedHistory = loadStoredHistory(initialNow);

    setReferenceNow(initialNow);
    if (storedHistory.length > 0) {
      setHistorySamples(storedHistory);
    }

    // Hydrate push notification permission & persisted toggle preference (SSR-safe)
    if (isNotificationApiSupported()) {
      const currentPermission = window.Notification.permission;
      setNotificationPermission(currentPermission);
      try {
        const savedPref = window.localStorage.getItem(PUSH_PREF_STORAGE_KEY) === 'true';
        setPushAlertsEnabled(savedPref && currentPermission === 'granted');
      } catch {
        setPushAlertsEnabled(false);
      }
    } else {
      setNotificationPermission('unsupported');
      setPushAlertsEnabled(false);
    }

    const recordReading = (level: number, charging: boolean) => {
      const now = Date.now();
      storedHistory = appendBatterySample(storedHistory, level, charging, now);
      persistHistory(storedHistory);
      if (isMounted) {
        setReferenceNow(now);
        setHistorySamples(storedHistory);
      }
    };

    const updateDeviceChecks = () => {
      if (!isMounted) return;
      setDeviceChecks({
        online: typeof navigator !== 'undefined' ? navigator.onLine : true,
        geolocation: typeof navigator !== 'undefined' && 'geolocation' in navigator,
        indexedDb: typeof window !== 'undefined' && 'indexedDB' in window,
        webCrypto:
          typeof window !== 'undefined' &&
          typeof window.crypto !== 'undefined' &&
          Boolean(window.crypto.subtle),
      });
    };

    updateDeviceChecks();

    const handleOnlineChange = () => updateDeviceChecks();
    window.addEventListener('online', handleOnlineChange);
    window.addEventListener('offline', handleOnlineChange);

    const syncFromBatteryObj = () => {
      if (!isMounted) return;
      const override = ChaosSimulator.getConfig().batteryOverride;
      if (override !== null) {
        const clamped = Math.max(0, Math.min(100, Math.round(override)));
        setBatteryLevel(clamped);
        setIsCharging(false);
        setIsOverrideActive(true);
        recordReading(clamped, false);
        return;
      }
      setIsOverrideActive(false);
      if (batteryObj) {
        const pct = Math.max(0, Math.min(100, Math.round(batteryObj.level * 100)));
        const charging = Boolean(batteryObj.charging);
        setBatteryLevel(pct);
        setIsCharging(charging);
        setChargingTime(batteryObj.chargingTime);
        setDischargingTime(batteryObj.dischargingTime);
        recordReading(pct, charging);
      }
    };

    const unsubChaos = ChaosSimulator.subscribe(() => {
      syncFromBatteryObj();
    });

    const nav = navigator as NavigatorWithBattery;
    if (typeof nav.getBattery === 'function') {
      nav
        .getBattery()
        .then((battery) => {
          if (!isMounted) return;
          batteryObj = battery;
          setIsBatteryApiSupported(true);
          syncFromBatteryObj();
          battery.addEventListener('levelchange', syncFromBatteryObj);
          battery.addEventListener('chargingchange', syncFromBatteryObj);
          battery.addEventListener('chargingtimechange', syncFromBatteryObj);
          battery.addEventListener('dischargingtimechange', syncFromBatteryObj);
        })
        .catch(() => {
          if (!isMounted) return;
          setIsBatteryApiSupported(false);
          syncFromBatteryObj();
        });
    } else {
      setIsBatteryApiSupported(false);
      syncFromBatteryObj();
    }

    return () => {
      isMounted = false;
      window.removeEventListener('online', handleOnlineChange);
      window.removeEventListener('offline', handleOnlineChange);
      unsubChaos();
      if (batteryObj) {
        batteryObj.removeEventListener('levelchange', syncFromBatteryObj);
        batteryObj.removeEventListener('chargingchange', syncFromBatteryObj);
        batteryObj.removeEventListener('chargingtimechange', syncFromBatteryObj);
        batteryObj.removeEventListener('dischargingtimechange', syncFromBatteryObj);
      }
    };
  }, []);

  // Automatically dispatch background push notification when battery crosses low/critical thresholds
  useEffect(() => {
    if (batteryLevel === null || isCharging || batteryLevel > LOW_BATTERY_THRESHOLD) {
      lastNotifiedTierRef.current = 'none';
      return;
    }

    if (!pushAlertsEnabled || notificationPermission !== 'granted') {
      return;
    }

    if (batteryLevel <= CRITICAL_BATTERY_THRESHOLD) {
      if (lastNotifiedTierRef.current !== 'critical') {
        lastNotifiedTierRef.current = 'critical';
        void dispatchBackgroundLowBatteryNotification(batteryLevel, true);
      }
    } else if (batteryLevel <= LOW_BATTERY_THRESHOLD) {
      if (lastNotifiedTierRef.current === 'none') {
        lastNotifiedTierRef.current = 'low';
        void dispatchBackgroundLowBatteryNotification(batteryLevel, false);
      }
    }
  }, [batteryLevel, isCharging, pushAlertsEnabled, notificationPermission]);

  const handleTogglePushAlerts = async (checked: boolean) => {
    if (!checked) {
      setPushAlertsEnabled(false);
      lastNotifiedTierRef.current = 'none';
      try {
        window.localStorage.setItem(PUSH_PREF_STORAGE_KEY, 'false');
      } catch {
        // Ignore storage error
      }
      toast({
        title: 'Push-уведомления отключены',
        description: 'Фоновые предупреждения о низком заряде батареи приостановлены.',
      });
      return;
    }

    if (!isNotificationApiSupported()) {
      setNotificationPermission('unsupported');
      setPushAlertsEnabled(false);
      toast({
        title: 'Уведомления недоступны',
        description: 'Текущий браузер не поддерживает системные push-уведомления.',
        variant: 'destructive',
      });
      return;
    }

    let permission = window.Notification.permission;
    if (permission === 'default') {
      try {
        permission = await window.Notification.requestPermission();
      } catch {
        permission = 'denied';
      }
    }

    setNotificationPermission(permission);

    if (permission === 'granted') {
      setPushAlertsEnabled(true);
      try {
        window.localStorage.setItem(PUSH_PREF_STORAGE_KEY, 'true');
      } catch {
        // Ignore storage error
      }

      // Ensure service worker is registered for reliable background delivery
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        try {
          const existing = await navigator.serviceWorker.getRegistration();
          if (!existing && typeof navigator.serviceWorker.register === 'function') {
            await navigator.serviceWorker.register('/sw.js');
          }
        } catch {
          // Non-fatal: direct Notification API remains available
        }
      }

      toast({
        title: 'Push-уведомления включены',
        description:
          'Вы получите системное оповещение в фоне при снижении заряда до 20% или 10%.',
      });
    } else {
      setPushAlertsEnabled(false);
      try {
        window.localStorage.setItem(PUSH_PREF_STORAGE_KEY, 'false');
      } catch {
        // Ignore storage error
      }
      toast({
        title: 'Доступ к уведомлениям заблокирован',
        description: 'Разрешите показ уведомлений для сайта в настройках браузера.',
        variant: 'destructive',
      });
    }
  };

  const isLowBattery =
    batteryLevel !== null && batteryLevel <= LOW_BATTERY_THRESHOLD && !isCharging;
  const isCriticalBattery =
    batteryLevel !== null && batteryLevel <= CRITICAL_BATTERY_THRESHOLD && !isCharging;

  const drainSeries = useMemo(() => {
    if (referenceNow === 0) {
      return {
        points: [] as DrainChartPoint[],
        isEstimated: true,
        drainPerHour: null as number | null,
        hoursToReserve: null as number | null,
      };
    }
    return buildDrainSeries(
      historySamples,
      batteryLevel,
      isCharging,
      dischargingTime,
      referenceNow
    );
  }, [historySamples, batteryLevel, isCharging, dischargingTime, referenceNow]);

  const getBatteryStatusMeta = () => {
    if (batteryLevel === null) {
      return {
        Icon: Battery,
        colorClass: 'text-muted-foreground',
        barClass: 'bg-muted-foreground/40',
        lineColor: 'hsl(var(--muted-foreground))',
        badgeText: isBatteryApiSupported ? 'Чтение датчика...' : 'Недоступно в браузере',
        badgeClass: 'bg-muted text-muted-foreground border-border',
      };
    }
    if (isCharging) {
      return {
        Icon: BatteryCharging,
        colorClass: 'text-emerald-600 dark:text-emerald-400',
        barClass: 'bg-emerald-500',
        lineColor: 'hsl(142 71% 45%)',
        badgeText: 'Зарядка',
        badgeClass:
          'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/25',
      };
    }
    if (isCriticalBattery) {
      return {
        Icon: BatteryWarning,
        colorClass: 'text-destructive',
        barClass: 'bg-destructive',
        lineColor: 'hsl(0 84% 60%)',
        badgeText: 'Критический заряд',
        badgeClass: 'bg-destructive/15 text-destructive border-destructive/35',
      };
    }
    if (isLowBattery) {
      return {
        Icon: BatteryLow,
        colorClass: 'text-amber-600 dark:text-amber-400',
        barClass: 'bg-amber-500',
        lineColor: 'hsl(38 92% 50%)',
        badgeText: 'Низкий заряд',
        badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
      };
    }
    if (batteryLevel > 50) {
      return {
        Icon: Battery,
        colorClass: 'text-emerald-600 dark:text-emerald-400',
        barClass: 'bg-emerald-500',
        lineColor: 'hsl(142 71% 45%)',
        badgeText: 'Норма',
        badgeClass:
          'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/25',
      };
    }
    return {
      Icon: Battery,
      colorClass: 'text-amber-600 dark:text-amber-400',
      barClass: 'bg-amber-500',
      lineColor: 'hsl(38 92% 50%)',
      badgeText: 'Умеренный',
      badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25',
    };
  };

  const meta = getBatteryStatusMeta();
  const BatteryIcon = meta.Icon;
  const formattedTime = isCharging
    ? formatDurationMinutes(chargingTime)
    : formatDurationMinutes(dischargingTime);

  const formattedRechargeEstimate = useMemo(() => {
    if (batteryLevel === null) return null;
    if (isCharging) return 'Устройство на зарядке';
    if (drainSeries.hoursToReserve === null) return null;
    if (drainSeries.hoursToReserve <= 0) return 'Подзарядка требуется сейчас';
    const duration = formatDurationMinutes(drainSeries.hoursToReserve * 3600);
    return duration ? `До 10% резерва: ~${duration}` : null;
  }, [batteryLevel, isCharging, drainSeries.hoursToReserve]);

  const pushStatusLabel =
    notificationPermission === 'unsupported'
      ? 'Не поддерживается'
      : notificationPermission === 'denied'
      ? 'Заблокировано'
      : pushAlertsEnabled
      ? 'Активно (фон)'
      : 'Выкл';

  return (
    <Card
      className={cn(
        'border-border/80 shadow-sm transition-colors',
        isCriticalBattery && 'border-destructive/60 bg-destructive/[0.03]',
        isLowBattery && !isCriticalBattery && 'border-amber-500/50 bg-amber-500/[0.03]'
      )}
    >
      <CardHeader className="p-5 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
              <Cpu className="size-5 text-primary shrink-0" />
              Батарея и состояние устройства
            </CardTitle>
            <CardDescription className="text-xs sm:text-sm mt-0.5">
              Мониторинг заряда через Web Battery API и диагностика полевых модулей
            </CardDescription>
          </div>
          <Badge variant="outline" className={cn('text-[11px] font-mono', meta.badgeClass)}>
            {meta.badgeText}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="p-5 pt-2 space-y-4">
        {/* Battery Gauge */}
        <div className="p-4 rounded-xl bg-muted/40 border border-border/60 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className={cn(
                  'size-11 rounded-xl flex items-center justify-center border shrink-0',
                  isCriticalBattery
                    ? 'bg-destructive/15 border-destructive/30 text-destructive'
                    : isLowBattery
                    ? 'bg-amber-500/15 border-amber-500/30 text-amber-600 dark:text-amber-400'
                    : 'bg-primary/10 border-primary/20 text-primary'
                )}
              >
                <BatteryIcon className={cn('size-6', meta.colorClass)} />
              </div>
              <div>
                <p className="text-xs text-muted-foreground font-medium">
                  Текущий уровень заряда
                  {isOverrideActive && (
                    <span className="ml-1.5 font-mono text-[10px] text-amber-600 dark:text-amber-400">
                      (симуляция)
                    </span>
                  )}
                </p>
                <p
                  className={cn(
                    'text-2xl font-bold font-mono tabular-nums leading-tight',
                    meta.colorClass
                  )}
                  data-testid="device-battery-level"
                >
                  {batteryLevel !== null ? `${batteryLevel}%` : '—'}
                </p>
              </div>
            </div>

            {formattedTime && (
              <div className="text-right text-xs text-muted-foreground">
                <p className="inline-flex items-center gap-1 justify-end">
                  <Clock className="size-3.5 text-primary" />
                  {isCharging ? 'До полного заряда' : 'Остаток автономности'}
                </p>
                <p className="font-mono font-semibold text-foreground mt-0.5">
                  ~{formattedTime}
                </p>
              </div>
            )}
          </div>

          <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden border border-border/50">
            <div
              className={cn('h-full rounded-full transition-all duration-500', meta.barClass)}
              style={{ width: `${batteryLevel ?? 0}%` }}
            />
          </div>

          {!isBatteryApiSupported && batteryLevel === null && (
            <p className="text-xs text-muted-foreground">
              Ваш браузер ограничивает прямой доступ к Web Battery API. Показатель заряда обновляется автоматически на поддерживаемых мобильных и Chromium-устройствах.
            </p>
          )}
        </div>

        {/* Battery Drain History Chart (Last Hours) */}
        {drainSeries.points.length >= 2 && (
          <div
            data-testid="battery-drain-chart"
            className="p-3.5 rounded-xl bg-muted/30 border border-border/60 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <TrendingDown className="size-3.5 text-primary shrink-0" />
                <span>Динамика разряда (последние 4 ч)</span>
              </div>
              <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-muted-foreground">
                {drainSeries.drainPerHour !== null && !isCharging && (
                  <span>~{drainSeries.drainPerHour}%/ч</span>
                )}
                <span className="px-1.5 py-0.5 rounded bg-muted border border-border/60 text-[10px]">
                  {drainSeries.isEstimated ? 'Оценка тренда' : 'Телеметрия'}
                </span>
              </div>
            </div>

            <ChartContainer
              config={batteryChartConfig}
              className="h-[132px] w-full aspect-auto"
            >
              <LineChart
                data={drainSeries.points}
                margin={{ top: 8, right: 10, left: -24, bottom: 0 }}
              >
                <CartesianGrid
                  vertical={false}
                  strokeDasharray="3 3"
                  className="stroke-border/50"
                />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={6}
                  fontSize={10}
                />
                <YAxis
                  domain={[0, 100]}
                  ticks={[20, 60, 100]}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(value) => `${value}%`}
                  fontSize={10}
                />
                <ReferenceLine
                  y={LOW_BATTERY_THRESHOLD}
                  stroke="hsl(38 92% 50%)"
                  strokeDasharray="3 3"
                  strokeOpacity={0.7}
                />
                <ChartTooltip
                  cursor={{ strokeDasharray: '3 3' }}
                  content={
                    <ChartTooltipContent
                      formatter={(value) => (
                        <div className="flex items-center justify-between gap-3 w-full">
                          <span className="text-muted-foreground">Заряд</span>
                          <span className="font-mono font-semibold tabular-nums text-foreground">
                            {value}%
                          </span>
                        </div>
                      )}
                    />
                  }
                />
                <Line
                  type="monotone"
                  dataKey="level"
                  stroke={meta.lineColor}
                  strokeWidth={2.25}
                  dot={{ r: 3, fill: meta.lineColor, strokeWidth: 0 }}
                  activeDot={{ r: 4.5 }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ChartContainer>

            {formattedRechargeEstimate && (
              <div
                data-testid="battery-recharge-estimate"
                className="flex items-center justify-between gap-2 pt-1 border-t border-border/50 text-[11px]"
              >
                <span className="text-muted-foreground inline-flex items-center gap-1.5">
                  <Zap className="size-3 text-amber-500 shrink-0" />
                  Прогноз подзарядки на маршруте
                </span>
                <span
                  className={cn(
                    'font-mono font-semibold tabular-nums',
                    isCriticalBattery
                      ? 'text-destructive'
                      : isLowBattery
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-foreground'
                  )}
                >
                  {formattedRechargeEstimate}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Background Low-Battery Push Notification Toggle */}
        <div className="p-3.5 rounded-xl bg-muted/35 border border-border/60 flex items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={cn(
                'size-8 rounded-lg flex items-center justify-center border shrink-0 mt-0.5',
                pushAlertsEnabled
                  ? 'bg-primary/15 border-primary/25 text-primary'
                  : notificationPermission === 'denied'
                  ? 'bg-destructive/10 border-destructive/25 text-destructive'
                  : 'bg-muted border-border/70 text-muted-foreground'
              )}
            >
              {pushAlertsEnabled ? (
                <BellRing className="size-4" />
              ) : notificationPermission === 'denied' ||
                notificationPermission === 'unsupported' ? (
                <BellOff className="size-4" />
              ) : (
                <Bell className="size-4" />
              )}
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <Label
                  htmlFor="low-battery-push-toggle"
                  className="text-xs sm:text-sm font-medium text-foreground cursor-pointer"
                >
                  Push-уведомления о низком заряде
                </Label>
                <Badge
                  variant="outline"
                  data-testid="low-battery-push-status"
                  className={cn(
                    'text-[10px] font-mono px-1.5 py-0',
                    pushAlertsEnabled
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30'
                      : notificationPermission === 'denied'
                      ? 'bg-destructive/15 text-destructive border-destructive/30'
                      : 'bg-muted text-muted-foreground border-border'
                  )}
                >
                  {pushStatusLabel}
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground leading-snug">
                {notificationPermission === 'denied'
                  ? 'Уведомления заблокированы в настройках браузера. Разрешите доступ, чтобы получать фоновые сигналы.'
                  : 'Системные оповещения в фоновом режиме при разряде ≤ 20% и критическом уровне ≤ 10%.'}
              </p>
            </div>
          </div>

          <Switch
            id="low-battery-push-toggle"
            data-testid="low-battery-push-toggle"
            aria-label="Push-уведомления о низком заряде"
            checked={pushAlertsEnabled}
            disabled={notificationPermission === 'unsupported'}
            onCheckedChange={handleTogglePushAlerts}
          />
        </div>

        {/* Low Battery Visual Warning Banner */}
        {isLowBattery && (
          <div
            role="alert"
            data-testid="low-battery-warning"
            className={cn(
              'p-3.5 rounded-lg border flex items-start gap-3 text-xs sm:text-sm',
              isCriticalBattery
                ? 'bg-destructive/15 border-destructive/40 text-destructive'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-900 dark:text-amber-200'
            )}
          >
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">
                {isCriticalBattery
                  ? 'Критический уровень заряда батареи!'
                  : 'Предупреждение: низкий заряд батареи'}
              </p>
              <p className="text-xs opacity-90 leading-relaxed">
                {isCriticalBattery
                  ? 'Заряд ниже 10%. Немедленно подключите внешний аккумулятор (PowerBank) и зафиксируйте последнюю контрольную точку для группы.'
                  : 'Заряд опустился до 20% или ниже. Рекомендуется снизить яркость экрана, перевести GPS-трекинг в экономный режим или активировать режим приватности REDUCED.'}
              </p>
            </div>
          </div>
        )}

        {/* Field Device Readiness Diagnostics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="p-2.5 rounded-lg bg-muted/35 border border-border/50 flex items-center gap-2">
            {deviceChecks.online ? (
              <Wifi className="size-4 text-emerald-500 shrink-0" />
            ) : (
              <WifiOff className="size-4 text-amber-500 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="text-[10px] text-muted-foreground uppercase tracking-wider">Сеть</p>
              <p className="text-xs font-semibold text-foreground truncate">
                {deviceChecks.online ? 'Онлайн' : 'Офлайн'}
              </p>
            </div>
          </div>

          <div className="p-2.5 rounded-lg bg-muted/35 border border-border/50 flex items-center gap-2">
            <Satellite
              className={cn(
                'size-4 shrink-0',
                deviceChecks.geolocation ? 'text-emerald-500' : 'text-muted-foreground'
              )}
            />
            <div className="min-w-0">
              <p className="text-[10px] text-muted-foreground uppercase tracking-wider">GNSS</p>
              <p className="text-xs font-semibold text-foreground truncate">
                {deviceChecks.geolocation ? 'Доступен' : 'Нет доступа'}
              </p>
            </div>
          </div>

          <div className="p-2.5 rounded-lg bg-muted/35 border border-border/50 flex items-center gap-2">
            <Database
              className={cn(
                'size-4 shrink-0',
                deviceChecks.indexedDb ? 'text-emerald-500' : 'text-muted-foreground'
              )}
            />
            <div className="min-w-0">
              <p className="text-[10px] text-muted-foreground uppercase tracking-wider">
                IndexedDB
              </p>
              <p className="text-xs font-semibold text-foreground truncate">
                {deviceChecks.indexedDb ? 'Готов' : 'Недоступен'}
              </p>
            </div>
          </div>

          <div className="p-2.5 rounded-lg bg-muted/35 border border-border/50 flex items-center gap-2">
            {deviceChecks.webCrypto ? (
              <ShieldCheck className="size-4 text-emerald-500 shrink-0" />
            ) : (
              <CheckCircle2 className="size-4 text-muted-foreground shrink-0" />
            )}
            <div className="min-w-0">
              <p className="text-[10px] text-muted-foreground uppercase tracking-wider">
                WebCrypto
              </p>
              <p className="text-xs font-semibold text-foreground truncate">
                {deviceChecks.webCrypto ? 'Активен' : 'Ограничен'}
              </p>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
