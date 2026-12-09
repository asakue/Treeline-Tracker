import L from 'leaflet';
import type { Route } from '@/entities/route';
import type { Hiker, Group } from '@/entities/group';
import type { View } from '@/entities/app';
import type { CrossTrackEvaluation, DirectionEvaluation } from '@/core/domain/types';

function createHikerIcon(): L.Icon {
  return typeof window !== 'undefined'
    ? L.icon({
        iconUrl: '/hiker-icon.svg',
        iconSize: [32, 32],
        iconAnchor: [16, 16],
        popupAnchor: [0, -16],
      })
    : ({} as L.Icon);
}

function createStartIcon(): L.DivIcon {
  return typeof window !== 'undefined'
    ? L.divIcon({
        className: 'custom-route-marker-a',
        html: `<div style="background:#10b981;color:#052e16;font-weight:800;width:28px;height:28px;border-radius:8px;border:2px solid #ffffff;display:flex;align-items:center;justify-content:center;font-size:12px;font-family:var(--font-mono),monospace;box-shadow:0 4px 12px rgba(0,0,0,0.45);cursor:pointer;">A</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      })
    : ({} as L.DivIcon);
}

function createEndIcon(): L.DivIcon {
  return typeof window !== 'undefined'
    ? L.divIcon({
        className: 'custom-route-marker-b',
        html: `<div style="background:#ef4444;color:#ffffff;font-weight:800;width:28px;height:28px;border-radius:8px;border:2px solid #ffffff;display:flex;align-items:center;justify-content:center;font-size:12px;font-family:var(--font-mono),monospace;box-shadow:0 4px 12px rgba(0,0,0,0.45);cursor:pointer;">B</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      })
    : ({} as L.DivIcon);
}

function createUserLocationIcon(): L.DivIcon {
  return typeof window !== 'undefined'
    ? L.divIcon({
        className: 'custom-user-gps-marker',
        html: `<div style="position:relative;width:20px;height:20px;display:flex;align-items:center;justify-content:center;"><div style="position:absolute;inset:-4px;border-radius:9999px;background:rgba(56,189,248,0.3);border:1px solid rgba(56,189,248,0.6);"></div><div style="width:12px;height:12px;border-radius:9999px;background:#0ea5e9;border:2.5px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.4);"></div></div>`,
        iconSize: [20, 20],
        iconAnchor: [10, 10],
      })
    : ({} as L.DivIcon);
}

function appendMetricCell(parent: HTMLElement, label: string, value: string, mono = false): void {
  const cell = L.DomUtil.create('div', 'bg-muted/60 rounded px-2 py-1', parent);
  L.DomUtil.create('div', 'text-[10px] text-muted-foreground', cell).textContent = label;
  const valClass = mono
    ? 'font-semibold text-foreground font-mono text-[11px]'
    : 'font-semibold text-foreground text-[11px]';
  L.DomUtil.create('div', valClass, cell).textContent = value;
}

function createStartPopupContent(
  route: Route,
  _setView: (view: View, props?: any) => void
): HTMLElement {
  const container = L.DomUtil.create('div', 'space-y-2 min-w-[200px] p-1');

  const header = L.DomUtil.create('div', 'border-b border-border pb-1.5', container);
  const tag = L.DomUtil.create(
    'div',
    'text-[10px] font-mono uppercase tracking-wider text-emerald-500 font-semibold',
    header
  );
  tag.textContent = 'СТАРТ МАРШРУТА';
  const title = L.DomUtil.create('div', 'font-bold text-sm text-foreground leading-snug', header);
  title.textContent = route.name;

  const grid = L.DomUtil.create('div', 'grid grid-cols-2 gap-1.5 text-xs', container);
  const metrics: Array<[string, string]> = [
    ['Сложность', route.difficulty || '—'],
    ['Дистанция', route.distance || '—'],
    ['Время', route.time || '—'],
    ['Высота', route.altitude || '—'],
  ];
  metrics.forEach(([label, val]) => appendMetricCell(grid, label, val, true));

  return container;
}

function createEndPopupContent(
  route: Route,
  mapRef: React.MutableRefObject<L.Map | null>
): HTMLElement {
  const container = L.DomUtil.create('div', 'space-y-2 min-w-[180px] p-1');
  const tag = L.DomUtil.create(
    'div',
    'text-[10px] font-mono uppercase tracking-wider text-rose-500 font-semibold',
    container
  );
  tag.textContent = 'ФИНИШ МАРШРУТА';

  const title = L.DomUtil.create('div', 'font-bold text-sm text-foreground', container);
  title.textContent = route.name;

  const button = L.DomUtil.create(
    'button',
    'w-full mt-1 px-2.5 py-1.5 rounded-md bg-primary/15 hover:bg-primary/25 text-primary text-xs font-semibold cursor-pointer transition-colors text-center',
    container
  );
  button.textContent = 'Перейти к точке старта';
  L.DomEvent.on(button, 'click', (e) => {
    L.DomEvent.stop(e);
    if (mapRef.current && route.path.length > 0) {
      mapRef.current.setView(route.path[0], 13);
    }
  });

  return container;
}

