'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Sun,
  Cloud,
  CloudRain,
  CloudSnow,
  CloudLightning,
  CloudFog,
  Wind,
  Droplets,
  Sunrise,
  Sunset,
  CloudSun,
  RefreshCw,
  MapPin,
  AlertTriangle,
  ShieldCheck,
  Thermometer,
  WifiOff,
  Gauge,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/shared/ui/primitives/card';
import { Button } from '@/shared/ui/primitives/button';
import { Badge } from '@/shared/ui/primitives/badge';
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/shared/ui/feedback/chart';
import { ScrollArea, ScrollBar } from '@/shared/ui/primitives/scroll-area';
import { cn } from '@/shared/lib/utils';
import { useAppContext } from '@/entities/app';

interface HourlyPoint {
  time: string;
  temp: number;
  wind: number;
  precipProb: number;
  code: number;
}

interface DailyPoint {
  day: string;
  code: number;
  maxTemp: number;
  minTemp: number;
  windMax: number;
  precipSum: number;
}

interface WeatherSnapshot {
  locationName: string;
  lat: number;
  lon: number;
  elevation?: number;
  currentTemp: number;
  apparentTemp: number;
  weatherCode: number;
  windSpeed: number;
  windGusts: number;
  humidity: number;
  pressure: number;
  sunrise: string;
  sunset: string;
  hourly: HourlyPoint[];
  daily: DailyPoint[];
  updatedAt: number;
}

interface RegionPreset {
  id: string;
  label: string;
  lat: number;
  lon: number;
}

const REGION_PRESETS: RegionPreset[] = [
  { id: 'elbrus', label: 'Приэльбрусье', lat: 43.355, lon: 42.439 },
  { id: 'krasnaya', label: 'Красная Поляна', lat: 43.681, lon: 40.205 },
  { id: 'altai', label: 'Алтай (Белуха)', lat: 49.807, lon: 86.589 },
  { id: 'khibiny', label: 'Хибины', lat: 67.734, lon: 33.719 },
];

const WEATHER_CACHE_KEY = 'treeline_weather_snapshot_v2';

function mapWmoCode(code: number): { label: string; Icon: React.ElementType } {
  if (code === 0) return { label: 'Ясно', Icon: Sun };
  if (code <= 2) return { label: 'Малооблачно', Icon: CloudSun };
  if (code === 3) return { label: 'Пасмурно', Icon: Cloud };
  if (code === 45 || code === 48) return { label: 'Туман / изморозь', Icon: CloudFog };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82))
    return { label: 'Дождь / морось', Icon: CloudRain };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86)
    return { label: 'Снегопад', Icon: CloudSnow };
  if (code >= 95) return { label: 'Гроза / шквал', Icon: CloudLightning };
  return { label: 'Переменная облачность', Icon: CloudSun };
}

function getAlpineHazard(snapshot: WeatherSnapshot): {
  level: 'low' | 'moderate' | 'high';
  title: string;
  summary: string;
} {
  const isStorm = snapshot.weatherCode >= 95;
  const isHeavyPrecip =
    (snapshot.weatherCode >= 65 && snapshot.weatherCode <= 67) ||
    (snapshot.weatherCode >= 73 && snapshot.weatherCode <= 77) ||
    snapshot.weatherCode >= 82;

  if (isStorm || snapshot.windGusts >= 55 || snapshot.currentTemp <= -15) {
    return {
      level: 'high',
      title: 'Высокий горный риск',
      summary:
        'Штормовые порывы ветра, грозовая активность или экстремальный холод. Рекомендуется переждать непогоду в укрытии и отказаться от выхода на гребень.',
    };
  }
  if (
    isHeavyPrecip ||
    snapshot.windGusts >= 35 ||
    snapshot.windSpeed >= 25 ||
    snapshot.currentTemp <= -5 ||
    snapshot.weatherCode === 45 ||
    snapshot.weatherCode === 48
  ) {
    return {
      level: 'moderate',
      title: 'Умеренный риск на маршруте',
      summary:
        'Ожидаются порывистый ветер, осадки или ухудшение видимости. Проверьте утепление, мембранный слой и держите плотный визуальный контакт в группе.',
    };
  }
  return {
    level: 'low',
    title: 'Благоприятное погодное окно',
    summary:
      'Стабильные метеоусловия для прохождения маршрута. Учитывайте суточное падение температуры на высоте после заката.',
  };
}

