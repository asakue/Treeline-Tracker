'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import L from 'leaflet';
if (typeof window !== 'undefined') {
  (window as any).L = L;
  try {
    require('leaflet.markercluster');
  } catch (err) {
    console.warn('[MapView] MarkerCluster plugin load notice:', err);
  }
}
import { useAppContext } from '@/entities/app';
import { mapLeafletKit } from '@/features/map/lib/map-utils';
import { MAP_LAYERS, createTileLayer } from '@/features/map/lib/map-layers';
import {
  Layers,
  Mountain,
  Navigation,
  ShieldCheck,
  Users,
  AlertTriangle,
  Crosshair,
  Loader2,
  X,
  Check,
} from 'lucide-react';
import { Button } from '@/shared/ui/primitives/button';
import { Badge } from '@/shared/ui/primitives/badge';
import type { Group } from '@/entities/group';
import {
  calculateCrossTrackDistance,
  calculateBearing,
  evaluateMovementDirection,
} from '@/entities/route';
import {
  GeofenceDebouncer,
  type DebouncedGeofenceEvaluation,
} from '@/core/location';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { cn } from '@/shared/lib/utils';

interface RouteLayerBundle {
  group: L.LayerGroup;
  polyline: L.Polyline;
  startMarker: L.Marker;
  endMarker?: L.Marker;
}

const DEFAULT_MAP_CENTER: [number, number] = [43.355, 42.439];
const TILE_FALLBACK_ORDER: Array<keyof typeof MAP_LAYERS> = [
  'opentopomap',
  'osmStandard',
  'cartoDark',
];

function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function sanitizeLatLngTuple(point: unknown): [number, number] | null {
  if (!Array.isArray(point) || point.length < 2) return null;
  const lat = Number(point[0]);
  const lng = Number(point[1]);
  return isValidLatLng(lat, lng) ? [lat, lng] : null;
}

function sanitizePath(path: unknown): [number, number][] {
  if (!Array.isArray(path)) return [];
  const valid: [number, number][] = [];
  for (const pt of path) {
    const clean = sanitizeLatLngTuple(pt);
    if (clean) valid.push(clean);
  }
  return valid;
}

