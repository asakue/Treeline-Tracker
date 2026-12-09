'use client';

import {
  Wifi,
  Radio,
  CloudOff,
  Battery,
  BatteryCharging,
  Satellite,
} from 'lucide-react';
import { cn } from '@/shared/lib/utils';
import type { TransportStatus } from '@/core/transport/interfaces';

interface TelemetryIndicatorsProps {
  transportStatus: TransportStatus;
  gpsAccuracy: number | null;
  gpsCoords: { lat: number; lng: number } | null;
  batteryLevel: number;
  isCharging: boolean;
}

export function TelemetryIndicators({
  transportStatus,
  gpsAccuracy,
  gpsCoords,
  batteryLevel,
  isCharging,
}: TelemetryIndicatorsProps) {
  const renderChannelStatus = () => {
    switch (transportStatus.activeChannel) {
      case 'INTERNET':
        return (
          <div className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/15 border border-emerald-500/25 px-1.5 sm:px-2 py-1 text-[11px] font-semibold tracking-wide text-emerald-600 dark:text-emerald-400">
            <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            <Wifi className="size-3 shrink-0" />
            <span className="hidden xs:inline">ОНЛАЙН</span>
          </div>
        );
      case 'MESH_CORE':
        return (
          <div className="inline-flex items-center gap-1.5 rounded-md bg-sky-500/15 border border-sky-500/25 px-1.5 sm:px-2 py-1 text-[11px] font-semibold tracking-wide text-sky-600 dark:text-sky-400">
            <span className="size-1.5 rounded-full bg-sky-500 animate-pulse shrink-0" />
            <Radio className="size-3 shrink-0" />
            <span className="hidden xs:inline">MESH</span>
            {transportStatus.meshSignalDbm && (
              <span className="font-mono text-[10px] opacity-80 tabular-nums hidden sm:inline">
                {transportStatus.meshSignalDbm} dBm
              </span>
            )}
          </div>
        );
      case 'OFFLINE_QUEUE':
      default:
        return (
          <div className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/15 border border-amber-500/30 px-1.5 sm:px-2 py-1 text-[11px] font-semibold tracking-wide text-amber-700 dark:text-amber-300">
            <CloudOff className="size-3 shrink-0" />
            <span className="hidden xs:inline">ОФЛАЙН</span>
            {transportStatus.queuedCount > 0 && (
              <span className="font-mono text-[10px] font-bold tabular-nums">
                ({transportStatus.queuedCount})
              </span>
            )}
          </div>
        );
    }
  };

  return (
    <div className="flex items-center gap-1.5 sm:gap-2.5 text-xs text-muted-foreground min-w-0 shrink-0">
      {/* Active Transport Channel */}
      <div
        className="flex items-center shrink-0"
        title="Активный канал связи: Интернет / LoRa Mesh / Офлайн-буфер"
      >
        {renderChannelStatus()}
      </div>

      <div className="h-4 w-px bg-border hidden sm:block shrink-0" />

      {/* GNSS / GPS Accuracy */}
      <div
        className="flex items-center gap-1 font-mono text-[11px] tabular-nums shrink-0"
        title={
          gpsCoords
            ? `GNSS: ${gpsCoords.lat}, ${gpsCoords.lng} (точность ±${gpsAccuracy ?? 5} м)`
            : 'Ожидание сигнала спутников GNSS'
        }
      >
        <Satellite
          className={cn(
            'size-3.5 shrink-0',
            gpsCoords ? 'text-primary' : 'text-muted-foreground/70'
          )}
        />
        <span className="hidden md:inline text-muted-foreground">GNSS</span>
        <span className="text-foreground font-semibold">
          ±{gpsAccuracy ?? 5}м
        </span>
      </div>

      <div className="h-4 w-px bg-border hidden sm:block shrink-0" />

      {/* Battery Telemetry */}
      <div
        className="flex items-center gap-1 font-mono text-[11px] tabular-nums shrink-0"
        title={`Заряд устройства: ${batteryLevel}%${isCharging ? ' (Зарядка)' : ''}`}
      >
        {isCharging ? (
          <BatteryCharging className="size-3.5 text-emerald-500 shrink-0" />
        ) : (
          <Battery
            className={cn(
              'size-3.5 shrink-0',
              batteryLevel > 40
                ? 'text-emerald-500'
                : batteryLevel > 15
                ? 'text-amber-500'
                : 'text-destructive'
            )}
          />
        )}
        <span
          className={cn(
            'font-semibold',
            batteryLevel <= 15 ? 'text-destructive font-bold' : 'text-foreground'
          )}
        >
          {batteryLevel}%
        </span>
      </div>
    </div>
  );
}
