'use client';

import { useState, useEffect, useMemo } from 'react';
import {
  CloudUpload,
  RefreshCw,
  Trash2,
  Wifi,
  Radio,
  CloudOff,
  CheckCircle2,
  Lock,
  AlertTriangle,
  Layers,
  Camera,
  MapPin,
  MessageSquare,
  Route,
  Users,
  Activity,
} from 'lucide-react';
import { Area, AreaChart, XAxis, YAxis } from 'recharts';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/ui/primitives/card';
import { Button } from '@/shared/ui/primitives/button';
import { Badge } from '@/shared/ui/primitives/badge';
import { Progress } from '@/shared/ui/primitives/progress';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/shared/ui/feedback/chart';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { cn } from '@/shared/lib/utils';
import { TransportManager } from '@/core/transport/transport-manager';
import type { TransportPacket, TransportStatus } from '@/core/transport/interfaces';

const MAX_QUEUE_CAPACITY = 300;
const VOLUME_HISTORY_STORAGE_KEY = 'treeline_sync_queue_volume_history';
const VOLUME_HISTORY_WINDOW_MS = 60 * 60 * 1000; // 60 minutes
const MAX_VOLUME_SAMPLES = 24;

interface QueueVolumeSample {
  timestamp: number;
  count: number;
}

interface SparklinePoint {
  label: string;
  count: number;
  timestamp: number;
}

const sparklineChartConfig = {
  count: {
    label: 'Несинхр. пакеты',
    color: 'hsl(var(--primary))',
  },
} satisfies ChartConfig;

const SSR_DEFAULT_STATUS: TransportStatus = {
  activeChannel: 'INTERNET',
  isInternetOnline: true,
  isMeshOnline: true,
  queuedCount: 0,
  totalPacketsSent: 0,
  totalPacketsDropped: 0,
};

type PendingDataCategory =
  | 'SOS_ALERTS'
  | 'PHOTOS'
  | 'GPS_BREADCRUMBS'
  | 'MESSAGES'
  | 'ROUTES'
  | 'GROUPS';

interface PendingCategorySummary {
  key: PendingDataCategory;
  count: number;
  label: string;
  latestTimestamp: number;
  hasEncrypted: boolean;
  isUrgent: boolean;
}

function pluralizeRu(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(count) % 100;
  const lastDigit = abs % 10;
  if (abs > 10 && abs < 20) return `${count} ${many}`;
  if (lastDigit > 1 && lastDigit < 5) return `${count} ${few}`;
  if (lastDigit === 1) return `${count} ${one}`;
  return `${count} ${many}`;
}

function formatTimeShort(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function loadVolumeHistory(now: number): QueueVolumeSample[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(VOLUME_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is QueueVolumeSample =>
          typeof item === 'object' &&
          item !== null &&
          typeof item.timestamp === 'number' &&
          typeof item.count === 'number' &&
          now - item.timestamp <= VOLUME_HISTORY_WINDOW_MS &&
          item.timestamp <= now + 60_000
      )
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-MAX_VOLUME_SAMPLES);
  } catch {
    return [];
  }
}

function persistVolumeHistory(samples: QueueVolumeSample[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      VOLUME_HISTORY_STORAGE_KEY,
      JSON.stringify(samples.slice(-MAX_VOLUME_SAMPLES))
    );
  } catch {
    // Ignore storage quota errors
  }
}

function appendVolumeSample(
  existing: QueueVolumeSample[],
  count: number,
  now: number
): QueueVolumeSample[] {
  const pruned = existing.filter((s) => now - s.timestamp <= VOLUME_HISTORY_WINDOW_MS);
  const last = pruned[pruned.length - 1];

  if (!last) {
    return [{ timestamp: now, count }];
  }

  // If count unchanged and sampled very recently (< 15s), update timestamp in place
  if (last.count === count && now - last.timestamp < 15_000) {
    return [...pruned.slice(0, -1), { timestamp: now, count }];
  }

  return [...pruned, { timestamp: now, count }].slice(-MAX_VOLUME_SAMPLES);
}

