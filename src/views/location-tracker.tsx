'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  Users,
  MapPin,
  Battery,
  BatteryLow,
  Plus,
  Navigation,
  Mountain,
  Waves,
  Tent,
  Phone,
  ShieldCheck,
  Radio,
  Trash2,
  Pencil,
  Calendar,
  Download,
  Loader2,
  CheckCircle2,
  Eye,
  EyeOff,
  ChevronRight,
  BarChart3,
  History,
} from 'lucide-react';
import { Button } from '@/shared/ui/primitives/button';
import { Badge } from '@/shared/ui/primitives/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/shared/ui/primitives/card';
import { Avatar, AvatarFallback, AvatarImage } from '@/shared/ui/primitives/avatar';
import { Progress } from '@/shared/ui/primitives/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/ui/forms/select';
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
import { cn } from '@/shared/lib/utils';
import { useAppContext } from '@/entities/app';
import CreateGroupForm from '@/features/group-management/ui/create-group-form';
import type { Group } from '@/entities/group';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { offlineMapCache } from '@/features/map/lib/offline-map-cache';

const difficultyStyles: Record<string, string> = {
  'Легко': 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  'Средне': 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25',
  'Сложно': 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/25',
  'Очень сложно': 'bg-destructive/15 text-destructive border-destructive/25',
};

const statusInfo: Record<string, { icon: React.ElementType; className: string; dot: string }> = {
  'На тропе': {
    icon: Mountain,
    className: 'bg-primary/15 text-primary border-primary/25',
    dot: 'bg-primary',
  },
  'На воде': {
    icon: Waves,
    className: 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/25',
    dot: 'bg-sky-500',
  },
  'В лагере': {
    icon: Tent,
    className: 'bg-muted text-muted-foreground border-border',
    dot: 'bg-muted-foreground',
  },
};

const parseCoords = (coords?: string): [number, number] | null => {
  if (!coords) return null;
  const matches = coords.match(/[-+]?\d*\.?\d+/g);
  if (matches && matches.length >= 2) {
    const lat = parseFloat(matches[0]);
    const lon = parseFloat(matches[1]);
    if (!Number.isNaN(lat) && !Number.isNaN(lon)) {
      return [lat, lon];
    }
  }
  return null;
};