export default function MapView({ centerOn }: { centerOn?: [number, number] }) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const activeTileLayerRef = useRef<L.TileLayer | null>(null);
  const overlayLayersRef = useRef<Map<string, L.Polygon>>(new Map());
  const overlayControlsRef = useRef<Map<string, L.Control>>(new Map());
  const drawnRoutesRef = useRef<Map<string, RouteLayerBundle>>(new Map());
  const drawnHikersRef = useRef<Map<string, L.Layer>>(new Map());
  const userLocationMarkerRef = useRef<L.Marker | null>(null);
  const hikerClusterGroupRef = useRef<any>(null);
  const safeRadiusCircleRef = useRef<L.Circle | null>(null);
  const hasFittedBoundsRef = useRef<boolean>(false);
  const debouncerRef = useRef<GeofenceDebouncer>(
    new GeofenceDebouncer({ windowSize: 3, hysteresisMeters: 15 })
  );

  const [currentLayerId, setCurrentLayerId] = useState<string>('opentopomap');
  const [showLayerMenu, setShowLayerMenu] = useState<boolean>(false);
  const [isLocating, setIsLocating] = useState<boolean>(false);
  const [activeGeofenceBreaches, setActiveGeofenceBreaches] = useState<
    DebouncedGeofenceEvaluation[]
  >([]);

  const { toast } = useToast();
  const {
    setView,
    mapOverlays,
    removeMapOverlay,
    activeGroupId,
    groupsHook,
    routesHook,
  } = useAppContext();
  const routes = routesHook?.routes || [];
  const { groups } = groupsHook;
  const activeGroup = groups.find((g) => g.id === activeGroupId);
  const activeRoute = routes.find((r) => r.id === activeGroup?.routeId);

  const attachTileLayerWithFallback = useCallback(
    (
      mapInstance: L.Map,
      layerKey: keyof typeof MAP_LAYERS,
      visited: Set<string> = new Set()
    ) => {
      visited.add(layerKey);
      const layer = createTileLayer(layerKey);
      layer.addTo(mapInstance);
      activeTileLayerRef.current = layer;

      let tileFailures = 0;
      layer.on('tileerror', () => {
        tileFailures++;
        if (
          tileFailures === 5 &&
          mapRef.current &&
          activeTileLayerRef.current === layer
        ) {
          const nextFallback = TILE_FALLBACK_ORDER.find((id) => !visited.has(id));
          if (nextFallback) {
            try {
              mapRef.current.removeLayer(layer);
            } catch {
              // ignore removal race
            }
            attachTileLayerWithFallback(mapRef.current, nextFallback, visited);
            if (isMountedRef.current) {
              setCurrentLayerId(nextFallback);
              toast({
                title: 'Автопереключение слоя карты',
                description: `Сервер тайлов недоступен — активирован резервный слой «${MAP_LAYERS[nextFallback]?.shortName || nextFallback}».`,
              });
            }
          }
        }
      });

      return layer;
    },
    [toast]
  );

  const fitToActiveRouteOrHikers = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;

    const cleanRoutePath = sanitizePath(activeRoute?.path);
    if (cleanRoutePath.length > 0) {
      const bounds = L.latLngBounds(cleanRoutePath);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [48, 48], maxZoom: 15 });
        return;
      }
    }

    const activeHikers = activeGroup?.hikers || [];
    const validCoords: [number, number][] = [];
    activeHikers.forEach((h) => {
      const matches = h.coords?.match(/[-+]?\d*\.?\d+/g);
      if (matches && matches.length >= 2) {
        const lat = parseFloat(matches[0]);
        const lng = parseFloat(matches[1]);
        if (isValidLatLng(lat, lng)) {
          validCoords.push([lat, lng]);
        }
      }
    });

    if (validCoords.length > 0) {
      const bounds = L.latLngBounds(validCoords);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [56, 56], maxZoom: 14 });
        return;
      }
    }

    map.setView(DEFAULT_MAP_CENTER, 10);
  }, [activeRoute, activeGroup]);

  const handleLocateUser = useCallback(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      toast({
        title: 'Геолокация недоступна',
        description: 'Браузер не поддерживает определение координат GNSS.',
        variant: 'destructive',
      });
      return;
    }

    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!isMountedRef.current) return;
        setIsLocating(false);
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        if (!isValidLatLng(lat, lng)) return;
        const coords: [number, number] = [lat, lng];
        const map = mapRef.current;
        if (!map) return;

        if (userLocationMarkerRef.current) {
          userLocationMarkerRef.current.setLatLng(coords);
        } else {
          userLocationMarkerRef.current = L.marker(coords, {
            icon: mapLeafletKit.createUserLocationIcon(),
          })
            .bindTooltip(`Ваша позиция (±${Math.round(pos.coords.accuracy)} м)`)
            .addTo(map);
        }
        map.flyTo(coords, 14, { duration: 0.9 });
      },
      (err) => {
        if (!isMountedRef.current) return;
        setIsLocating(false);
        toast({
          title: 'Не удалось определить позицию',
          description:
            err.code === 1
              ? 'Разрешите доступ к геолокации в настройках браузера.'
              : err.code === 3
              ? 'Истекло время ожидания ответа GNSS. Попробуйте выйти на открытое место.'
              : 'Сигнал GNSS временно недоступен.',
          variant: 'destructive',
        });
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }, [toast]);

  // Reset auto-fit on active group change
  useEffect(() => {
    hasFittedBoundsRef.current = false;
  }, [activeGroupId]);

  // ResizeObserver prevents gray tiles on sidebar collapse or viewport resize
  useEffect(() => {
    if (!mapContainerRef.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      try {
        mapRef.current?.invalidateSize();
      } catch {
        // ignore resize race during unmount
      }
    });
    observer.observe(mapContainerRef.current);

    const timer1 = setTimeout(() => mapRef.current?.invalidateSize(), 150);
    const timer2 = setTimeout(() => mapRef.current?.invalidateSize(), 500);

    return () => {
      observer.disconnect();
      clearTimeout(timer1);
      clearTimeout(timer2);
    };
  }, []);

  // Initialize Leaflet map once
  useEffect(() => {
    isMountedRef.current = true;

    if (mapContainerRef.current && !mapRef.current) {
      if ((mapContainerRef.current as any)._leaflet_id) {
        delete (mapContainerRef.current as any)._leaflet_id;
      }

      const center: [number, number] = sanitizeLatLngTuple(centerOn) || DEFAULT_MAP_CENTER;

      const mapInstance = L.map(mapContainerRef.current, {
        attributionControl: true,
        zoomControl: true,
      }).setView(center, 10);

      mapRef.current = mapInstance;

      attachTileLayerWithFallback(mapInstance, 'opentopomap');

      const clusterGroup = (L as any).markerClusterGroup
        ? (L as any).markerClusterGroup({
            maxClusterRadius: 42,
            spiderfyOnMaxZoom: true,
            showCoverageOnHover: false,
            iconCreateFunction: (cluster: any) => {
              const count = cluster.getChildCount();
              return L.divIcon({
                html: `<div class="flex items-center justify-center w-8 h-8 rounded-lg bg-primary text-primary-foreground font-mono font-bold text-xs shadow-lg border-2 border-background ring-2 ring-primary/40">${count}</div>`,
                className: 'hiker-marker-cluster',
                iconSize: L.point(32, 32),
              });
            },
          })
        : L.layerGroup();

      clusterGroup.addTo(mapInstance);
      hikerClusterGroupRef.current = clusterGroup;

      requestAnimationFrame(() => {
        if (isMountedRef.current) {
          mapInstance.invalidateSize();
        }
      });
    }

    return () => {
      isMountedRef.current = false;
      if (mapRef.current) {
        drawnRoutesRef.current.forEach((bundle) => {
          bundle.group.clearLayers();
        });
        drawnRoutesRef.current.clear();
        drawnHikersRef.current.clear();

        if (userLocationMarkerRef.current) {
          userLocationMarkerRef.current.remove();
          userLocationMarkerRef.current = null;
        }

        if (hikerClusterGroupRef.current) {
          if (mapRef.current.hasLayer(hikerClusterGroupRef.current)) {
            mapRef.current.removeLayer(hikerClusterGroupRef.current);
          }
          if (typeof hikerClusterGroupRef.current.clearLayers === 'function') {
            hikerClusterGroupRef.current.clearLayers();
          }
          hikerClusterGroupRef.current = null;
        }

        if (safeRadiusCircleRef.current && mapRef.current) {
          if (mapRef.current.hasLayer(safeRadiusCircleRef.current)) {
            mapRef.current.removeLayer(safeRadiusCircleRef.current);
          }
          safeRadiusCircleRef.current = null;
        }

        overlayLayersRef.current.forEach((polygon) => {
          if (mapRef.current && mapRef.current.hasLayer(polygon)) {
            mapRef.current.removeLayer(polygon);
          }
        });
        overlayLayersRef.current.clear();

        overlayControlsRef.current.forEach((control) => {
          control.remove();
        });
        overlayControlsRef.current.clear();

        mapRef.current.remove();
        mapRef.current = null;
      }
      if (mapContainerRef.current && (mapContainerRef.current as any)._leaflet_id) {
        delete (mapContainerRef.current as any)._leaflet_id;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-fit once routes or activeGroup load
  useEffect(() => {
    if (
      !hasFittedBoundsRef.current &&
      !centerOn &&
      mapRef.current &&
      (routes.length > 0 || activeGroup)
    ) {
      fitToActiveRouteOrHikers();
      hasFittedBoundsRef.current = true;
    }
  }, [routes, activeGroup, centerOn, fitToActiveRouteOrHikers]);

  const handleLayerChange = (layerKey: string) => {
    if (!mapRef.current || currentLayerId === layerKey) return;

    if (activeTileLayerRef.current) {
      try {
        mapRef.current.removeLayer(activeTileLayerRef.current);
      } catch {
        // ignore
      }
    }

    attachTileLayerWithFallback(mapRef.current, layerKey as keyof typeof MAP_LAYERS);
    setCurrentLayerId(layerKey);
    setShowLayerMenu(false);
  };

  // Draw & update routes (including start/end markers when path changes)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const activeRoutes = (routes || []).filter((r) => !r.isArchived);
    const currentRouteIds = new Set(activeRoutes.map((r) => r.id));

    drawnRoutesRef.current.forEach((bundle, id) => {
      if (!currentRouteIds.has(id)) {
        bundle.group.clearLayers();
        if (map.hasLayer(bundle.group)) {
          map.removeLayer(bundle.group);
        }
        drawnRoutesRef.current.delete(id);
      }
    });

    activeRoutes.forEach((route) => {
      const cleanPath = sanitizePath(route.path);
      if (cleanPath.length === 0) return;

      const isRouteInActiveGroup = activeGroup?.routeId === route.id;
      const routeOptions: L.PolylineOptions = {
        color: isRouteInActiveGroup ? '#f59e0b' : '#10b981',
        weight: isRouteInActiveGroup ? 5 : 3.5,
        opacity: isRouteInActiveGroup ? 0.95 : 0.65,
        lineCap: 'round',
        lineJoin: 'round',
      };

      const existing = drawnRoutesRef.current.get(route.id);
      if (existing) {
        existing.polyline.setStyle(routeOptions);
        existing.polyline.setLatLngs(cleanPath);
        existing.startMarker.setLatLng(cleanPath[0]);
        existing.startMarker.setPopupContent(mapLeafletKit.createStartPopupContent(route, setView));

        if (cleanPath.length > 1) {
          const endPos = cleanPath[cleanPath.length - 1];
          if (existing.endMarker) {
            existing.endMarker.setLatLng(endPos);
            existing.endMarker.setPopupContent(mapLeafletKit.createEndPopupContent(route, mapRef));
          } else {
            const endMarker = L.marker(endPos, { icon: mapLeafletKit.createEndIcon() }).bindPopup(
              mapLeafletKit.createEndPopupContent(route, mapRef)
            );
            existing.group.addLayer(endMarker);
            existing.endMarker = endMarker;
          }
        }
      } else {
        const routeLayers = L.layerGroup();
        const polyline = L.polyline(cleanPath, routeOptions);
        routeLayers.addLayer(polyline);

        const startMarker = L.marker(cleanPath[0], {
          icon: mapLeafletKit.createStartIcon(),
        }).bindPopup(mapLeafletKit.createStartPopupContent(route, setView));
        routeLayers.addLayer(startMarker);

        let endMarker: L.Marker | undefined;
        if (cleanPath.length > 1) {
          endMarker = L.marker(cleanPath[cleanPath.length - 1], {
            icon: mapLeafletKit.createEndIcon(),
          }).bindPopup(mapLeafletKit.createEndPopupContent(route, mapRef));
          routeLayers.addLayer(endMarker);
        }

        routeLayers.addTo(map);
        drawnRoutesRef.current.set(route.id, {
          group: routeLayers,
          polyline,
          startMarker,
          endMarker,
        });
      }
    });
  }, [routes, setView, activeGroup]);

  // Draw hikers & evaluate debounced geofence
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const activeHikers = activeGroup?.hikers || [];
    const activeHikerIds = new Set(activeHikers.map((h) => h.id));
    const cleanActiveRoutePath = sanitizePath(activeRoute?.path);

    drawnHikersRef.current.forEach((layer, id) => {
      if (!activeHikerIds.has(id)) {
        if (hikerClusterGroupRef.current) {
          hikerClusterGroupRef.current.removeLayer(layer);
        } else if (map.hasLayer(layer)) {
          map.removeLayer(layer);
        }
        drawnHikersRef.current.delete(id);
      }
    });

    activeHikers.forEach((hiker) => {
      const coordsStr = hiker.coords;
      const matches = coordsStr?.match(/[-+]?\d*\.?\d+/g);
      if (matches && matches.length >= 2) {
        const lat = parseFloat(matches[0]);
        const lon = parseFloat(matches[1]);

        if (isValidLatLng(lat, lon)) {
          const position: [number, number] = [lat, lon];

          let navInfo: { crossTrack?: any; direction?: any } | undefined;
          if (cleanActiveRoutePath.length > 0) {
            const xtd = calculateCrossTrackDistance(position, cleanActiveRoutePath, 50);
            let dir: any;
            if (
              hiker.lastLocation?.heading !== undefined &&
              cleanActiveRoutePath.length >= 2
            ) {
              const segIdx = Math.min(xtd.segmentIndex, cleanActiveRoutePath.length - 2);
              const segBearing = calculateBearing(
                cleanActiveRoutePath[segIdx],
                cleanActiveRoutePath[segIdx + 1]
              );
              dir = evaluateMovementDirection(
                hiker.lastLocation.heading,
                segBearing,
                hiker.lastLocation.speed ?? 0
              );
            }
            navInfo = { crossTrack: xtd, direction: dir };
          }

          const popupContent = mapLeafletKit.createHikerPopupContent(
            hiker,
            activeGroup as Group,
            setView,
            navInfo
          );

          if (drawnHikersRef.current.has(hiker.id)) {
            const marker = drawnHikersRef.current.get(hiker.id) as L.Marker;
            marker.setLatLng(position);
            marker.setPopupContent(popupContent);
          } else {
            const marker = L.marker(position, { icon: mapLeafletKit.hikerIcon }).bindPopup(
              popupContent
            );

            if (hikerClusterGroupRef.current) {
              hikerClusterGroupRef.current.addLayer(marker);
            } else {
              marker.addTo(map);
            }
            drawnHikersRef.current.set(hiker.id, marker);
          }
        }
      }
    });

    const leaderHiker =
      activeHikers.find((h) => h.role === 'LEADER' || h.role === 'GUIDE') ||
      activeHikers[0];
    const safeRadius = activeGroup?.safeRadiusMeters || 500;
    const breaches: DebouncedGeofenceEvaluation[] = [];

    if (leaderHiker && leaderHiker.coords) {
      const leaderMatches = leaderHiker.coords.match(/[-+]?\d*\.?\d+/g);
      if (leaderMatches && leaderMatches.length >= 2) {
        const leaderLat = parseFloat(leaderMatches[0]);
        const leaderLng = parseFloat(leaderMatches[1]);

        if (isValidLatLng(leaderLat, leaderLng)) {
          activeHikers.forEach((hiker) => {
            if (hiker.id !== leaderHiker.id && hiker.coords) {
              const hMatch = hiker.coords.match(/[-+]?\d*\.?\d+/g);
              if (hMatch && hMatch.length >= 2) {
                const hLat = parseFloat(hMatch[0]);
                const hLng = parseFloat(hMatch[1]);
                if (isValidLatLng(hLat, hLng)) {
                  const evalRes = debouncerRef.current.evaluate(
                    hiker.id,
                    {
                      latitude: hLat,
                      longitude: hLng,
                      name: hiker.name,
                      timestamp: hiker.lastLocation?.timestamp,
                    },
                    { latitude: leaderLat, longitude: leaderLng },
                    safeRadius,
                    hiker.status === 'SOS'
                  );
                  if (evalRes.status === 'BREACH' && evalRes.isConfirmed) {
                    breaches.push(evalRes);
                  }
                }
              }
            }
          });

          const circleColor = breaches.length > 0 ? '#ef4444' : '#10b981';
          if (safeRadiusCircleRef.current) {
            safeRadiusCircleRef.current.setLatLng([leaderLat, leaderLng]);
            safeRadiusCircleRef.current.setRadius(safeRadius);
            safeRadiusCircleRef.current.setStyle({
              color: circleColor,
              fillColor: circleColor,
              fillOpacity: breaches.length > 0 ? 0.16 : 0.07,
              dashArray: '6, 6',
            });
          } else {
            const circle = L.circle([leaderLat, leaderLng], {
              radius: safeRadius,
              color: circleColor,
              fillColor: circleColor,
              fillOpacity: breaches.length > 0 ? 0.16 : 0.07,
              weight: 2,
              dashArray: '6, 6',
            })
              .bindTooltip(`Геозона безопасности: ${safeRadius} м`, {
                permanent: false,
                direction: 'top',
              })
              .addTo(map);
            safeRadiusCircleRef.current = circle;
          }
        }
      }
    } else if (safeRadiusCircleRef.current && map.hasLayer(safeRadiusCircleRef.current)) {
      map.removeLayer(safeRadiusCircleRef.current);
      safeRadiusCircleRef.current = null;
    }

    setActiveGeofenceBreaches(breaches);
  }, [activeGroup, activeRoute, setView]);

  // Center map on target coordinates
  useEffect(() => {
    const cleanCenter = sanitizeLatLngTuple(centerOn);
    if (mapRef.current && cleanCenter) {
      mapRef.current.setView(cleanCenter, 13);
    }
  }, [centerOn]);

  // Manage search area polygon overlays
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const currentOverlayIds = new Set(mapOverlays.map((o) => o.id));

    overlayLayersRef.current.forEach((polygon, id) => {
      if (!currentOverlayIds.has(id)) {
        if (map.hasLayer(polygon)) {
          map.removeLayer(polygon);
        }
        overlayLayersRef.current.delete(id);
      }
    });

    overlayControlsRef.current.forEach((control, id) => {
      if (!currentOverlayIds.has(id)) {
        control.remove();
        overlayControlsRef.current.delete(id);
      }
    });

    mapOverlays.forEach((overlay) => {
      if (!overlayLayersRef.current.has(overlay.id)) {
        const cleanPolygon = sanitizePath(overlay.polygon);
        if (overlay.type === 'searchArea' && cleanPolygon.length >= 3) {
          const polygon = L.polygon(cleanPolygon, {
            color: '#f59e0b',
            fillColor: '#f59e0b',
            fillOpacity: 0.24,
            weight: 2.5,
            dashArray: '6, 4',
          });

          const bounds = polygon.getBounds();
          if (bounds.isValid()) {
            map.fitBounds(bounds, { padding: [56, 56] });
          }

          const popupContainer = L.DomUtil.create('div', 'p-1 space-y-2 min-w-[200px]');
          const title = L.DomUtil.create(
            'div',
            'font-bold text-sm text-foreground',
            popupContainer
          );
          title.textContent = 'Сектор поиска SAR';

          const desc = L.DomUtil.create(
            'div',
            'text-xs text-muted-foreground',
            popupContainer
          );
          desc.textContent =
            'Расчётный сектор по последней координате, рельефу и погодным факторам.';

          const removeBtn = L.DomUtil.create(
            'button',
            'px-2.5 py-1.5 text-xs bg-destructive text-destructive-foreground font-semibold rounded-md hover:bg-destructive/90 cursor-pointer w-full mt-1',
            popupContainer
          );
          removeBtn.textContent = 'Удалить сектор поиска';
          L.DomEvent.on(removeBtn, 'click', (e) => {
            L.DomEvent.stop(e);
            removeMapOverlay(overlay.id);
          });

          polygon.bindPopup(popupContainer);
          polygon.addTo(map);
          overlayLayersRef.current.set(overlay.id, polygon);

          const removeControl = mapLeafletKit.createRemoveOverlayControl(overlay.id, removeMapOverlay);
          removeControl.addTo(map);
          overlayControlsRef.current.set(overlay.id, removeControl);
        }
      }
    });
  }, [mapOverlays, removeMapOverlay]);

  return (
    <div className="relative h-full w-full isolate z-0">
      <div ref={mapContainerRef} className="h-full w-full z-0" />

      {/* Unified Non-Overlapping Top Map HUD & Controls (Clear of Leaflet Zoom Controls) */}
      <div className="pointer-events-none absolute top-3 left-14 right-3 sm:top-4 sm:left-16 sm:right-4 z-[1000] flex items-start justify-between gap-2">
        {activeGroup ? (
          <button
            type="button"
            onClick={() => setView('tracker')}
            className="pointer-events-auto flex items-center gap-2 bg-card hover:bg-card/95 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl border border-border shadow-xl min-w-0 flex-1 max-w-[260px] sm:max-w-xs lg:max-w-md transition-all text-left group cursor-pointer"
            title={`Открыть трекер группы «${activeGroup.name}»`}
          >
            <div className="size-7 rounded-lg bg-primary/15 border border-primary/25 flex items-center justify-center text-primary shrink-0">
              <Users className="size-3.5 shrink-0" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs font-bold text-foreground truncate">
                  {activeGroup.name}
                </span>
                <span className="hidden md:inline-flex items-center gap-1 text-[10px] font-mono text-emerald-600 dark:text-emerald-400 shrink-0">
                  <ShieldCheck className="size-3 shrink-0" />
                  E2EE
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-mono tabular-nums truncate">
                <span className="shrink-0">{activeGroup.hikers?.length || 0} уч.</span>
                <span className="shrink-0">•</span>
                <span className="truncate">Радиус {activeGroup.safeRadiusMeters || 500}м</span>
                {activeRoute && (
                  <>
                    <span className="hidden lg:inline shrink-0">•</span>
                    <span className="hidden lg:inline truncate max-w-[140px]">
                      {activeRoute.distance}
                    </span>
                  </>
                )}
              </div>
            </div>
          </button>
        ) : (
          <div className="flex-1" />
        )}

        {/* Floating Map Controls (Top-Right) */}
        <div className="pointer-events-auto shrink-0 flex flex-col items-end gap-2">
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="icon"
              onClick={handleLocateUser}
              disabled={isLocating}
              className="size-9 rounded-xl shadow-xl bg-card hover:bg-muted border border-border text-foreground shrink-0"
              title="Определить моё местоположение (GNSS)"
            >
              {isLocating ? (
                <Loader2 className="size-4 animate-spin text-primary shrink-0" />
              ) : (
                <Crosshair className="size-4 text-primary shrink-0" />
              )}
              <span className="sr-only">Моё местоположение</span>
            </Button>

            <Button
              variant="secondary"
              size="sm"
              onClick={fitToActiveRouteOrHikers}
              className="h-9 w-9 lg:w-auto px-0 lg:px-3 rounded-xl shadow-xl bg-card hover:bg-muted border border-border gap-1.5 text-xs font-semibold text-foreground shrink-0"
              title="Показать всю группу и активный маршрут"
            >
              <Navigation className="size-3.5 text-primary shrink-0" />
              <span className="hidden lg:inline">К маршруту</span>
            </Button>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowLayerMenu((v) => !v)}
              className={cn(
                'h-9 w-9 lg:w-auto px-0 lg:px-3 rounded-xl shadow-xl bg-card hover:bg-muted border gap-1.5 text-xs font-semibold text-foreground shrink-0',
                showLayerMenu ? 'border-primary ring-2 ring-primary/30' : 'border-border'
              )}
              title="Переключить картографическую подложку"
            >
              <Layers className="size-3.5 text-primary shrink-0" />
              <span className="hidden lg:inline">
                {MAP_LAYERS[currentLayerId]?.shortName || 'Слои'}
              </span>
            </Button>
          </div>

          {showLayerMenu && (
            <div className="w-[calc(100vw-24px)] max-w-xs sm:w-80 p-3 rounded-xl shadow-2xl bg-card border border-border space-y-2.5 animate-fade-in">
              <div className="flex items-center justify-between pb-2 border-b border-border">
                <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Mountain className="size-4 text-primary shrink-0" />
                  Картографические слои
                </span>
                <button
                  type="button"
                  onClick={() => setShowLayerMenu(false)}
                  className="p-1 rounded-md text-foreground/70 hover:text-foreground hover:bg-muted"
                  aria-label="Закрыть меню слоёв"
                >
                  <X className="size-3.5" />
                </button>
              </div>

              <div className="space-y-1.5">
                {Object.values(MAP_LAYERS).map((layer) => {
                  const isActive = currentLayerId === layer.id;
                  return (
                    <button
                      key={layer.id}
                      type="button"
                      onClick={() => handleLayerChange(layer.id)}
                      className={cn(
                        'w-full text-left p-2.5 rounded-lg transition-all text-xs flex flex-col gap-1 border cursor-pointer',
                        isActive
                          ? 'bg-primary/15 border-primary/50 text-foreground shadow-sm'
                          : 'bg-muted/80 hover:bg-muted border-border/60 text-foreground'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground flex items-center gap-1.5">
                          {isActive && <Check className="size-3.5 text-primary shrink-0" />}
                          {layer.name}
                        </span>
                        {layer.isTopographic && (
                          <Badge
                            variant="outline"
                            className="text-[10px] py-0 px-1.5 font-mono bg-primary/15 text-primary border-primary/35 shrink-0"
                          >
                            DEM
                          </Badge>
                        )}
                      </div>
                      <span className="text-[11px] text-foreground/85 leading-snug">
                        {layer.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Geofence Breach Warning Banner */}
      {activeGeofenceBreaches.length > 0 && (
        <div
          role="alert"
          className="absolute top-[74px] sm:top-20 left-1/2 -translate-x-1/2 z-[1000] flex items-center gap-2 bg-destructive text-destructive-foreground px-4 py-2 rounded-xl border border-destructive shadow-xl max-w-[92vw] sm:max-w-lg"
        >
          <AlertTriangle className="size-4 shrink-0 animate-pulse" />
          <span className="text-xs font-semibold truncate">
            {activeGeofenceBreaches[0].message}
          </span>
        </div>
      )}
    </div>
  );
}
