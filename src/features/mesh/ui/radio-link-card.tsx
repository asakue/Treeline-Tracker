'use client';

/**
 * @fileoverview Radio link card: connects a real LoRa radio or the MQTT gateway, and proves it works.
 *
 * Field reality: half of the "mesh does not work" reports are a browser that blocks device access
 * (plain `http://` on a LAN address), a radio that is busy in another app, or no gateway at all. This
 * card shows which path is active, why a connection failed, and lets the operator send one test frame
 * to confirm the link actually transmits.
 */

import { useCallback, useEffect, useState } from 'react';
import { Radio, Cable, Bluetooth, Unplug, Send, TriangleAlert, CircleCheck, Wifi } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/primitives/card';
import { Button } from '@/shared/ui/primitives/button';
import { Badge } from '@/shared/ui/primitives/badge';
import { meshRuntime, type MeshRuntimeState } from '@/infrastructure/mesh/mesh-runtime';
import { RADIO_LABELS, type RadioKind } from '@/infrastructure/mesh/radio-link';
import type { TransportPacket } from '@/core/transport/interfaces';

interface RadioLinkCardProps {
  /** Injectable runtime so the card can be exercised without a browser device. */
  runtime?: typeof meshRuntime;
}

const LINK_LABELS: Record<string, string> = {
  mqtt: 'MQTT-шлюз',
  serial: RADIO_LABELS.serial,
  bluetooth: RADIO_LABELS.bluetooth,
};