function classifyPacketCategory(pkt: TransportPacket): PendingDataCategory {
  if (pkt.type === 'SOS_ALERT') {
    return 'SOS_ALERTS';
  }
  const payload = pkt.payload || {};
  const isPhotoPayload =
    pkt.type === 'PHOTO_UPLOAD' ||
    Boolean(payload.photo) ||
    Boolean(payload.imageUrl) ||
    payload.mediaType === 'photo' ||
    payload.attachmentType === 'photo';

  if (isPhotoPayload) {
    return 'PHOTOS';
  }
  if (pkt.type === 'LOCATION_UPDATE') {
    return 'GPS_BREADCRUMBS';
  }
  if (pkt.type === 'CHAT_MESSAGE') {
    return 'MESSAGES';
  }
  if (pkt.type === 'ROUTE_SYNC') {
    return 'ROUTES';
  }
  return 'GROUPS';
}

function formatCategoryCountLabel(category: PendingDataCategory, count: number): string {
  switch (category) {
    case 'SOS_ALERTS':
      return pluralizeRu(count, 'сигнал SOS', 'сигнала SOS', 'сигналов SOS');
    case 'PHOTOS':
      return `${count} фото`;
    case 'GPS_BREADCRUMBS':
      return pluralizeRu(
        count,
        'GPS-точка маршрута',
        'GPS-точки маршрута',
        'GPS-точек маршрута'
      );
    case 'MESSAGES':
      return pluralizeRu(count, 'сообщение', 'сообщения', 'сообщений');
    case 'ROUTES':
      return pluralizeRu(count, 'маршрут', 'маршрута', 'маршрутов');
    case 'GROUPS':
      return pluralizeRu(count, 'обновление группы', 'обновления группы', 'обновлений групп');
  }
}

const CATEGORY_ORDER: PendingDataCategory[] = [
  'SOS_ALERTS',
  'PHOTOS',
  'GPS_BREADCRUMBS',
  'MESSAGES',
  'ROUTES',
  'GROUPS',
];

const CATEGORY_ICONS: Record<PendingDataCategory, typeof Camera> = {
  SOS_ALERTS: AlertTriangle,
  PHOTOS: Camera,
  GPS_BREADCRUMBS: MapPin,
  MESSAGES: MessageSquare,
  ROUTES: Route,
  GROUPS: Users,
};

