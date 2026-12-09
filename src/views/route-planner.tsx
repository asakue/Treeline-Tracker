'use client';

import { useState, useMemo } from 'react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/ui/primitives/card';
import { Button } from '@/shared/ui/primitives/button';
import { Input } from '@/shared/ui/forms/input';
import {
  Plus,
  Waypoints,
  Clock,
  Mountain,
  Footprints,
  MapPin,
  LocateFixed,
  Waves,
  Bike,
  Pencil,
  Trash2,
  Archive,
  RotateCcw,
  Map,
  Inbox,
  AlertCircle,
  ArchiveRestore,
  Search,
  X,
} from 'lucide-react';
import { Badge } from '@/shared/ui/primitives/badge';
import { cn } from '@/shared/lib/utils';
import { type Route } from '@/entities/route';
import CreateRouteForm from '@/features/route-drawing/ui/create-route-form';
import { useAppContext } from '@/entities/app';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/shared/ui/overlays/alert-dialog';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/layout/tabs';

const difficultyStyles: Record<string, string> = {
  'Легко': 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  'Средне': 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25',
  'Сложно': 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/25',
  'Очень сложно': 'bg-destructive/15 text-destructive border-destructive/25',
};

const DIFFICULTY_FILTERS = ['Все', 'Легко', 'Средне', 'Сложно', 'Очень сложно'] as const;

const typeIcons: Record<string, React.ElementType> = {
  'Горный': Mountain,
  'Равнинный': Footprints,
  'Сплав': Waves,
  'Велосипедный': Bike,
};

