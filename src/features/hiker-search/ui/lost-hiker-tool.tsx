'use client';

import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';

import {
  suggestSearchAreas,
  type SuggestSearchAreasOutput,
} from '@/features/hiker-search/api/suggest-search-areas-for-lost-hiker';
import { useToast } from '@/shared/ui/feedback/use-toast';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/shared/ui/forms/form';
import { Input } from '@/shared/ui/forms/input';
import { Textarea } from '@/shared/ui/forms/textarea';
import { Button } from '@/shared/ui/primitives/button';
import { Badge } from '@/shared/ui/primitives/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/ui/primitives/card';
import {
  Loader2,
  Map,
  Radar,
  AlertTriangle,
  Crosshair,
  ShieldAlert,
  Sparkles,
  CheckCircle2,
} from 'lucide-react';
import { useAppContext } from '@/entities/app';
import { Rbac } from '@/core/security/rbac-service';
import type { UserRole } from '@/core/domain/types';
import { formatCoordinates } from '@/core/domain/geo';
import { toPosition } from '@/core/domain/member-position';

/** Elbrus area — the demo operating region used when no group has a GPS fix yet. */
const DEFAULT_SEARCH_LATITUDE = 43.355;
const DEFAULT_SEARCH_LONGITUDE = 42.439;

const formSchema = z.object({
  lastKnownLocation: z
    .string()
    .min(1, 'Требуется указать последнее известное местоположение.'),
  weatherConditions: z.string().min(1, 'Требуется указать погодные условия.'),
  plannedRoute: z.string().min(1, 'Требуется указать планируемый маршрут.'),
});