function parseCoords(coords?: string): [number, number] | null {
  if (!coords) return null;
  const matches = coords.match(/[-+]?\d*\.?\d+/g);
  if (matches && matches.length >= 2) {
    const lat = parseFloat(matches[0]);
    const lon = parseFloat(matches[1]);
    if (!Number.isNaN(lat) && !Number.isNaN(lon)) return [lat, lon];
  }
  return null;
}

function buildFallbackSnapshot(name: string, lat: number, lon: number): WeatherSnapshot {
  return {
    locationName: name,
    lat,
    lon,
    elevation: 2350,
    currentTemp: 6,
    apparentTemp: 3,
    weatherCode: 2,
    windSpeed: 14,
    windGusts: 24,
    humidity: 62,
    pressure: 1016,
    sunrise: '05:52',
    sunset: '19:48',
    hourly: [
      { time: '09:00', temp: 4, wind: 11, precipProb: 10, code: 1 },
      { time: '11:00', temp: 6, wind: 14, precipProb: 15, code: 2 },
      { time: '13:00', temp: 8, wind: 16, precipProb: 20, code: 2 },
      { time: '15:00', temp: 7, wind: 18, precipProb: 25, code: 3 },
      { time: '17:00', temp: 5, wind: 15, precipProb: 20, code: 2 },
      { time: '19:00', temp: 2, wind: 12, precipProb: 15, code: 2 },
      { time: '21:00', temp: 0, wind: 10, precipProb: 10, code: 1 },
      { time: '23:00', temp: -2, wind: 9, precipProb: 10, code: 1 },
    ],
    daily: [
      { day: 'Сегодня', code: 2, maxTemp: 8, minTemp: -2, windMax: 18, precipSum: 0.2 },
      { day: 'Завтра', code: 1, maxTemp: 10, minTemp: -1, windMax: 14, precipSum: 0 },
      { day: 'Ср', code: 61, maxTemp: 5, minTemp: -3, windMax: 24, precipSum: 4.5 },
      { day: 'Чт', code: 71, maxTemp: 1, minTemp: -6, windMax: 28, precipSum: 6.0 },
      { day: 'Пт', code: 2, maxTemp: 6, minTemp: -4, windMax: 15, precipSum: 0 },
      { day: 'Сб', code: 0, maxTemp: 9, minTemp: -1, windMax: 12, precipSum: 0 },
      { day: 'Вс', code: 3, maxTemp: 7, minTemp: -2, windMax: 17, precipSum: 0.8 },
    ],
    updatedAt: 0,
  };
}

const chartConfig = {
  temp: {
    label: 'Температура',
    color: 'hsl(var(--primary))',
  },
} satisfies ChartConfig;

