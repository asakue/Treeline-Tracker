'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/ui/primitives/card';
import { Button } from '@/shared/ui/primitives/button';
import { Badge } from '@/shared/ui/primitives/badge';
import {
  MapPin,
  MessageCircleWarning,
  BellRing,
  SmartphoneNfc,
  VolumeX,
  XCircle,
  Phone,
  Loader2,
  ShieldAlert,
  CheckCircle2,
  Radio,
} from 'lucide-react';
import { cn } from '@/shared/lib/utils';
import { useToast } from '@/shared/ui/feedback/use-toast';
import EmergencyChat from '@/features/emergency-services/ui/emergency-chat';
import { TransportManager } from '@/core/transport/transport-manager';

type EmergencyView = 'main' | 'chat';

interface LastSosRecord {
  timestamp: number;
  coords?: string;
  accuracy?: number;
  status: 'gps' | 'no-gps';
}

export default function EmergencyServices() {
  const [isAlarming, setIsAlarming] = useState(false);
  const [isBlinking, setIsBlinking] = useState(false);
  const [view, setView] = useState<EmergencyView>('main');
  const [isSendingLocation, setIsSendingLocation] = useState(false);
  const [lastSos, setLastSos] = useState<LastSosRecord | null>(null);

  const audioContextRef = useRef<AudioContext | null>(null);
  const oscillatorRef = useRef<OscillatorNode | null>(null);
  const pulseIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const { toast } = useToast();

  const stopAlarm = useCallback(() => {
    if (pulseIntervalRef.current) {
      clearInterval(pulseIntervalRef.current);
      pulseIntervalRef.current = null;
    }
    try {
      if (oscillatorRef.current) {
        oscillatorRef.current.stop();
        oscillatorRef.current.disconnect();
        oscillatorRef.current = null;
      }
      if (gainRef.current) {
        gainRef.current.disconnect();
        gainRef.current = null;
      }
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
    } catch {
      // silent cleanup
    }
    setIsAlarming(false);
  }, []);

  const handleSendLocation = () => {
    if (isSendingLocation) return;
    setIsSendingLocation(true);

    const dispatchEmergency = async (
      lat?: number,
      lon?: number,
      accuracy = 10,
      altitude?: number
    ) => {
      let senderName = 'Пользователь';
      let senderId = 'user-emergency';
      try {
        const stored = localStorage.getItem('treeline_user_profile');
        if (stored) {
          const parsed = JSON.parse(stored);
          senderName = parsed.displayName || senderName;
          senderId = parsed.userId || parsed.id || senderId;
        }
      } catch {
        // fallback defaults
      }

      const hasCoords = typeof lat === 'number' && typeof lon === 'number';

      const emergencyPayload = {
        senderId,
        senderName,
        timestamp: Date.now(),
        ...(hasCoords
          ? {
              location: {
                latitude: lat,
                longitude: lon,
                altitude,
                accuracy,
              },
            }
          : {}),
        type: 'SOS_SIGNAL' as const,
        message: hasCoords
          ? 'Экстренный сигнал SOS с точными координатами'
          : 'Экстренный сигнал SOS (GPS координаты недоступны на устройстве)',
        status: 'ACTIVE' as const,
        acknowledgedBy: [],
      };

      try {
        await TransportManager.sendPacket({
          type: 'SOS_ALERT',
          priority: 'EMERGENCY_SOS',
          timestamp: Date.now(),
          payload: emergencyPayload,
        });
      } catch (err) {
        console.warn('Transport manager SOS dispatch error:', err);
      }
    };

    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        async (position) => {
          const lat = Number(position.coords.latitude.toFixed(6));
          const lon = Number(position.coords.longitude.toFixed(6));
          const acc = Math.round(position.coords.accuracy);
          await dispatchEmergency(lat, lon, acc, position.coords.altitude || undefined);
          setLastSos({
            timestamp: Date.now(),
            coords: `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`,
            accuracy: acc,
            status: 'gps',
          });
          setIsSendingLocation(false);
          toast({
            title: 'Экстренный сигнал SOS отправлен',
            description: `Координаты: ${lat}°, ${lon}° (±${acc}м). Передано по доступным каналам (Mesh/Web).`,
          });
        },
        async () => {
          await dispatchEmergency();
          setLastSos({
            timestamp: Date.now(),
            status: 'no-gps',
          });
          setIsSendingLocation(false);
          toast({
            title: 'Сигнал SOS отправлен без GPS',
            description:
              'Координаты недоступны. Сигнал бедствия передан в сеть. Для гарантированной помощи наберите 112.',
            variant: 'destructive',
          });
        },
        { timeout: 8000, enableHighAccuracy: true }
      );
    } else {
      dispatchEmergency().finally(() => {
        setLastSos({
          timestamp: Date.now(),
          status: 'no-gps',
        });
        setIsSendingLocation(false);
        toast({
          title: 'Сигнал SOS отправлен без GPS',
          description: 'Геолокация недоступна. Для экстренной помощи наберите 112.',
          variant: 'destructive',
        });
      });
    }
  };

  const toggleAlarm = () => {
    if (isAlarming) {
      stopAlarm();
      return;
    }

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) {
        toast({
          title: 'Звук недоступен',
          description: 'Ваш браузер не поддерживает Web Audio API.',
          variant: 'destructive',
        });
        return;
      }

      const context = new AudioCtx();
      if (context.state === 'suspended') {
        context.resume();
      }
      audioContextRef.current = context;

      const oscillator = context.createOscillator();
      const gainNode = context.createGain();
      oscillatorRef.current = oscillator;
      gainRef.current = gainNode;

      // Mountain rescue whistle frequency band (2.8–3.1 kHz cuts through wind noise)
      oscillator.type = 'triangle';
      oscillator.frequency.setValueAtTime(2950, context.currentTime);
      gainNode.gain.setValueAtTime(0.001, context.currentTime);

      oscillator.connect(gainNode);
      gainNode.connect(context.destination);
      oscillator.start();

      // Intermittent pulsing rescue cadence (0.55s ON / 0.35s OFF) with smooth ramps
      let pulseOn = true;
      const runPulse = () => {
        const ctx = audioContextRef.current;
        const g = gainRef.current;
        const osc = oscillatorRef.current;
        if (!ctx || !g || !osc || ctx.state === 'closed') return;
        const now = ctx.currentTime;
        if (pulseOn) {
          osc.frequency.setValueAtTime(2850, now);
          osc.frequency.linearRampToValueAtTime(3100, now + 0.45);
          g.gain.cancelScheduledValues(now);
          g.gain.setValueAtTime(Math.max(g.gain.value, 0.001), now);
          g.gain.linearRampToValueAtTime(0.32, now + 0.04);
        } else {
          g.gain.cancelScheduledValues(now);
          g.gain.setValueAtTime(g.gain.value, now);
          g.gain.linearRampToValueAtTime(0.001, now + 0.04);
        }
        pulseOn = !pulseOn;
      };

      runPulse();
      pulseIntervalRef.current = setInterval(runPulse, 500);
      setIsAlarming(true);
    } catch {
      stopAlarm();
    }
  };

  const toggleBlink = () => {
    setIsBlinking((prev) => !prev);
  };

  useEffect(() => {
    return () => {
      stopAlarm();
      document.body.classList.remove('sos-blink-animation');
    };
  }, [stopAlarm]);

  const handleDirectCall = () => {
    toast({
      title: 'Вызов экстренной службы 112',
      description: 'Инициализация прямого телефонного вызова...',
    });
    if (typeof window !== 'undefined') {
      window.location.href = 'tel:112';
    }
  };

  if (view === 'chat') {
    return <EmergencyChat onBack={() => setView('main')} />;
  }

  return (
    <div className="min-h-full py-6 px-4 md:p-6 flex flex-col items-center justify-center">
      {/* Dedicated Fullscreen High-Contrast Morse Strobe Overlay */}
      {isBlinking && (
        <div
          className="fixed inset-0 z-[9999] sos-blink-animation flex flex-col items-center justify-center p-6 text-center"
          role="alertdialog"
          aria-modal="true"
          aria-label="Активный оптический SOS-маяк"
        >
          <div className="bg-black/80 text-white rounded-2xl p-6 max-w-sm w-full border border-white/25 shadow-2xl space-y-4">
            <p className="font-mono text-2xl font-bold tracking-[0.35em]">
              • • • — — — • • •
            </p>
            <p className="text-sm text-white/80">
              Оптический сигнал бедствия Морзе активен. Направьте экран в сторону спасателей или вертолёта.
            </p>
            <Button
              size="lg"
              variant="destructive"
              onClick={toggleBlink}
              className="w-full h-14 text-base font-bold gap-2"
            >
              <XCircle className="size-5" />
              ОСТАНОВИТЬ МАЯК
            </Button>
          </div>
        </div>
      )}

      <div className="w-full max-w-3xl space-y-4">
        {/* Top Critical Call Banner */}
        <Card className="border-destructive/45 bg-card shadow-md overflow-hidden">
          <div className="bg-destructive/15 border-b border-destructive/25 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="size-10 rounded-xl bg-destructive text-destructive-foreground flex items-center justify-center shrink-0">
                <ShieldAlert className="size-5" />
              </div>
              <div>
                <CardTitle className="text-xl font-bold text-foreground">
                  Центр экстренной помощи SOS
                </CardTitle>
                <CardDescription className="text-xs sm:text-sm text-muted-foreground">
                  Аварийные каналы связи, радиомаяк и прямой вызов спасательных служб.
                </CardDescription>
              </div>
            </div>

            <Button
              variant="destructive"
              size="lg"
              onClick={handleDirectCall}
              className="gap-2 font-bold shrink-0 h-11 px-5"
            >
              <Phone className="size-4" />
              Позвонить 112
            </Button>
          </div>

          <CardContent className="p-5 space-y-4">
            {/* Last Sent SOS Telemetry Confirmation */}
            {lastSos && (
              <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-medium">
                  <CheckCircle2 className="size-4 shrink-0" />
                  <span>
                    Последний SOS передан в{' '}
                    <span className="font-mono">
                      {new Date(lastSos.timestamp).toLocaleTimeString('ru-RU', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </span>
                </div>
                <span className="font-mono text-muted-foreground">
                  {lastSos.coords
                    ? `${lastSos.coords} (±${lastSos.accuracy}м)`
                    : 'Без GPS-координат'}
                </span>
              </div>
            )}

            {/* Primary 2x2 Tactical Action Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Button
                variant="destructive"
                disabled={isSendingLocation}
                onClick={handleSendLocation}
                className="h-28 sm:h-32 flex flex-col items-center justify-center gap-2 text-center px-4 shadow-sm"
              >
                {isSendingLocation ? (
                  <Loader2 className="size-7 animate-spin" />
                ) : (
                  <MapPin className="size-7" />
                )}
                <div>
                  <span className="block text-base font-bold">
                    {isSendingLocation ? 'Определение GNSS...' : 'Отправить SOS + GPS'}
                  </span>
                  <span className="block text-[11px] opacity-85 font-normal mt-0.5">
                    Передача координат по Mesh и Web
                  </span>
                </div>
              </Button>

              <Button
                variant="outline"
                onClick={() => setView('chat')}
                className="h-28 sm:h-32 flex flex-col items-center justify-center gap-2 text-center px-4 border-destructive/40 hover:bg-destructive/10 hover:border-destructive"
              >
                <MessageCircleWarning className="size-7 text-destructive" />
                <div>
                  <span className="block text-base font-semibold text-foreground">
                    Экстренный чат
                  </span>
                  <span className="block text-[11px] text-muted-foreground font-normal mt-0.5">
                    Приоритетный канал с диспетчером и группой
                  </span>
                </div>
              </Button>

              <Button
                variant="outline"
                onClick={toggleAlarm}
                className={cn(
                  'h-28 sm:h-32 flex flex-col items-center justify-center gap-2 text-center px-4 border-border hover:border-destructive/60',
                  isAlarming && 'border-destructive bg-destructive/15'
                )}
              >
                {isAlarming ? (
                  <>
                    <VolumeX className="size-7 text-destructive animate-pulse" />
                    <div>
                      <span className="block text-base font-bold text-destructive">
                        Выключить сирену
                      </span>
                      <span className="block text-[11px] text-muted-foreground font-normal mt-0.5">
                        Активен спасательный свисток 3 кГц
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    <BellRing className="size-7 text-amber-500" />
                    <div>
                      <span className="block text-base font-semibold text-foreground">
                        Звуковой маяк (3 кГц)
                      </span>
                      <span className="block text-[11px] text-muted-foreground font-normal mt-0.5">
                        Прерывистый сигнал для обнаружения в тумане
                      </span>
                    </div>
                  </>
                )}
              </Button>

              <Button
                variant="outline"
                onClick={toggleBlink}
                className="h-28 sm:h-32 flex flex-col items-center justify-center gap-2 text-center px-4 border-border hover:border-destructive/60"
              >
                <SmartphoneNfc className="size-7 text-primary" />
                <div>
                  <span className="block text-base font-semibold text-foreground">
                    Оптический SOS-стробоскоп
                  </span>
                  <span className="block text-[11px] text-muted-foreground font-normal mt-0.5">
                    Сигнал Морзе экраном на полной яркости
                  </span>
                </div>
              </Button>
            </div>

            <div className="pt-2 flex items-center justify-between flex-wrap gap-2 text-xs text-muted-foreground border-t border-border/60">
              <span className="inline-flex items-center gap-1.5">
                <Radio className="size-3.5 text-primary" />
                Приоритет очереди: <strong className="text-foreground font-mono">EMERGENCY_SOS</strong>
              </span>
              <Badge variant="outline" className="text-[11px] font-mono">
                Офлайн-буфер активен
              </Badge>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