export function PendingSyncQueue() {
  const { toast } = useToast();
  const [status, setStatus] = useState<TransportStatus>(SSR_DEFAULT_STATUS);
  const [pendingPackets, setPendingPackets] = useState<TransportPacket[]>([]);
  const [isFlushing, setIsFlushing] = useState(false);
  const [volumeHistory, setVolumeHistory] = useState<QueueVolumeSample[]>([]);
  const [referenceNow, setReferenceNow] = useState<number>(0);

  useEffect(() => {
    const initialNow = Date.now();
    let samples = loadVolumeHistory(initialNow);
    setReferenceNow(initialNow);

    const recordVolume = (queuedCount: number) => {
      const now = Date.now();
      samples = appendVolumeSample(samples, queuedCount, now);
      persistVolumeHistory(samples);
      setReferenceNow(now);
      setVolumeHistory(samples);
    };

    const syncState = (nextStatus: TransportStatus) => {
      setStatus(nextStatus);
      setPendingPackets(TransportManager.getPendingPackets());
      recordVolume(nextStatus.queuedCount);
    };

    syncState(TransportManager.getStatus());
    const unsub = TransportManager.subscribe(syncState);

    const intervalId = window.setInterval(() => {
      const current = TransportManager.getStatus();
      recordVolume(current.queuedCount);
    }, 30_000);

    return () => {
      unsub();
      window.clearInterval(intervalId);
    };
  }, []);

  const sparklineMeta = useMemo(() => {
    if (referenceNow === 0) {
      return {
        points: [] as SparklinePoint[],
        peak: 0,
        bottleneckState: 'stable' as 'stable' | 'draining' | 'bottleneck',
      };
    }

    let points: SparklinePoint[];
    if (volumeHistory.length >= 4) {
      points = volumeHistory.map((sample, idx) => ({
        label: idx === volumeHistory.length - 1 ? 'Сейчас' : formatTimeShort(sample.timestamp),
        count: sample.count,
        timestamp: sample.timestamp,
      }));
    } else {
      // Pad with clean baseline slots so sparkline renders a smooth timeline immediately
      const offsetsMin = [15, 10, 5];
      const padded: SparklinePoint[] = offsetsMin.map((mins) => ({
        label: `-${mins}м`,
        count: 0,
        timestamp: referenceNow - mins * 60_000,
      }));
      const realPoints: SparklinePoint[] = (
        volumeHistory.length > 0
          ? volumeHistory
          : [{ timestamp: referenceNow, count: status.queuedCount }]
      ).map((sample, idx, arr) => ({
        label: idx === arr.length - 1 ? 'Сейчас' : formatTimeShort(sample.timestamp),
        count: sample.count,
        timestamp: sample.timestamp,
      }));
      points = [...padded.slice(0, Math.max(1, 4 - realPoints.length)), ...realPoints];
    }

    const peak = points.reduce((max, pt) => Math.max(max, pt.count), status.queuedCount);
    const prevCount = points.length >= 2 ? points[points.length - 2].count : 0;

    let bottleneckState: 'stable' | 'draining' | 'bottleneck' = 'stable';
    if (status.queuedCount > 0) {
      if (
        status.activeChannel === 'OFFLINE_QUEUE' ||
        status.queuedCount >= 5 ||
        status.queuedCount >= prevCount
      ) {
        bottleneckState = 'bottleneck';
      } else {
        bottleneckState = 'draining';
      }
    }

    return { points, peak, bottleneckState };
  }, [volumeHistory, referenceNow, status.queuedCount, status.activeChannel]);

  const pendingItems = useMemo<PendingCategorySummary[]>(() => {
    const grouped = new Map<
      PendingDataCategory,
      { count: number; latestTimestamp: number; hasEncrypted: boolean }
    >();

    for (const pkt of pendingPackets) {
      const category = classifyPacketCategory(pkt);
      const existing = grouped.get(category);
      if (existing) {
        existing.count += 1;
        existing.latestTimestamp = Math.max(existing.latestTimestamp, pkt.timestamp);
        if (pkt.securePacket) existing.hasEncrypted = true;
      } else {
        grouped.set(category, {
          count: 1,
          latestTimestamp: pkt.timestamp,
          hasEncrypted: Boolean(pkt.securePacket),
        });
      }
    }

    return CATEGORY_ORDER.filter((key) => grouped.has(key)).map((key) => {
      const data = grouped.get(key)!;
      return {
        key,
        count: data.count,
        label: formatCategoryCountLabel(key, data.count),
        latestTimestamp: data.latestTimestamp,
        hasEncrypted: data.hasEncrypted,
        isUrgent: key === 'SOS_ALERTS',
      };
    });
  }, [pendingPackets]);

  const emergencyCount = useMemo(
    () => pendingPackets.filter((p) => p.priority === 'EMERGENCY_SOS').length,
    [pendingPackets]
  );

  const queueUsagePct = Math.min(
    100,
    Math.round((status.queuedCount / MAX_QUEUE_CAPACITY) * 100)
  );

  const handleManualFlush = async () => {
    if (isFlushing) return;
    setIsFlushing(true);
    try {
      const flushed = await TransportManager.flushQueue();
      setStatus(TransportManager.getStatus());
      setPendingPackets(TransportManager.getPendingPackets());

      if (flushed > 0) {
        toast({
          title: 'Очередь синхронизирована',
          description: `Успешно отправлено ${flushed} локальных пакетов на сервер.`,
        });
      } else if (TransportManager.getOfflineQueueCount() > 0) {
        toast({
          title: 'Синхронизация отложена',
          description:
            'Канал связи недоступен. Пакеты сохранены в локальном буфере до появления сети.',
          variant: 'destructive',
        });
      } else {
        toast({
          title: 'Очередь пуста',
          description: 'Все локальные данные уже доставлены на сервер.',
        });
      }
    } finally {
      setIsFlushing(false);
    }
  };

  const handleClearQueue = () => {
    TransportManager.clearQueue();
    setStatus(TransportManager.getStatus());
    setPendingPackets([]);
    toast({
      title: 'Очередь очищена',
      description: 'Локальный буфер ожидающих пакетов сброшен.',
    });
  };

  const renderChannelBadge = () => {
    if (status.activeChannel === 'INTERNET') {
      return (
        <Badge
          variant="outline"
          className="text-[11px] font-mono bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/25 gap-1"
        >
          <Wifi className="size-3" />
          Онлайн-канал
        </Badge>
      );
    }
    if (status.activeChannel === 'MESH_CORE') {
      return (
        <Badge
          variant="outline"
          className="text-[11px] font-mono bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/25 gap-1"
        >
          <Radio className="size-3" />
          LoRa Mesh
        </Badge>
      );
    }
    return (
      <Badge
        variant="outline"
        className="text-[11px] font-mono bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 gap-1"
      >
        <CloudOff className="size-3" />
        Офлайн-буфер
      </Badge>
    );
  };

  const sparklineStrokeColor =
    sparklineMeta.bottleneckState === 'bottleneck'
      ? emergencyCount > 0
        ? 'hsl(0 84% 60%)'
        : 'hsl(38 92% 50%)'
      : sparklineMeta.bottleneckState === 'draining'
      ? 'hsl(199 89% 48%)'
      : 'hsl(142 71% 45%)';

  const bottleneckBadgeConfig =
    sparklineMeta.bottleneckState === 'bottleneck'
      ? {
          text:
            status.activeChannel === 'OFFLINE_QUEUE'
              ? 'Узкое место сети'
              : 'Накопление буфера',
          className:
            emergencyCount > 0
              ? 'bg-destructive/15 text-destructive border-destructive/35'
              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
        }
      : sparklineMeta.bottleneckState === 'draining'
      ? {
          text: 'Сброс очереди',
          className: 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30',
        }
      : {
          text: 'Канал стабилен',
          className:
            'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/25',
        };

  return (
    <Card className="border-border/80 shadow-sm">
      <CardHeader className="p-5 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
              <CloudUpload className="size-5 text-primary shrink-0" />
              Очередь синхронизации
            </CardTitle>
            <CardDescription className="text-xs sm:text-sm mt-0.5">
              Локальные данные, ожидающие отправки на сервер при восстановлении сети
            </CardDescription>
          </div>
          {renderChannelBadge()}
        </div>
      </CardHeader>

      <CardContent className="p-5 pt-2 space-y-4">
        {/* Queue KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div
            className={cn(
              'p-3.5 rounded-xl border flex flex-col justify-between',
              status.queuedCount > 0
                ? 'bg-amber-500/10 border-amber-500/35'
                : 'bg-muted/40 border-border/60'
            )}
          >
            <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
              Ожидают отправки
            </span>
            <div className="flex items-baseline gap-2 mt-1">
              <span
                className={cn(
                  'text-2xl font-bold font-mono tabular-nums',
                  status.queuedCount > 0
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-foreground'
                )}
                data-testid="pending-sync-count"
              >
                {status.queuedCount}
              </span>
              <span className="text-xs text-muted-foreground font-mono">
                / {MAX_QUEUE_CAPACITY} пак.
              </span>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-muted/40 border border-border/60 flex flex-col justify-between">
            <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
              Доставлено за сессию
            </span>
            <span className="text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
              {status.totalPacketsSent}
            </span>
          </div>

          <div className="p-3.5 rounded-xl bg-muted/40 border border-border/60 flex flex-col justify-between">
            <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
              Приоритет SOS в буфере
            </span>
            <span
              className={cn(
                'text-2xl font-bold font-mono tabular-nums mt-1',
                emergencyCount > 0 ? 'text-destructive' : 'text-foreground'
              )}
            >
              {emergencyCount}
            </span>
          </div>
        </div>

        {/* Unsynced Volume Sparkline (Network Bottleneck Indicator) */}
        {sparklineMeta.points.length >= 2 && (
          <div
            data-testid="sync-queue-sparkline"
            className="p-3 rounded-xl bg-muted/30 border border-border/60 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Activity className="size-3.5 text-primary shrink-0" />
                <span>Динамика очереди (объём несинхр. данных)</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                  Пик: {sparklineMeta.peak} пак.
                </span>
                <Badge
                  variant="outline"
                  data-testid="sync-bottleneck-badge"
                  className={cn('text-[10px] font-mono px-1.5 py-0', bottleneckBadgeConfig.className)}
                >
                  {bottleneckBadgeConfig.text}
                </Badge>
              </div>
            </div>

            <ChartContainer
              config={sparklineChartConfig}
              className="h-[74px] w-full aspect-auto"
            >
              <AreaChart
                data={sparklineMeta.points}
                margin={{ top: 6, right: 6, left: 6, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="syncQueueSparklineFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={sparklineStrokeColor} stopOpacity={0.32} />
                    <stop offset="95%" stopColor={sparklineStrokeColor} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="label" hide />
                <YAxis domain={[0, Math.max(4, sparklineMeta.peak + 1)]} hide />
                <ChartTooltip
                  cursor={{ strokeDasharray: '3 3' }}
                  content={
                    <ChartTooltipContent
                      formatter={(value) => (
                        <div className="flex items-center justify-between gap-3 w-full">
                          <span className="text-muted-foreground">В очереди</span>
                          <span className="font-mono font-semibold tabular-nums text-foreground">
                            {value} пак.
                          </span>
                        </div>
                      )}
                    />
                  }
                />
                <Area
                  type="monotone"
                  dataKey="count"
                  stroke={sparklineStrokeColor}
                  strokeWidth={2}
                  fill="url(#syncQueueSparklineFill)"
                  dot={{ r: 2.5, fill: sparklineStrokeColor, strokeWidth: 0 }}
                  activeDot={{ r: 4 }}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ChartContainer>
          </div>
        )}

        {/* Buffer Capacity Progress */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground flex items-center gap-1.5">
              <Layers className="size-3.5 text-primary" />
              Заполнение офлайн-буфера
            </span>
            <span className="font-mono tabular-nums font-medium text-foreground">
              {status.queuedCount} / {MAX_QUEUE_CAPACITY} ({queueUsagePct}%)
            </span>
          </div>
          <Progress value={queueUsagePct} className="h-2 bg-muted" />
        </div>

        {/* Specific Data Types Pending Sync */}
        {status.queuedCount === 0 ? (
          <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-2.5 text-xs sm:text-sm text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
            <span>
              Все локальные пакеты синхронизированы. Ожидающих отправки данных нет.
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">
              Ожидают синхронизации:
            </p>
            <ul
              data-testid="pending-sync-types-list"
              className="rounded-xl border border-border/70 divide-y divide-border/50 bg-background/60 overflow-hidden"
            >
              {pendingItems.map((item) => {
                const Icon = CATEGORY_ICONS[item.key];
                return (
                  <li
                    key={item.key}
                    data-testid={`pending-type-${item.key}`}
                    className={cn(
                      'px-3.5 py-2.5 flex items-center justify-between gap-3 text-sm',
                      item.isUrgent && 'bg-destructive/[0.04]'
                    )}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={cn(
                          'size-7 rounded-lg flex items-center justify-center border shrink-0',
                          item.isUrgent
                            ? 'bg-destructive/15 border-destructive/30 text-destructive'
                            : 'bg-muted/60 border-border/60 text-primary'
                        )}
                      >
                        <Icon className="size-3.5" />
                      </span>
                      <span
                        className={cn(
                          'font-medium truncate',
                          item.isUrgent ? 'text-destructive' : 'text-foreground'
                        )}
                      >
                        {item.label}
                      </span>
                      {item.hasEncrypted && (
                        <span title="Зашифровано E2EE" className="text-emerald-500 shrink-0">
                          <Lock className="size-3" />
                        </span>
                      )}
                    </div>

                    <span className="text-[11px] font-mono text-muted-foreground tabular-nums shrink-0">
                      {new Date(item.latestTimestamp).toLocaleTimeString('ru-RU', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* Sync Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={handleManualFlush}
              disabled={isFlushing || status.queuedCount === 0}
              className="gap-1.5"
            >
              <RefreshCw className={cn('size-3.5', isFlushing && 'animate-spin')} />
              <span>
                {isFlushing ? 'Синхронизация...' : 'Синхронизировать сейчас'}
              </span>
            </Button>

            {status.queuedCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleClearQueue}
                className="gap-1.5 text-destructive hover:text-destructive hover:bg-destructive/10"
              >
                <Trash2 className="size-3.5" />
                <span>Очистить буфер</span>
              </Button>
            )}
          </div>

          {status.lastTransmissionTimestamp && (
            <span className="text-[11px] font-mono text-muted-foreground tabular-nums">
              Последняя передача:{' '}
              {new Date(status.lastTransmissionTimestamp).toLocaleTimeString('ru-RU', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