export function RadioLinkCard({ runtime = meshRuntime }: RadioLinkCardProps) {
  const [state, setState] = useState<MeshRuntimeState>(() => runtime.getState());
  const [busy, setBusy] = useState<RadioKind | 'mqtt' | 'disconnect' | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setState(runtime.getState());
    return runtime.onStateChange(setState);
  }, [runtime]);

  const connectRadio = useCallback(
    async (kind: RadioKind) => {
      setBusy(kind);
      setTestResult(null);
      try {
        await runtime.connectRadio(kind);
      } finally {
        setBusy(null);
      }
    },
    [runtime]
  );

  const connectGateway = useCallback(async () => {
    setBusy('mqtt');
    setTestResult(null);
    try {
      await runtime.loadTicket();
      await runtime.connect();
    } finally {
      setBusy(null);
    }
  }, [runtime]);

  const disconnect = useCallback(async () => {
    setBusy('disconnect');
    try {
      await runtime.disconnect();
    } finally {
      setBusy(null);
    }
  }, [runtime]);

  const sendTestFrame = useCallback(async () => {
    const now = Date.now();
    const packet: TransportPacket = {
      id: `test-${now.toString(36)}`,
      type: 'CHAT_MESSAGE',
      timestamp: now,
      createdAt: now,
      priority: 'NORMAL',
      payload: { kind: 'link-test', text: 'Проверка канала Treeline', sentAt: new Date(now).toISOString() },
    };
    const result = await runtime.send(packet);
    setTestResult(
      result.success
        ? { ok: true, text: `Кадр передан за ${result.latencyMs ?? 0} мс` }
        : { ok: false, text: result.error ?? 'Кадр не ушёл' }
    );
  }, [runtime]);

  const statusTone = state.connected
    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
    : state.lastError
      ? 'border-destructive/40 bg-destructive/10 text-destructive'
      : 'border-border bg-muted/60 text-muted-foreground';

  const linkLabel = state.link ? LINK_LABELS[state.link] : 'не подключено';

  return (
    <Card className="border-border/70 shadow-sm bg-card" data-testid="radio-link-card">
      <CardHeader className="p-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
              <Radio className="size-5 text-primary shrink-0" aria-hidden />
              Канал связи: рация и шлюз
            </CardTitle>
            <CardDescription className="text-xs sm:text-sm mt-0.5">
              Прямое подключение Meshtastic по USB или Bluetooth — либо общий шлюз через MQTT
            </CardDescription>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-semibold ${statusTone}`}
            role="status"
            aria-live="polite"
          >
            {state.connected ? (
              <CircleCheck className="size-3.5" aria-hidden />
            ) : (
              <TriangleAlert className="size-3.5" aria-hidden />
            )}
            {state.connected ? `Активен: ${linkLabel}` : linkLabel}
          </span>
        </div>
      </CardHeader>

      <CardContent className="p-5 pt-0 space-y-4">
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="rounded-lg border border-border/70 bg-muted/40 p-3">
            <dt className="text-muted-foreground uppercase tracking-wider text-[10px] font-semibold">
              Состояние
            </dt>
            <dd className="mt-1 font-medium text-foreground">{state.status}</dd>
          </div>
          <div className="rounded-lg border border-border/70 bg-muted/40 p-3">
            <dt className="text-muted-foreground uppercase tracking-wider text-[10px] font-semibold">
              Шлюз
            </dt>
            <dd className="mt-1 font-mono text-[11px] break-all text-foreground">
              {state.brokerUrl ?? 'не настроен'}
            </dd>
          </div>
        </dl>

        {state.lastError && (
          <p className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
            <TriangleAlert className="size-3.5 mt-0.5 shrink-0" aria-hidden />
            {state.lastError}
          </p>
        )}

        {testResult && (
          <p
            className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
              testResult.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'border-destructive/40 bg-destructive/10 text-destructive'
            }`}
            role="status"
          >
            {testResult.ok ? (
              <CircleCheck className="size-3.5 mt-0.5 shrink-0" aria-hidden />
            ) : (
              <TriangleAlert className="size-3.5 mt-0.5 shrink-0" aria-hidden />
            )}
            {testResult.text}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            className="text-xs gap-1.5"
            onClick={() => void connectRadio('serial')}
            disabled={!state.radioSupport.serial || busy !== null}
            title={
              state.radioSupport.serial
                ? 'Подключить Meshtastic-рацию по USB'
                : 'Недоступно: нужен Chrome/Edge и HTTPS либо localhost'
            }
          >
            <Cable className="size-3.5" aria-hidden />
            {busy === 'serial' ? 'Подключение…' : 'USB-рация'}
          </Button>

          <Button
            size="sm"
            variant="outline"
            className="text-xs gap-1.5"
            onClick={() => void connectRadio('bluetooth')}
            disabled={!state.radioSupport.bluetooth || busy !== null}
            title={
              state.radioSupport.bluetooth
                ? 'Подключить Meshtastic-рацию по Bluetooth LE'
                : 'Недоступно: нужен Chrome/Edge и HTTPS либо localhost'
            }
          >
            <Bluetooth className="size-3.5" aria-hidden />
            {busy === 'bluetooth' ? 'Подключение…' : 'Bluetooth-рация'}
          </Button>

          <Button
            size="sm"
            variant="outline"
            className="text-xs gap-1.5"
            onClick={() => void connectGateway()}
            disabled={busy !== null}
            title="Подключиться к общему шлюзу через MQTT-over-WebSocket"
          >
            <Wifi className="size-3.5" aria-hidden />
            {busy === 'mqtt' ? 'Подключение…' : 'Шлюз MQTT'}
          </Button>

          <Button
            size="sm"
            variant="outline"
            className="text-xs gap-1.5"
            onClick={() => void sendTestFrame()}
            disabled={!state.connected}
            title="Отправить один тестовый кадр в эфир"
          >
            <Send className="size-3.5" aria-hidden />
            Тест канала
          </Button>

          <Button
            size="sm"
            variant="ghost"
            className="text-xs gap-1.5"
            onClick={() => void disconnect()}
            disabled={!state.link || busy !== null}
          >
            <Unplug className="size-3.5" aria-hidden />
            Отключить
          </Button>
        </div>

        {!state.radioSupport.secureContext && (
          <p className="text-[11px] text-amber-700 dark:text-amber-300">
            Страница открыта не по HTTPS и не через localhost: браузер не даст доступ к USB и
            Bluetooth. Прямое подключение рации начнёт работать на защищённом адресе.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <Badge variant="outline" className="text-[10px] font-normal">
            Браузер: USB {state.radioSupport.serial ? 'есть' : 'нет'} · BLE {state.radioSupport.bluetooth ? 'есть' : 'нет'}
          </Badge>
          <span>Радио должно быть в режиме Meshtastic с той же частотой и каналом, что у группы.</span>
        </div>
      </CardContent>
    </Card>
  );
}