export default function LostHikerTool() {
  const [result, setResult] = useState<SuggestSearchAreasOutput | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [role, setRole] = useState<UserRole>('hiker');
  const { toast } = useToast();
  const { setView, addMapOverlay, activeGroupId, groupsHook, routesHook } = useAppContext();

  useEffect(() => {
    setRole(Rbac.getSession().role);
    return Rbac.subscribe((sess) => setRole(sess.role));
  }, []);

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      lastKnownLocation: '43.3550° с.ш., 42.4390° в.д.',
      weatherConditions: 'Переменная облачность, 4°C, ветер 18 км/ч, понижение видимости к вечеру',
      plannedRoute:
        'Подъём к перевалу по северному хребту с плановым возвращением в базовый лагерь до 18:00.',
    },
  });

  const handlePrefillFromActiveGroup = () => {
    const groups = groupsHook?.groups || [];
    const routes = routesHook?.routes || [];
    const activeGroup = groups.find((g) => g.id === activeGroupId) || groups[0];

    if (!activeGroup) {
      toast({
        title: 'Активная группа не найдена',
        description: 'Создайте группу в разделе «Трекер», чтобы автоматически заполнять данные.',
        variant: 'destructive',
      });
      return;
    }

    const hikerPosition = activeGroup.hikers?.map((h) => toPosition(h)).find((p) => p !== null);
    const coords = formatCoordinates(
      hikerPosition?.latitude ?? DEFAULT_SEARCH_LATITUDE,
      hikerPosition?.longitude ?? DEFAULT_SEARCH_LONGITUDE
    );

    const matchingRoute = routes.find((r) => r.id === activeGroup.routeId);
    const routeDesc = matchingRoute
      ? `Маршрут «${matchingRoute.name}» (${matchingRoute.location}), протяжённость ${matchingRoute.distance}, высота ${matchingRoute.altitude}, сложность: ${matchingRoute.difficulty}.`
      : `Экспедиция «${activeGroup.name}» в районе ${activeGroup.location}, сложность: ${activeGroup.difficulty}.`;

    form.setValue('lastKnownLocation', coords, { shouldValidate: true });
    form.setValue('plannedRoute', routeDesc, { shouldValidate: true });

    toast({
      title: 'Данные заполнены из активной группы',
      description: `Подставлены координаты и маршрут группы «${activeGroup.name}».`,
    });
  };

  async function onSubmit(values: z.infer<typeof formSchema>) {
    if (isLoading) return;
    setIsLoading(true);
    setResult(null);
    try {
      const response = await suggestSearchAreas(values);
      setResult(response);
      import('@/core/transport').then(({ AuditLogger }) => {
        AuditLogger.log(
          'GPS',
          `[ИИ-ПОИСК SAR] Рассчитаны сектора поиска для координаты ${values.lastKnownLocation}. Уверенность: ${response.confidenceLevel}`,
          {
            lastKnownLocation: values.lastKnownLocation,
            confidence: response.confidenceLevel,
          }
        );
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      toast({
        variant: 'destructive',
        title: 'Ошибка расчёта SAR',
        description: msg || 'Не удалось получить расчёт секторов поиска. Попробуйте ещё раз.',
      });
    } finally {
      setIsLoading(false);
    }
  }

  const handleShowOnMap = () => {
    if (result?.searchAreaPolygon && result.searchAreaPolygon.length > 0) {
      addMapOverlay({
        id: `search-area-${Date.now()}`,
        type: 'searchArea',
        polygon: result.searchAreaPolygon as [number, number][],
      });
      setView('map', { centerOn: result.searchAreaPolygon[0] as [number, number] });
      toast({
        title: 'Сектор поиска нанесён на карту',
        description: 'Карта отцентрирована на расчётной зоне операции.',
      });
    }
  };

  const canRunSar = role !== 'hiker';

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-2xl font-bold tracking-tight text-foreground">
              Поисково-спасательный модуль (SAR)
            </h2>
            <Badge
              variant="outline"
              className="text-[11px] font-mono bg-primary/10 text-primary border-primary/25 gap-1"
            >
              <Sparkles className="size-3" />
              AI Decision Support
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            Расчёт вероятных секторов поиска пропавшего участника по рельефу, метеоусловиям и плановому треку.
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handlePrefillFromActiveGroup}
          className="gap-1.5 bg-card self-start sm:self-auto h-9"
        >
          <Crosshair className="size-4 text-primary" />
          Заполнить из активной группы
        </Button>
      </div>

      {/* Role Notice if Hiker */}
      {!canRunSar && (
        <div className="p-3.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs sm:text-sm text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
          <ShieldAlert className="size-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <span>
            Текущая роль: <strong>Турист</strong>. Для отправки серверного запроса SAR переключите роль на «Проводник» или «Спасатель» в верхней панели статуса.
          </span>
        </div>
      )}

      {/* 2-Column Tactical SAR Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Input Form Column */}
        <Card className="lg:col-span-5 bg-card border-border/80 shadow-sm">
          <CardHeader className="p-5 pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Radar className="size-4 text-primary" />
              Исходные данные операции
            </CardTitle>
            <CardDescription className="text-xs">
              Укажите последнюю известную точку фиксации, погоду и маршрут.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-5 pt-2">
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
                <FormField
                  control={form.control}
                  name="lastKnownLocation"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Последняя точка (GNSS)
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder="43.3550° с.ш., 42.4390° в.д."
                          className="font-mono text-sm"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="weatherConditions"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Метеоусловия в секторе
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Облачно, 5°C, ветер 15 км/ч"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="plannedRoute"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Планируемый маршрут и ориентиры
                      </FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="Опишите предполагаемый путь туриста, ключевые перевалы и время выхода..."
                          {...field}
                          className="min-h-[110px]"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <Button
                  type="submit"
                  disabled={isLoading}
                  className="w-full h-11 font-semibold gap-2"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Расчёт секторов поиска...
                    </>
                  ) : (
                    <>
                      <Radar className="size-4" />
                      Рассчитать зоны поиска
                    </>
                  )}
                </Button>
              </form>
            </Form>
          </CardContent>
        </Card>

        {/* Output / Results Column */}
        <div className="lg:col-span-7 space-y-4">
          {isLoading && (
            <Card className="bg-card border-border/80">
              <CardContent className="p-10 text-center space-y-3">
                <Loader2 className="mx-auto size-8 animate-spin text-primary" />
                <p className="text-sm font-medium text-foreground">
                  Моделирование вероятных зон обнаружения...
                </p>
                <p className="text-xs text-muted-foreground">
                  Анализ координат, метеофакторов и вероятного дрейфа от линии маршрута.
                </p>
              </CardContent>
            </Card>
          )}

          {!isLoading && !result && (
            <Card className="bg-card/60 border-dashed border border-border">
              <CardContent className="p-8 sm:p-10 text-center space-y-3">
                <div className="size-12 rounded-xl bg-primary/10 text-primary mx-auto flex items-center justify-center">
                  <Radar className="size-6" />
                </div>
                <h3 className="text-base font-semibold text-foreground">
                  Сектор поиска ещё не рассчитан
                </h3>
                <p className="text-xs sm:text-sm text-muted-foreground max-w-md mx-auto">
                  Заполните параметры слева или подтяните координаты из активной группы, чтобы построить поисковый полигон и нанести его на топографическую карту.
                </p>
              </CardContent>
            </Card>
          )}

          {result && (
            <Card className="bg-card border-primary/40 shadow-md overflow-hidden">
              <CardHeader className="p-5 pb-3 bg-primary/10 border-b border-primary/20">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <CardTitle className="flex items-center gap-2 text-base sm:text-lg text-foreground">
                    <CheckCircle2 className="size-5 text-primary shrink-0" />
                    Рекомендованные сектора поиска
                  </CardTitle>
                  <Badge
                    variant="outline"
                    className="font-mono text-xs bg-background/80 border-primary/30 text-primary"
                  >
                    Уверенность: {result.confidenceLevel}
                  </Badge>
                </div>
              </CardHeader>

              <CardContent className="p-5 space-y-5">
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Оценка приоритетных зон
                  </h4>
                  <p className="text-sm text-foreground/90 whitespace-pre-wrap leading-relaxed">
                    {result.suggestedSearchAreas}
                  </p>
                </div>

                {result.searchAreaPolygon && result.searchAreaPolygon.length > 0 && (
                  <div className="pt-1">
                    <Button
                      onClick={handleShowOnMap}
                      size="lg"
                      className="w-full h-11 font-semibold gap-2"
                    >
                      <Map className="size-4" />
                      Показать сектор на карте ({result.searchAreaPolygon.length} вершин)
                    </Button>
                  </div>
                )}

                {/* Explicit Disclaimer (FR-019) */}
                <div className="p-3.5 rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="size-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <div>
                    <span className="font-bold">Отказ от ответственности (FR-019): </span>
                    Результаты расчёта секторов сформированы алгоритмом ИИ как вспомогательная оценка. Окончательное решение о границах развёртывания поисково-спасательных подразделений принимает руководитель спасательной операции (РСО / МЧС).
                  </div>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}