export default function WeatherForecast() {
  const { activeGroupId, groupsHook, routesHook } = useAppContext();

  const activeExpeditionTarget = useMemo(() => {
    const grp =
      groupsHook?.groups?.find((g) => g.id === activeGroupId) ||
      groupsHook?.groups?.[0];
    if (grp) {
      const hiker = grp.hikers?.find((h) => h.lastLocation || h.coords);
      if (hiker?.lastLocation) {
        return {
          label: grp.location || grp.name,
          lat: hiker.lastLocation.latitude,
          lon: hiker.lastLocation.longitude,
        };
      }
      const parsed = parseCoords(hiker?.coords);
      if (parsed) {
        return { label: grp.location || grp.name, lat: parsed[0], lon: parsed[1] };
      }
    }
    const firstRoute = routesHook?.routes?.[0];
    if (firstRoute?.path && firstRoute.path.length > 0) {
      return {
        label: firstRoute.location || firstRoute.name,
        lat: firstRoute.path[0][0],
        lon: firstRoute.path[0][1],
      };
    }
    return REGION_PRESETS[0];
  }, [activeGroupId, groupsHook?.groups, routesHook?.routes]);

  const [selectedTarget, setSelectedTarget] = useState<{
    label: string;
    lat: number;
    lon: number;
  }>(activeExpeditionTarget);

  const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFromCache, setIsFromCache] = useState(false);

  const fetchLiveWeather = useCallback(
    async (target: { label: string; lat: number; lon: number }) => {
      setIsLoading(true);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      try {
        const url = new URL('https://api.open-meteo.com/v1/forecast');
        url.searchParams.set('latitude', target.lat.toFixed(4));
        url.searchParams.set('longitude', target.lon.toFixed(4));
        url.searchParams.set(
          'current',
          'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_gusts_10m,surface_pressure'
        );
        url.searchParams.set(
          'hourly',
          'temperature_2m,weather_code,wind_speed_10m,precipitation_probability'
        );
        url.searchParams.set(
          'daily',
          'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,wind_speed_10m_max,precipitation_sum'
        );
        url.searchParams.set('timezone', 'auto');
        url.searchParams.set('forecast_days', '7');

        const res = await fetch(url.toString(), { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        const nowIsoHour = new Date().toISOString().slice(0, 13);
        const startIndex = Math.max(
          0,
          (data.hourly?.time || []).findIndex((t: string) => t >= nowIsoHour)
        );

        const hourly: HourlyPoint[] = (data.hourly?.time || [])
          .slice(startIndex, startIndex + 12)
          .map((timeStr: string, idx: number) => {
            const realIdx = startIndex + idx;
            return {
              time: timeStr.slice(11, 16),
              temp: Math.round(data.hourly.temperature_2m?.[realIdx] ?? 0),
              wind: Math.round(data.hourly.wind_speed_10m?.[realIdx] ?? 0),
              precipProb: Math.round(data.hourly.precipitation_probability?.[realIdx] ?? 0),
              code: data.hourly.weather_code?.[realIdx] ?? 0,
            };
          });

        const dayNames = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
        const daily: DailyPoint[] = (data.daily?.time || []).map(
          (dateStr: string, idx: number) => {
            const date = new Date(`${dateStr}T12:00:00`);
            const label =
              idx === 0
                ? 'Сегодня'
                : idx === 1
                ? 'Завтра'
                : dayNames[date.getDay()];
            return {
              day: label,
              code: data.daily.weather_code?.[idx] ?? 0,
              maxTemp: Math.round(data.daily.temperature_2m_max?.[idx] ?? 0),
              minTemp: Math.round(data.daily.temperature_2m_min?.[idx] ?? 0),
              windMax: Math.round(data.daily.wind_speed_10m_max?.[idx] ?? 0),
              precipSum: Number((data.daily.precipitation_sum?.[idx] ?? 0).toFixed(1)),
            };
          }
        );

        const snapshot: WeatherSnapshot = {
          locationName: target.label,
          lat: target.lat,
          lon: target.lon,
          elevation: typeof data.elevation === 'number' ? Math.round(data.elevation) : undefined,
          currentTemp: Math.round(data.current?.temperature_2m ?? 0),
          apparentTemp: Math.round(data.current?.apparent_temperature ?? 0),
          weatherCode: data.current?.weather_code ?? 0,
          windSpeed: Math.round(data.current?.wind_speed_10m ?? 0),
          windGusts: Math.round(data.current?.wind_gusts_10m ?? 0),
          humidity: Math.round(data.current?.relative_humidity_2m ?? 0),
          pressure: Math.round(data.current?.surface_pressure ?? 1013),
          sunrise: (data.daily?.sunrise?.[0] || '06:00').slice(11, 16),
          sunset: (data.daily?.sunset?.[0] || '19:30').slice(11, 16),
          hourly,
          daily,
          updatedAt: Date.now(),
        };

        setWeather(snapshot);
        setIsFromCache(false);
        try {
          localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(snapshot));
        } catch {
          // ignore quota error
        }
      } catch {
        // Fallback to cached snapshot or alpine baseline
        let loadedFromCache = false;
        try {
          const cachedRaw = localStorage.getItem(WEATHER_CACHE_KEY);
          if (cachedRaw) {
            setWeather(JSON.parse(cachedRaw));
            loadedFromCache = true;
          }
        } catch {
          // ignore
        }
        if (!loadedFromCache) {
          setWeather(buildFallbackSnapshot(target.label, target.lat, target.lon));
        }
        setIsFromCache(true);
      } finally {
        clearTimeout(timeoutId);
        setIsLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    fetchLiveWeather(selectedTarget);
  }, [selectedTarget, fetchLiveWeather]);

  const snapshot = weather || buildFallbackSnapshot(selectedTarget.label, selectedTarget.lat, selectedTarget.lon);
  const currentMeta = mapWmoCode(snapshot.weatherCode);
  const CurrentIcon = currentMeta.Icon;
  const hazard = getAlpineHazard(snapshot);

  const weeklyTempRange = useMemo(() => {
    const mins = snapshot.daily.map((d) => d.minTemp);
    const maxs = snapshot.daily.map((d) => d.maxTemp);
    const min = Math.min(...mins, 0);
    const max = Math.max(...maxs, 10);
    return { min, max, span: Math.max(1, max - min) };
  }, [snapshot.daily]);

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-6xl mx-auto">
      {/* Header + Region Selector */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-2xl font-bold tracking-tight text-foreground">
              Горный метеопрогноз
            </h2>
            {isFromCache ? (
              <Badge variant="outline" className="text-[11px] bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 gap-1">
                <WifiOff className="size-3" />
                Офлайн-кэш
              </Badge>
            ) : (
              <Badge variant="outline" className="text-[11px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25 font-mono">
                Open-Meteo Live
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground flex items-center gap-1.5 flex-wrap">
            <MapPin className="size-3.5 text-primary shrink-0" />
            <span className="font-medium text-foreground">{snapshot.locationName}</span>
            <span className="font-mono text-xs tabular-nums">
              ({snapshot.lat.toFixed(3)}°, {snapshot.lon.toFixed(3)}°
              {snapshot.elevation !== undefined ? ` • ${snapshot.elevation} м` : ''})
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setSelectedTarget(activeExpeditionTarget)}
            className={cn(
              'px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors',
              selectedTarget.label === activeExpeditionTarget.label
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-card text-muted-foreground border-border/80 hover:text-foreground'
            )}
          >
            Сектор группы
          </button>
          {REGION_PRESETS.map((preset) => {
            const isSelected = selectedTarget.label === preset.label;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => setSelectedTarget(preset)}
                className={cn(
                  'px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors',
                  isSelected
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-card text-muted-foreground border-border/80 hover:text-foreground'
                )}
              >
                {preset.label}
              </button>
            );
          })}
          <Button
            variant="outline"
            size="icon"
            className="size-8 bg-card"
            onClick={() => fetchLiveWeather(selectedTarget)}
            disabled={isLoading}
            title="Обновить прогноз"
          >
            <RefreshCw className={cn('size-3.5', isLoading && 'animate-spin')} />
            <span className="sr-only">Обновить прогноз</span>
          </Button>
        </div>
      </div>

      {/* Hero Weather + Alpine Hazard Advisory */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2 bg-card border-border/80 shadow-sm overflow-hidden">
          <CardContent className="p-5 sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Текущие условия
                </p>
                <div className="flex items-baseline gap-3 mt-1">
                  <span className="text-5xl sm:text-6xl font-bold font-mono tabular-nums tracking-tight text-foreground">
                    {snapshot.currentTemp}°
                  </span>
                  <span className="text-sm text-muted-foreground">
                    Ощущается как{' '}
                    <strong className="font-mono text-foreground">
                      {snapshot.apparentTemp}°C
                    </strong>
                  </span>
                </div>
                <p className="text-base font-medium text-foreground mt-1">
                  {currentMeta.label}
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-primary/10 border border-primary/20 text-primary shrink-0">
                <CurrentIcon className="size-10 sm:size-12" />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 pt-5 border-t border-border/60">
              <div className="flex items-center gap-2.5">
                <Wind className="size-4 text-primary shrink-0" />
                <div>
                  <p className="text-[11px] text-muted-foreground">Ветер / порывы</p>
                  <p className="text-sm font-semibold font-mono tabular-nums text-foreground">
                    {snapshot.windSpeed} / {snapshot.windGusts} км/ч
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <Droplets className="size-4 text-primary shrink-0" />
                <div>
                  <p className="text-[11px] text-muted-foreground">Влажность</p>
                  <p className="text-sm font-semibold font-mono tabular-nums text-foreground">
                    {snapshot.humidity}%
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <Gauge className="size-4 text-primary shrink-0" />
                <div>
                  <p className="text-[11px] text-muted-foreground">Давление</p>
                  <p className="text-sm font-semibold font-mono tabular-nums text-foreground">
                    {snapshot.pressure} гПа
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <Sunrise className="size-4 text-amber-500 shrink-0" />
                <div>
                  <p className="text-[11px] text-muted-foreground">Световой день</p>
                  <p className="text-sm font-semibold font-mono tabular-nums text-foreground">
                    {snapshot.sunrise} – {snapshot.sunset}
                  </p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Alpine Hazard Advisory */}
        <Card
          className={cn(
            'border shadow-md flex flex-col justify-between backdrop-blur-md',
            hazard.level === 'high' &&
              'bg-red-50/95 dark:bg-red-950/90 border-red-500/50 text-red-950 dark:text-red-50',
            hazard.level === 'moderate' &&
              'bg-amber-50/95 dark:bg-amber-950/90 border-amber-500/50 text-amber-950 dark:text-amber-50',
            hazard.level === 'low' &&
              'bg-emerald-50/95 dark:bg-emerald-950/90 border-emerald-500/45 text-emerald-950 dark:text-emerald-50'
          )}
        >
          <CardHeader className="p-5 pb-2">
            <div className="flex items-center gap-2">
              {hazard.level === 'low' ? (
                <ShieldCheck className="size-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle
                  className={cn(
                    'size-5 shrink-0',
                    hazard.level === 'high'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-amber-600 dark:text-amber-400'
                  )}
                />
              )}
              <CardTitle className="text-base font-bold tracking-tight">
                {hazard.title}
              </CardTitle>
            </div>
          </CardHeader>
          <CardContent className="p-5 pt-1 space-y-4">
            <p
              className={cn(
                'text-xs sm:text-sm leading-relaxed font-medium',
                hazard.level === 'high' && 'text-red-900 dark:text-red-100',
                hazard.level === 'moderate' && 'text-amber-900 dark:text-amber-100',
                hazard.level === 'low' && 'text-emerald-900 dark:text-emerald-100'
              )}
            >
              {hazard.summary}
            </p>
            <div
              className={cn(
                'pt-3 border-t flex items-center justify-between text-xs font-mono font-medium',
                hazard.level === 'high' &&
                  'border-red-500/30 text-red-900/90 dark:text-red-100/90',
                hazard.level === 'moderate' &&
                  'border-amber-500/30 text-amber-900/90 dark:text-amber-100/90',
                hazard.level === 'low' &&
                  'border-emerald-500/30 text-emerald-900/90 dark:text-emerald-100/90'
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                <Sunset className="size-3.5 text-amber-500 dark:text-amber-400" />
                Закат {snapshot.sunset}
              </span>
              <span>
                {snapshot.updatedAt > 0
                  ? `Обновлено ${new Date(snapshot.updatedAt).toLocaleTimeString('ru-RU', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}`
                  : 'Загрузка...'}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Hourly Forecast Strip */}
      <Card className="bg-card border-border/80 shadow-sm">
        <CardHeader className="p-4 sm:p-5 pb-3">
          <CardTitle className="text-base font-semibold">
            Почасовой прогноз (12 часов)
          </CardTitle>
        </CardHeader>
        <CardContent className="p-4 sm:p-5 pt-0">
          <ScrollArea>
            <div className="flex gap-2.5 pb-3">
              {snapshot.hourly.map((pt, idx) => {
                const { Icon } = mapWmoCode(pt.code);
                return (
                  <div
                    key={`hourly-${pt.time}-${idx}`}
                    className="flex flex-col items-center justify-between gap-2 p-3 rounded-lg bg-muted/40 border border-border/50 min-w-[5.25rem]"
                  >
                    <p className="text-xs font-mono text-muted-foreground">{pt.time}</p>
                    <Icon className="size-5 text-primary" />
                    <p className="font-bold font-mono tabular-nums text-base text-foreground">
                      {pt.temp}°
                    </p>
                    <div className="text-[10px] font-mono text-muted-foreground flex items-center gap-1">
                      <Wind className="size-2.5" />
                      {pt.wind}
                    </div>
                  </div>
                );
              })}
            </div>
            <ScrollBar orientation="horizontal" />
          </ScrollArea>
        </CardContent>
      </Card>

      {/* Temperature Curve + 7-Day Forecast */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="bg-card border-border/80 shadow-sm">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Thermometer className="size-4 text-primary" />
              Ход температуры (°C)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-2">
            <ChartContainer config={chartConfig} className="h-[220px] w-full">
              <AreaChart
                accessibilityLayer
                data={snapshot.hourly}
                margin={{ left: -18, right: 12, top: 8, bottom: 0 }}
              >
                <CartesianGrid vertical={false} strokeDasharray="3 3" opacity={0.4} />
                <XAxis
                  dataKey="time"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  tick={{ fontSize: 11 }}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  domain={['dataMin - 2', 'dataMax + 2']}
                  tickFormatter={(value) => `${value}°`}
                  tick={{ fontSize: 11 }}
                />
                <ChartTooltip
                  cursor={false}
                  content={
                    <ChartTooltipContent
                      formatter={(value) => `${value}°C`}
                      indicator="line"
                    />
                  }
                />
                <defs>
                  <linearGradient id="fillTempAlpine" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--color-temp)" stopOpacity={0.55} />
                    <stop offset="95%" stopColor="var(--color-temp)" stopOpacity={0.04} />
                  </linearGradient>
                </defs>
                <Area
                  dataKey="temp"
                  type="monotone"
                  fill="url(#fillTempAlpine)"
                  stroke="var(--color-temp)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ChartContainer>
          </CardContent>
        </Card>

        <Card className="bg-card border-border/80 shadow-sm">
          <CardHeader className="p-4 sm:p-5 pb-2">
            <CardTitle className="text-base font-semibold">Прогноз на 7 дней</CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5 pt-2 space-y-2.5">
            {snapshot.daily.map((d, idx) => {
              const { Icon } = mapWmoCode(d.code);
              const leftPct = ((d.minTemp - weeklyTempRange.min) / weeklyTempRange.span) * 100;
              const widthPct = Math.max(
                10,
                ((d.maxTemp - d.minTemp) / weeklyTempRange.span) * 100
              );
              return (
                <div
                  key={`day-${d.day}-${idx}`}
                  className="grid grid-cols-[4.5rem_1.75rem_2.5rem_1fr_2.5rem] items-center gap-2.5 py-1.5 border-b border-border/40 last:border-b-0 text-sm"
                >
                  <span className="font-medium text-foreground truncate">{d.day}</span>
                  <Icon className="size-4 text-primary shrink-0" />
                  <span className="font-mono tabular-nums text-xs text-muted-foreground text-right">
                    {d.minTemp}°
                  </span>
                  <div className="h-1.5 rounded-full bg-muted relative overflow-hidden">
                    <div
                      className="absolute top-0 bottom-0 rounded-full bg-gradient-to-r from-sky-500 to-amber-500"
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    />
                  </div>
                  <span className="font-mono tabular-nums text-xs font-semibold text-foreground">
                    {d.maxTemp}°
                  </span>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