function formatPrivacyModeLabel(privacyMode?: Hiker['privacyMode']): string {
  if (privacyMode === 'REDUCED') return 'Сетка 200м (Reduced)';
  if (privacyMode === 'STEALTH') return 'Вне эфира (Stealth)';
  return 'Точный GNSS (~5м)';
}

function createHikerPopupContent(
  hiker: Hiker,
  group: Group,
  setView: (view: View, props?: any) => void,
  navigationInfo?: {
    crossTrack?: CrossTrackEvaluation;
    direction?: DirectionEvaluation;
  }
): HTMLElement {
  const container = L.DomUtil.create('div', 'space-y-2 min-w-[220px] p-1');

  const headerDiv = L.DomUtil.create(
    'div',
    'flex items-center justify-between gap-2 border-b border-border pb-1.5',
    container
  );
  const title = L.DomUtil.create('div', 'font-bold text-sm text-foreground truncate', headerDiv);
  title.textContent = hiker.name;

  const badge = L.DomUtil.create(
    'span',
    'text-[10px] font-mono bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 px-1.5 py-0.5 rounded font-semibold shrink-0',
    headerDiv
  );
  badge.textContent = hiker.keyFingerprint || 'Ed25519';
  badge.title = 'Цифровая подпись Ed25519 проверена';

  const meta = L.DomUtil.create('div', 'grid grid-cols-2 gap-1.5 text-xs', container);
  appendMetricCell(meta, 'Статус', hiker.status || 'На тропе');
  appendMetricCell(meta, 'Заряд', `${hiker.battery}%`, true);

  const privDiv = L.DomUtil.create('div', 'text-[11px] text-muted-foreground', container);
  privDiv.textContent = `Приватность: ${formatPrivacyModeLabel(hiker.privacyMode)}`;

  if (navigationInfo?.crossTrack) {
    const xtd = navigationInfo.crossTrack;
    if (xtd.isOffTrack) {
      const sideText = xtd.side === 'LEFT' ? 'влево' : xtd.side === 'RIGHT' ? 'вправо' : '';
      const xtdDiv = L.DomUtil.create(
        'div',
        'text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-500/15 px-2 py-1 rounded border border-amber-500/30',
        container
      );
      xtdDiv.textContent = `Сход с трека: ${Math.round(xtd.crossTrackDistanceMeters)} м ${sideText}`.trim();
    } else {
      const progDiv = L.DomUtil.create(
        'div',
        'text-[11px] text-emerald-600 dark:text-emerald-400 font-medium font-mono',
        container
      );
      progDiv.textContent = `Прогресс: ${xtd.progressPercentage}% (ост. ${(xtd.remainingMeters / 1000).toFixed(1)} км)`;
    }
  }

  if (navigationInfo?.direction?.isMovingBackwards && navigationInfo.direction.confidence > 0.3) {
    const revDiv = L.DomUtil.create(
      'div',
      'text-[11px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/15 px-2 py-1 rounded border border-rose-500/30',
      container
    );
    revDiv.textContent = 'Движение против направления трека';
  }

  const updDiv = L.DomUtil.create('div', 'text-[10px] text-muted-foreground font-mono', container);
  updDiv.textContent = `Обновлено: ${hiker.lastUpdate}`;

  const btn = L.DomUtil.create(
    'button',
    'w-full px-2.5 py-1.5 rounded-md bg-primary/15 hover:bg-primary/25 text-primary text-xs font-semibold cursor-pointer transition-colors text-center',
    container
  );
  btn.textContent = 'Открыть чат группы';
  L.DomEvent.on(btn, 'click', (e) => {
    L.DomEvent.stop(e);
    setView('chat', { groupId: group.id });
  });

  return container;
}

function createRemoveOverlayControl(
  id: string,
  removeMapOverlay: (id: string) => void
): L.Control {
  const CustomControl = L.Control.extend({
    onAdd: function () {
      const container = L.DomUtil.create('div', 'leaflet-bar leaflet-control');
      container.style.backgroundColor = 'hsl(var(--card))';
      container.style.border = '1px solid hsl(var(--border))';
      container.style.width = '34px';
      container.style.height = '34px';
      container.style.display = 'flex';
      container.style.alignItems = 'center';
      container.style.justifyContent = 'center';
      container.style.cursor = 'pointer';
      container.style.borderRadius = '8px';
      container.title = 'Удалить зону поиска';
      container.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;

      L.DomEvent.on(container, 'click', (e) => {
        L.DomEvent.stop(e);
        removeMapOverlay(id);
      });

      return container;
    },
    onRemove: function () {},
  });
  return new CustomControl({ position: 'topleft' }) as unknown as L.Control;
}

export const mapLeafletKit = {
  hikerIcon: createHikerIcon(),
  createStartIcon,
  createEndIcon,
  createUserLocationIcon,
  createStartPopupContent,
  createEndPopupContent,
  createHikerPopupContent,
  createRemoveOverlayControl,
};