export default function RoutePlanner() {
  const { setView, routesHook } = useAppContext();
  const routes = routesHook?.routes || [];
  const archivedRoutes = routesHook?.archivedRoutes || [];
  const addRoute = routesHook?.addRoute;
  const updateRoute = routesHook?.updateRoute;
  const archiveRoute = routesHook?.archiveRoute;
  const restoreRoute = routesHook?.restoreRoute;
  const deleteRoute = routesHook?.deleteRoute;
  const clearArchive = routesHook?.clearArchive;

  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<'active' | 'archive'>('active');
  const [searchQuery, setSearchQuery] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState<string>('Все');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [routeToEdit, setRouteToEdit] = useState<Route | undefined>(undefined);

  const [isDeleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [routeToDelete, setRouteToDelete] = useState<Route | null>(null);
  const [isClearArchiveOpen, setIsClearArchiveOpen] = useState(false);

  const filterRoutes = (list: Route[]) => {
    const q = searchQuery.trim().toLowerCase();
    return list.filter((r) => {
      const matchesDifficulty =
        difficultyFilter === 'Все' || r.difficulty === difficultyFilter;
      const matchesSearch =
        !q ||
        r.name.toLowerCase().includes(q) ||
        r.location.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q);
      return matchesDifficulty && matchesSearch;
    });
  };

  const filteredActiveRoutes = useMemo(
    () => filterRoutes(routes),
    [routes, searchQuery, difficultyFilter]
  );

  const filteredArchivedRoutes = useMemo(
    () => filterRoutes(archivedRoutes),
    [archivedRoutes, searchQuery, difficultyFilter]
  );

  const handleFormSubmit = async (routeData: Omit<Route, 'id'>, id?: string) => {
    if (id && updateRoute) {
      await updateRoute(id, routeData);
      toast({
        title: 'Маршрут обновлен',
        description: `Маршрут «${routeData.name}» успешно сохранен.`,
      });
    } else if (addRoute) {
      await addRoute(routeData);
      toast({
        title: 'Маршрут создан',
        description: `Маршрут «${routeData.name}» добавлен на карту.`,
      });
    }
    setIsFormOpen(false);
    setRouteToEdit(undefined);
  };

  const handleOpenForm = (route?: Route) => {
    setRouteToEdit(route);
    setIsFormOpen(true);
  };

  const handleDrawOnMap = () => {
    setView('map', { drawingMode: true });
  };

  const handleShowOnMap = (route: Route) => {
    if (route.path && route.path.length > 0) {
      setView('map', { centerOn: route.path[0] });
    } else {
      setView('map');
    }
  };

  const handleArchive = async (route: Route) => {
    if (!archiveRoute) return;
    await archiveRoute(route.id);
    toast({
      title: 'Маршрут перемещен в архив',
      description: `«${route.name}» скрыт с карты и сохранен в архиве.`,
      action: (
        <Button
          variant="outline"
          size="sm"
          onClick={() => restoreRoute && restoreRoute(route.id)}
          className="gap-1.5"
        >
          <RotateCcw className="size-3.5" />
          Вернуть
        </Button>
      ),
    });
  };

  const handleRestore = async (route: Route) => {
    if (!restoreRoute) return;
    await restoreRoute(route.id);
    toast({
      title: 'Маршрут восстановлен',
      description: `«${route.name}» снова отображается на карте и доступен для групп.`,
    });
  };

  const openDeleteDialog = (route: Route) => {
    setRouteToDelete(route);
    setDeleteDialogOpen(true);
  };

  const confirmDelete = async () => {
    if (routeToDelete && deleteRoute) {
      await deleteRoute(routeToDelete.id);
      toast({
        title: 'Маршрут удален навсегда',
        description: `Маршрут «${routeToDelete.name}» полностью удален.`,
      });
    }
    setDeleteDialogOpen(false);
    setRouteToDelete(null);
  };

  const confirmClearArchive = async () => {
    if (clearArchive) {
      await clearArchive();
      toast({
        title: 'Архив очищен',
        description: 'Все архивные маршруты удалены навсегда.',
      });
    }
    setIsClearArchiveOpen(false);
  };

  const hasFilters = searchQuery.trim().length > 0 || difficultyFilter !== 'Все';

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-2xl font-bold tracking-tight text-foreground">
            Планировщик маршрутов
          </h2>
          <p className="text-sm text-muted-foreground">
            Проектирование треков, высотный профиль, фильтрация по сложности и архив экспедиций.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button onClick={() => handleOpenForm()} size="sm" className="gap-1.5 h-10">
            <Plus className="size-4" />
            <span>Новый маршрут</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDrawOnMap}
            className="gap-1.5 h-10 bg-card"
          >
            <Pencil className="size-4 text-primary" />
            <span>Рисовать на карте</span>
          </Button>
        </div>
      </div>

      <CreateRouteForm
        key={routeToEdit?.id || 'new'}
        open={isFormOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen) setRouteToEdit(undefined);
          setIsFormOpen(isOpen);
        }}
        onRouteSubmit={handleFormSubmit}
        routeToEdit={routeToEdit}
      />

      {/* Search & Difficulty Filter Bar */}
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Поиск по названию, региону или типу маршрута..."
            className="pl-9 pr-9 bg-card border-border/80 h-10"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1"
              aria-label="Очистить поиск"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {DIFFICULTY_FILTERS.map((level) => {
            const isSelected = difficultyFilter === level;
            return (
              <button
                key={level}
                type="button"
                onClick={() => setDifficultyFilter(level)}
                className={cn(
                  'px-3 py-1.5 rounded-md text-xs font-medium border transition-colors',
                  isSelected
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-card text-muted-foreground border-border/80 hover:text-foreground hover:bg-muted/60'
                )}
              >
                {level}
              </button>
            );
          })}
        </div>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as 'active' | 'archive')}
        className="w-full"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-border/60 pb-3">
          <TabsList className="grid w-full sm:w-auto grid-cols-2 bg-muted/70">
            <TabsTrigger value="active" className="gap-2">
              <Waypoints className="size-4" />
              <span>Активные</span>
              <span className="font-mono text-xs px-1.5 py-0.2 rounded bg-background/70 text-foreground">
                {routes.length}
              </span>
            </TabsTrigger>
            <TabsTrigger value="archive" className="gap-2">
              <Archive className="size-4" />
              <span>Архив</span>
              <span className="font-mono text-xs px-1.5 py-0.2 rounded bg-background/70 text-muted-foreground">
                {archivedRoutes.length}
              </span>
            </TabsTrigger>
          </TabsList>

          {activeTab === 'archive' && archivedRoutes.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIsClearArchiveOpen(true)}
              className="text-xs text-destructive/80 hover:text-destructive hover:bg-destructive/10 self-end sm:self-auto"
            >
              <Trash2 className="size-3.5 mr-1.5" />
              Очистить весь архив
            </Button>
          )}
        </div>

        {/* Tab 1: Active Routes */}
        <TabsContent value="active" className="mt-4 space-y-4 focus-visible:outline-none">
          {routes.length === 0 ? (
            <Card className="bg-card/60 border-dashed border border-border p-8 text-center">
              <CardContent className="flex flex-col items-center justify-center space-y-3 pt-4">
                <div className="size-12 rounded-xl bg-muted flex items-center justify-center">
                  <Inbox className="size-6 text-muted-foreground" />
                </div>
                <h3 className="font-semibold text-lg text-foreground">Нет активных маршрутов</h3>
                <p className="text-sm text-muted-foreground max-w-md">
                  Создайте новый маршрут вручную по координатам или проложите трек прямо на интерактивной карте.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                  <Button onClick={() => handleOpenForm()} size="sm" className="gap-2">
                    <Plus className="size-4" />
                    По координатам
                  </Button>
                  <Button onClick={handleDrawOnMap} variant="outline" size="sm" className="gap-2">
                    <Pencil className="size-4" />
                    Нарисовать на карте
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : filteredActiveRoutes.length === 0 ? (
            <Card className="bg-card/60 border-dashed border border-border p-8 text-center">
              <CardContent className="flex flex-col items-center space-y-3 pt-4">
                <p className="text-sm text-muted-foreground">
                  По текущему фильтру маршруты не найдены.
                </p>
                {hasFilters && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchQuery('');
                      setDifficultyFilter('Все');
                    }}
                  >
                    Сбросить фильтры
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filteredActiveRoutes.map((route) => {
                const TypeIcon = typeIcons[route.type] || Footprints;
                return (
                  <Card
                    key={route.id}
                    className="bg-card border-border/80 hover:border-primary/40 transition-colors flex flex-col justify-between overflow-hidden"
                  >
                    <div>
                      <CardHeader className="p-4 sm:p-5 pb-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <CardTitle className="text-base sm:text-lg leading-snug">
                                {route.name}
                              </CardTitle>
                              <Badge
                                variant="outline"
                                className={cn(
                                  'text-[11px] font-medium',
                                  difficultyStyles[route.difficulty] || ''
                                )}
                              >
                                {route.difficulty}
                              </Badge>
                            </div>
                            <CardDescription className="flex items-center gap-1.5 text-xs pt-1.5">
                              <MapPin className="size-3.5 text-primary shrink-0" />
                              <span className="truncate">{route.location}</span>
                            </CardDescription>
                          </div>
                        </div>
                      </CardHeader>

                      <CardContent className="p-4 sm:p-5 pt-1 pb-4">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <div className="p-2.5 rounded-lg bg-muted/40 border border-border/50">
                            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Waypoints className="size-3.5 text-primary shrink-0" />
                              Дистанция
                            </div>
                            <p className="font-semibold font-mono tabular-nums text-sm text-foreground mt-0.5 truncate">
                              {route.distance}
                            </p>
                          </div>
                          <div className="p-2.5 rounded-lg bg-muted/40 border border-border/50">
                            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Clock className="size-3.5 text-primary shrink-0" />
                              Время
                            </div>
                            <p className="font-semibold font-mono tabular-nums text-sm text-foreground mt-0.5 truncate">
                              {route.time}
                            </p>
                          </div>
                          <div className="p-2.5 rounded-lg bg-muted/40 border border-border/50">
                            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Mountain className="size-3.5 text-primary shrink-0" />
                              Высота
                            </div>
                            <p className="font-semibold font-mono tabular-nums text-sm text-foreground mt-0.5 truncate">
                              {route.altitude}
                            </p>
                          </div>
                          <div className="p-2.5 rounded-lg bg-muted/40 border border-border/50">
                            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <TypeIcon className="size-3.5 text-primary shrink-0" />
                              Тип
                            </div>
                            <p className="font-semibold text-sm text-foreground mt-0.5 truncate">
                              {route.type}
                            </p>
                          </div>
                        </div>

                        <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
                          <LocateFixed className="size-3.5 text-primary shrink-0" />
                          <span className="font-mono tabular-nums truncate">
                            {route.coordinates}
                          </span>
                          {route.path && route.path.length > 0 && (
                            <span className="ml-auto text-[11px] font-mono text-muted-foreground shrink-0">
                              {route.path.length} тчк.
                            </span>
                          )}
                        </div>
                      </CardContent>
                    </div>

                    <div className="px-4 sm:px-5 py-2.5 border-t border-border/60 bg-muted/25 flex items-center justify-between gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-8 gap-1.5 text-xs font-medium"
                        onClick={() => handleShowOnMap(route)}
                      >
                        <Map className="size-3.5 text-primary" />
                        На карте
                      </Button>

                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2.5 gap-1 text-xs"
                          onClick={() => handleOpenForm(route)}
                          title="Редактировать параметры маршрута"
                        >
                          <Pencil className="size-3.5" />
                          <span className="hidden sm:inline">Изменить</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2.5 gap-1 text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => handleArchive(route)}
                          title="Переместить в архив"
                        >
                          <Archive className="size-3.5" />
                          <span className="hidden sm:inline">Архив</span>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-8 text-destructive/75 hover:text-destructive hover:bg-destructive/10"
                          onClick={() => openDeleteDialog(route)}
                          title="Удалить маршрут"
                        >
                          <Trash2 className="size-4" />
                          <span className="sr-only">Удалить маршрут</span>
                        </Button>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* Tab 2: Archived Routes */}
        <TabsContent value="archive" className="mt-4 space-y-4 focus-visible:outline-none">
          <div className="p-3.5 bg-muted/40 rounded-lg border border-border/60 text-xs text-muted-foreground flex items-start gap-2.5">
            <AlertCircle className="size-4 text-primary shrink-0 mt-0.5" />
            <p>
              Архив скрывает пройденные и сезонные маршруты с карты, сохраняя все точки трека и метаданные. Восстановить любой трек можно в один клик.
            </p>
          </div>

          {filteredArchivedRoutes.length === 0 ? (
            <Card className="bg-card/40 border-dashed border border-border p-8 text-center">
              <CardContent className="flex flex-col items-center justify-center space-y-2 pt-4">
                <div className="size-12 rounded-xl bg-muted flex items-center justify-center">
                  <Archive className="size-6 text-muted-foreground" />
                </div>
                <h3 className="font-semibold text-foreground">
                  {archivedRoutes.length === 0 ? 'Архив пуст' : 'Совпадений в архиве не найдено'}
                </h3>
                <p className="text-xs text-muted-foreground max-w-sm">
                  Отправляйте сюда завершённые маршруты, чтобы поддерживать чистоту рабочей карты.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filteredArchivedRoutes.map((route) => {
                const TypeIcon = typeIcons[route.type] || Footprints;
                const archivedDateStr = route.archivedAt
                  ? new Date(route.archivedAt).toLocaleDateString('ru-RU', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })
                  : undefined;

                return (
                  <Card
                    key={route.id}
                    className="bg-card/75 border-border/70 flex flex-col justify-between overflow-hidden"
                  >
                    <CardHeader className="p-4 sm:p-5 pb-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <CardTitle className="text-base text-foreground/90">
                              {route.name}
                            </CardTitle>
                            <Badge variant="outline" className="bg-muted text-muted-foreground text-[11px]">
                              В архиве
                            </Badge>
                            <Badge
                              variant="outline"
                              className={cn(
                                'text-[11px] opacity-80',
                                difficultyStyles[route.difficulty] || ''
                              )}
                            >
                              {route.difficulty}
                            </Badge>
                          </div>
                          <CardDescription className="flex items-center gap-1.5 text-xs pt-1">
                            <MapPin className="size-3 shrink-0" />
                            <span>{route.location}</span>
                            {archivedDateStr && (
                              <span className="text-muted-foreground/80">
                                • {archivedDateStr}
                              </span>
                            )}
                          </CardDescription>
                        </div>
                      </div>
                    </CardHeader>

                    <CardContent className="p-4 sm:p-5 pt-1 pb-3">
                      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground font-mono tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Waypoints className="size-3.5" /> {route.distance}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="size-3.5" /> {route.time}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Mountain className="size-3.5" /> {route.altitude}
                        </span>
                        <span className="inline-flex items-center gap-1 font-sans">
                          <TypeIcon className="size-3.5" /> {route.type}
                        </span>
                      </div>
                    </CardContent>

                    <div className="px-4 sm:px-5 py-2.5 border-t border-border/60 bg-muted/20 flex items-center justify-between gap-2">
                      <Button
                        variant="default"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() => handleRestore(route)}
                      >
                        <ArchiveRestore className="size-3.5" />
                        Восстановить
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8 text-destructive/75 hover:text-destructive hover:bg-destructive/10"
                        onClick={() => openDeleteDialog(route)}
                        title="Удалить маршрут навсегда"
                      >
                        <Trash2 className="size-4" />
                        <span className="sr-only">Удалить навсегда</span>
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить маршрут?</AlertDialogTitle>
            <AlertDialogDescription>
              {routeToDelete?.isArchived ? (
                <>
                  Маршрут <strong>«{routeToDelete?.name}»</strong> будет удален навсегда. Данные трека нельзя восстановить.
                </>
              ) : (
                <>
                  Вы можете переместить маршрут <strong>«{routeToDelete?.name}»</strong> в архив с возможностью восстановления или удалить его навсегда.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex flex-col-reverse sm:flex-row gap-2">
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            {!routeToDelete?.isArchived && (
              <Button
                variant="outline"
                onClick={() => {
                  if (routeToDelete) {
                    handleArchive(routeToDelete);
                    setDeleteDialogOpen(false);
                    setRouteToDelete(null);
                  }
                }}
                className="gap-1.5"
              >
                <Archive className="size-4" />
                В архив
              </Button>
            )}
            <AlertDialogAction
              onClick={confirmDelete}
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground"
            >
              Удалить навсегда
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Clear Entire Archive Dialog */}
      <AlertDialog open={isClearArchiveOpen} onOpenChange={setIsClearArchiveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Очистить весь архив маршрутов?</AlertDialogTitle>
            <AlertDialogDescription>
              Будут навсегда удалены все {archivedRoutes.length} архивных маршрутов из памяти устройства.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmClearArchive}
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground"
            >
              Очистить архив
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}