export default function LocationTracker() {
  const { setView, activeGroupId, setActiveGroupId, groupsHook, routesHook } = useAppContext();
  const { groups, addGroup, updateGroup, deleteGroup } = groupsHook;
  const routes = routesHook?.routes || [];
  const { toast } = useToast();

  const [selectedGroupId, setSelectedGroupIdState] = useState(
    activeGroupId || groups[0]?.id || ''
  );
  const [isFormOpen, setFormOpen] = useState(false);
  const [groupToEdit, setGroupToEdit] = useState<Group | undefined>(undefined);
  const [isDeleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [groupToDelete, setGroupToDelete] = useState<Group | null>(null);
  const [isDownloadingMap, setIsDownloadingMap] = useState(false);
  const [isMapDownloaded, setIsMapDownloaded] = useState(false);
  const [cachedTileCount, setCachedTileCount] = useState<number>(0);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);

  // Sync selectedGroupId when groups or activeGroupId load asynchronously
  useEffect(() => {
    if (activeGroupId && groups.some((g) => g.id === activeGroupId)) {
      setSelectedGroupIdState(activeGroupId);
      return;
    }
    if (groups.length > 0 && !groups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupIdState(groups[0].id);
    }
  }, [activeGroupId, groups, selectedGroupId]);

  useEffect(() => {
    const meta = offlineMapCache.getMetadata();
    if (meta && meta.tileCount > 0) {
      setIsMapDownloaded(true);
      setCachedTileCount(meta.tileCount);
    }
  }, []);

  const selectedGroup = useMemo(
    () => groups.find((g) => g.id === selectedGroupId) || groups[0],
    [groups, selectedGroupId]
  );

  const hikers = useMemo(() => selectedGroup?.hikers || [], [selectedGroup]);

  const avgBattery = useMemo(() => {
    if (hikers.length === 0) return 0;
    const sum = hikers.reduce((acc, h) => acc + (typeof h.battery === 'number' ? h.battery : 0), 0);
    return Math.round(sum / hikers.length);
  }, [hikers]);

  const lowBatteryCount = useMemo(
    () => hikers.filter((h) => typeof h.battery === 'number' && h.battery <= 25).length,
    [hikers]
  );

  const handleDownloadOfflineMap = async () => {
    if (isDownloadingMap) return;
    setIsDownloadingMap(true);
    setDownloadProgress(0);

    const firstHiker = selectedGroup?.hikers?.find((h) => h.lastLocation || h.coords);
    let centerLat = 43.355;
    let centerLon = 42.439;
    if (firstHiker?.lastLocation) {
      centerLat = firstHiker.lastLocation.latitude;
      centerLon = firstHiker.lastLocation.longitude;
    } else if (firstHiker?.coords) {
      const parsed = parseCoords(firstHiker.coords);
      if (parsed) {
        centerLat = parsed[0];
        centerLon = parsed[1];
      }
    }

    try {
      const res = await offlineMapCache.downloadAreaTiles(centerLat, centerLon, (p) => {
        setDownloadProgress(p.percent);
      });

      setIsDownloadingMap(false);
      setDownloadProgress(null);

      if (res.success) {
        setIsMapDownloaded(true);
        setCachedTileCount(res.count);
        toast({
          title: 'Офлайн-карта сохранена в кэш',
          description: `Загружено ${res.count} топографических тайлов для сектора группы. Карта доступна без связи.`,
        });
      } else {
        toast({
          title: 'Не удалось загрузить карту',
          description: res.error || 'Проверьте соединение с интернетом.',
          variant: 'destructive',
        });
      }
    } catch (err) {
      setIsDownloadingMap(false);
      setDownloadProgress(null);
      toast({
        title: 'Ошибка кэширования',
        description: String(err),
        variant: 'destructive',
      });
    }
  };

  const handleSetSelectedGroup = (id: string) => {
    setSelectedGroupIdState(id);
    if (setActiveGroupId) setActiveGroupId(id);
  };

  const handleShowOnMap = (coords?: string) => {
    const parsed = parseCoords(coords);
    if (parsed) {
      setView('map', { centerOn: parsed });
    } else {
      setView('map');
    }
  };

  const getBatteryTone = (level: number) => {
    if (level > 60) return { text: 'text-emerald-600 dark:text-emerald-400', bar: 'bg-emerald-500' };
    if (level > 25) return { text: 'text-amber-600 dark:text-amber-400', bar: 'bg-amber-500' };
    return { text: 'text-destructive', bar: 'bg-destructive' };
  };

  const handleGroupSubmit = async (groupData: Omit<Group, 'id'>, id?: string) => {
    if (id) {
      await updateGroup(id, groupData);
    } else {
      const createdGroup = await addGroup(groupData);
      if (createdGroup && createdGroup.id) {
        handleSetSelectedGroup(createdGroup.id);
      }
    }
    setFormOpen(false);
    setGroupToEdit(undefined);
  };

  const handleOpenForm = (group?: Group) => {
    setGroupToEdit(group);
    setFormOpen(true);
  };

  const openDeleteDialog = (group: Group) => {
    setGroupToDelete(group);
    setDeleteDialogOpen(true);
  };

  const confirmDelete = () => {
    if (groupToDelete) {
      const nextGroupId = groups.find((g) => g.id !== groupToDelete.id)?.id || '';
      deleteGroup(groupToDelete.id);
      toast({
        title: 'Группа удалена',
        description: `Группа «${groupToDelete.name}» успешно удалена.`,
      });
      setSelectedGroupIdState(nextGroupId);
      if (setActiveGroupId && nextGroupId) setActiveGroupId(nextGroupId);
    }
    setDeleteDialogOpen(false);
    setGroupToDelete(null);
  };

  if (!selectedGroup && groups.length === 0) {
    return (
      <div className="p-4 md:p-6 max-w-4xl mx-auto">
        <Card className="bg-card border-border/80 border-dashed">
          <CardContent className="p-8 sm:p-12 text-center flex flex-col items-center gap-4">
            <div className="size-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
              <Users className="size-7" />
            </div>
            <div className="space-y-1.5 max-w-md">
              <h2 className="text-xl font-bold text-foreground">Нет активных экспедиций</h2>
              <p className="text-sm text-muted-foreground">
                Создайте первую группу, чтобы отслеживать участников на топографической карте, контролировать заряд и радиус безопасности.
              </p>
            </div>
            <Button className="mt-2 gap-2" onClick={() => handleOpenForm()}>
              <Plus className="size-4" />
              Создать группу
            </Button>
          </CardContent>
        </Card>
        <CreateGroupForm
          key={groupToEdit?.id || 'new'}
          open={isFormOpen}
          onOpenChange={(isOpen) => {
            if (!isOpen) setGroupToEdit(undefined);
            setFormOpen(isOpen);
          }}
          onGroupSubmit={handleGroupSubmit}
          availableRoutes={routes}
          groupToEdit={groupToEdit}
        />
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-6xl mx-auto">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-2xl font-bold tracking-tight text-foreground">
              Трекер группы
            </h2>
            <Badge
              variant="outline"
              className="text-[11px] font-mono px-2 py-0.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25 gap-1"
            >
              <ShieldCheck className="size-3 shrink-0" />
              E2EE Ed25519
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            Мониторинг состава экспедиции, заряда устройств и криптографических маяков участников.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={selectedGroup?.id || ''} onValueChange={handleSetSelectedGroup}>
            <SelectTrigger className="w-full sm:w-[240px] bg-card border-border/80 font-medium">
              <SelectValue placeholder="Выберите группу" />
            </SelectTrigger>
            <SelectContent>
              {groups.map((group, idx) => (
                <SelectItem key={`tracker-group-${group.id}-${idx}`} value={group.id}>
                  {group.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button onClick={() => handleOpenForm()} size="sm" className="gap-1.5 h-10">
            <Plus className="size-4" />
            <span>Создать</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 h-10 bg-card"
            onClick={() => setView('analytics')}
          >
            <BarChart3 className="size-4 text-primary" />
            <span>Отчёт</span>
          </Button>
          {selectedGroup && (
            <>
              <Button
                variant="outline"
                size="icon"
                className="size-10 bg-card"
                onClick={() => handleOpenForm(selectedGroup)}
                title="Редактировать группу"
              >
                <Pencil className="size-4" />
                <span className="sr-only">Редактировать группу</span>
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-10 text-destructive/80 hover:text-destructive hover:bg-destructive/10"
                onClick={() => openDeleteDialog(selectedGroup)}
                title="Удалить группу"
              >
                <Trash2 className="size-4" />
                <span className="sr-only">Удалить группу</span>
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Expedition Summary KPI Strip */}
      {selectedGroup && (
        <Card className="bg-card border-border/80 shadow-sm overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h3 className="text-lg font-bold text-foreground truncate">
                  {selectedGroup.name}
                </h3>
                <Badge
                  variant="outline"
                  className={cn(
                    'text-[11px] font-medium',
                    difficultyStyles[selectedGroup.difficulty] || ''
                  )}
                >
                  {selectedGroup.difficulty}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground mt-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="size-3.5 text-primary" />
                  {selectedGroup.location}
                </span>
                {selectedGroup.startDate && (
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="size-3.5 text-primary" />
                    Выход: {new Date(selectedGroup.startDate).toLocaleDateString('ru-RU')}
                  </span>
                )}
                {selectedGroup.leaderName && (
                  <span className="inline-flex items-center gap-1">
                    Руководитель:
                    <strong className="text-foreground font-semibold">
                      {selectedGroup.leaderName}
                    </strong>
                  </span>
                )}
              </div>
            </div>

            <Button
              variant="secondary"
              size="sm"
              className="gap-1.5 shrink-0 self-start sm:self-center"
              onClick={() => handleShowOnMap(hikers[0]?.coords)}
            >
              <Navigation className="size-3.5 text-primary" />
              <span>Показать группу на карте</span>
            </Button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border/60 bg-muted/20">
            <div className="p-3.5 sm:p-4">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                Участники
              </p>
              <p className="text-xl font-bold font-mono tabular-nums text-foreground mt-0.5">
                {hikers.length}
              </p>
            </div>
            <div className="p-3.5 sm:p-4">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                Дистанция
              </p>
              <p className="text-xl font-bold font-mono tabular-nums text-foreground mt-0.5 truncate">
                {selectedGroup.distance || '—'}
              </p>
            </div>
            <div className="p-3.5 sm:p-4">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                Радиус контроля
              </p>
              <p className="text-xl font-bold font-mono tabular-nums text-foreground mt-0.5">
                {selectedGroup.safeRadiusMeters ? `${selectedGroup.safeRadiusMeters} м` : '500 м'}
              </p>
            </div>
            <div className="p-3.5 sm:p-4">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                Средний заряд
              </p>
              <div className="flex items-baseline gap-2 mt-0.5">
                <p
                  className={cn(
                    'text-xl font-bold font-mono tabular-nums',
                    getBatteryTone(avgBattery).text
                  )}
                >
                  {avgBattery}%
                </p>
                {lowBatteryCount > 0 && (
                  <span className="text-[11px] font-medium text-destructive">
                    ({lowBatteryCount} низк.)
                  </span>
                )}
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Hiker Roster Grid */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
            <Radio className="size-3.5 text-primary" />
            Телеметрия участников ({hikers.length})
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {hikers.map((hiker, idx) => {
            const statusCfg = statusInfo[hiker.status] || {
              icon: Mountain,
              className: 'bg-muted text-muted-foreground border-border',
              dot: 'bg-muted-foreground',
            };
            const StatusIcon = statusCfg.icon;
            const batteryLevel = Math.max(0, Math.min(100, hiker.battery ?? 0));
            const batteryTone = getBatteryTone(batteryLevel);
            const BatteryIcon = batteryLevel <= 25 ? BatteryLow : Battery;

            return (
              <Card
                key={`hiker-card-${selectedGroup?.id || 'grp'}-${hiker.id}-${idx}`}
                className="bg-card border-border/80 hover:border-primary/40 transition-colors overflow-hidden flex flex-col justify-between"
              >
                <div className="p-4 space-y-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="relative shrink-0">
                        <Avatar className="size-11 border border-border">
                          <AvatarImage
                            src={hiker.avatar}
                            alt={hiker.name}
                            width={44}
                            height={44}
                          />
                          <AvatarFallback className="bg-primary/10 text-primary font-semibold text-sm">
                            {hiker.name.charAt(0).toUpperCase()}
                          </AvatarFallback>
                        </Avatar>
                        <span
                          className={cn(
                            'absolute -bottom-0.5 -right-0.5 size-3 rounded-full ring-2 ring-card',
                            statusCfg.dot
                          )}
                        />
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="font-semibold text-sm sm:text-base text-foreground truncate">
                            {hiker.name}
                          </p>
                          {hiker.isVerified !== false && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px] font-mono bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-500/20"
                              title={`Подпись Ed25519 проверена. Отпечаток: ${hiker.keyFingerprint || 'VERIFIED'}`}
                            >
                              <ShieldCheck className="size-2.5 shrink-0" />
                              <span>{hiker.keyFingerprint || 'Ed25519'}</span>
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2.5 text-xs text-muted-foreground mt-0.5 flex-wrap">
                          <span className="inline-flex items-center gap-1">
                            <History className="size-3" />
                            {hiker.lastUpdate}
                          </span>
                          {hiker.privacyMode === 'REDUCED' && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                              <Eye className="size-3" />
                              Сетка 200м
                            </span>
                          )}
                          {hiker.privacyMode === 'STEALTH' && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                              <EyeOff className="size-3" />
                              Скрытный
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <Badge
                      variant="outline"
                      className={cn('shrink-0 text-[11px] py-0.5 px-2 font-medium', statusCfg.className)}
                    >
                      <StatusIcon className="mr-1 size-3" />
                      {hiker.status}
                    </Badge>
                  </div>

                  {/* Battery Bar + Contacts */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <BatteryIcon className={cn('size-3.5', batteryTone.text)} />
                        Заряд устройства
                      </span>
                      <span className={cn('font-mono tabular-nums font-semibold', batteryTone.text)}>
                        {batteryLevel}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                      <div
                        className={cn('h-full rounded-full transition-all', batteryTone.bar)}
                        style={{ width: `${batteryLevel}%` }}
                      />
                    </div>

                    {(hiker.phone || hiker.emergencyContact) && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[11px]">
                        {hiker.phone && (
                          <span className="inline-flex items-center gap-1 text-foreground/85 font-mono">
                            <Phone className="size-3 text-primary" />
                            {hiker.phone}
                          </span>
                        )}
                        {hiker.emergencyContact && (
                          <span className="text-muted-foreground">
                            <strong className="text-destructive font-semibold">SOS:</strong>{' '}
                            {hiker.emergencyContact}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Coordinates footer + Jump to Map */}
                <div className="px-4 py-2.5 border-t border-border/60 bg-muted/30 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground min-w-0">
                    <MapPin className="size-3.5 text-primary shrink-0" />
                    <span className="font-mono tabular-nums truncate">
                      {hiker.coords || 'Координаты скрыты'}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleShowOnMap(hiker.coords)}
                    className="h-7 px-2 text-xs text-primary hover:text-primary hover:bg-primary/10 shrink-0 gap-1"
                  >
                    <span>На карте</span>
                    <ChevronRight className="size-3.5" />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      </div>

      {/* Offline Map Tile Cache Card */}
      <Card className="bg-card border-border/80 shadow-sm">
        <CardHeader className="p-4 sm:p-5 pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Download className="size-4 text-primary" />
              Офлайн-кэш топографических карт
            </CardTitle>
            {isMapDownloaded && (
              <Badge
                variant="outline"
                className="w-max text-[11px] font-mono bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25 gap-1"
              >
                <CheckCircle2 className="size-3" />
                Кэш активен{cachedTileCount > 0 ? ` (${cachedTileCount} тайлов)` : ''}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-4 sm:p-5 pt-0 space-y-3">
          <p className="text-xs sm:text-sm text-muted-foreground">
            Предзагрузите фрагменты топографической карты для сектора выбранной группы, чтобы ориентироваться в горах при полном отсутствии сотовой связи.
          </p>

          {isDownloadingMap && downloadProgress !== null && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                <span className="text-muted-foreground">Кэширование тайлов...</span>
                <span className="font-semibold text-primary">{downloadProgress}%</span>
              </div>
              <Progress value={downloadProgress} className="h-2" />
            </div>
          )}

          <Button
            className="w-full sm:w-auto gap-2"
            onClick={handleDownloadOfflineMap}
            disabled={isDownloadingMap}
            variant={isMapDownloaded ? 'outline' : 'default'}
          >
            {isDownloadingMap ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Download className="size-4" />
            )}
            {isDownloadingMap
              ? `Загрузка (${downloadProgress !== null ? `${downloadProgress}%` : '...'})`
              : isMapDownloaded
              ? 'Обновить офлайн-карту сектора'
              : 'Скачать карту сектора'}
          </Button>
        </CardContent>
      </Card>

      <CreateGroupForm
        key={groupToEdit?.id || 'new-group'}
        open={isFormOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen) setGroupToEdit(undefined);
          setFormOpen(isOpen);
        }}
        onGroupSubmit={handleGroupSubmit}
        availableRoutes={routes}
        groupToEdit={groupToEdit}
      />

      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить группу?</AlertDialogTitle>
            <AlertDialogDescription>
              Это действие нельзя отменить. Группа «{groupToDelete?.name}» и связанные с ней данные телеметрии и чата будут удалены.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground"
            >
              Удалить
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}