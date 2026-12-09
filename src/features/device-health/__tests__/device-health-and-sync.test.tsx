import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { BatteryDeviceHealth, PendingSyncQueue } from '@/features/device-health';
import { TransportManager, ChaosSimulator } from '@/core/transport';

const mockToast = vi.fn();
vi.mock('@/shared/ui/feedback/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

describe('BatteryDeviceHealth & PendingSyncQueue Components', () => {
  const originalGetBattery = (navigator as unknown as { getBattery?: unknown }).getBattery;
  const originalFetch = global.fetch;
  const originalNotification = (window as unknown as { Notification?: unknown }).Notification;

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    ChaosSimulator.resetToNormal();
    TransportManager.clearQueue();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: 'ok' }),
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'getBattery', {
      configurable: true,
      writable: true,
      value: originalGetBattery,
    });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      writable: true,
      value: originalNotification,
    });
    global.fetch = originalFetch;
    ChaosSimulator.resetToNormal();
    TransportManager.clearQueue();
  });

  describe('BatteryDeviceHealth', () => {
    it('displays current battery level, drain history chart, and trail recharge estimate when healthy', async () => {
      const mockBattery = Object.assign(new EventTarget(), {
        level: 0.78,
        charging: false,
        chargingTime: Infinity,
        dischargingTime: 7200,
      });

      Object.defineProperty(navigator, 'getBattery', {
        configurable: true,
        writable: true,
        value: vi.fn().mockResolvedValue(mockBattery),
      });

      render(<BatteryDeviceHealth />);

      await waitFor(() => {
        expect(screen.getByTestId('device-battery-level')).toHaveTextContent('78%');
      });

      expect(screen.queryByTestId('low-battery-warning')).not.toBeInTheDocument();
      expect(screen.getByText('Норма')).toBeInTheDocument();
      expect(screen.getByTestId('battery-drain-chart')).toBeInTheDocument();
      expect(screen.getByText(/Динамика разряда/i)).toBeInTheDocument();
      expect(screen.getByTestId('battery-recharge-estimate')).toHaveTextContent(/До 10% резерва/i);
    });

    it('uses recorded multi-hour battery drain telemetry from storage when available', async () => {
      const now = Date.now();
      window.localStorage.setItem(
        'treeline_battery_drain_history',
        JSON.stringify([
          { timestamp: now - 3 * 60 * 60 * 1000, level: 90, charging: false },
          { timestamp: now - 2 * 60 * 60 * 1000, level: 82, charging: false },
          { timestamp: now - 1 * 60 * 60 * 1000, level: 74, charging: false },
        ])
      );

      const mockBattery = Object.assign(new EventTarget(), {
        level: 0.66,
        charging: false,
        chargingTime: Infinity,
        dischargingTime: Infinity,
      });

      Object.defineProperty(navigator, 'getBattery', {
        configurable: true,
        writable: true,
        value: vi.fn().mockResolvedValue(mockBattery),
      });

      render(<BatteryDeviceHealth />);

      await waitFor(() => {
        expect(screen.getByTestId('device-battery-level')).toHaveTextContent('66%');
      });

      const chartBlock = screen.getByTestId('battery-drain-chart');
      expect(chartBlock).toHaveTextContent('Телеметрия');
      expect(chartBlock).toHaveTextContent('~8%/ч');
    });

    it('shows low-battery visual warning when level is <= 20% and not charging', async () => {
      const mockBattery = Object.assign(new EventTarget(), {
        level: 0.14,
        charging: false,
        chargingTime: Infinity,
        dischargingTime: 1800,
      });

      Object.defineProperty(navigator, 'getBattery', {
        configurable: true,
        writable: true,
        value: vi.fn().mockResolvedValue(mockBattery),
      });

      render(<BatteryDeviceHealth />);

      await waitFor(() => {
        expect(screen.getByTestId('device-battery-level')).toHaveTextContent('14%');
      });

      const warning = screen.getByTestId('low-battery-warning');
      expect(warning).toBeInTheDocument();
      expect(warning).toHaveTextContent('Предупреждение: низкий заряд батареи');
    });

    it('enables low-battery push notifications toggle and dispatches alert when battery is low', async () => {
      const notificationSpy = vi.fn();
      const MockNotification = Object.assign(
        function (this: unknown, title: string, options?: NotificationOptions) {
          notificationSpy(title, options);
        },
        {
          permission: 'default' as NotificationPermission,
          requestPermission: vi.fn().mockImplementation(async () => {
            MockNotification.permission = 'granted';
            return 'granted';
          }),
        }
      );

      Object.defineProperty(window, 'Notification', {
        configurable: true,
        writable: true,
        value: MockNotification,
      });

      const mockBattery = Object.assign(new EventTarget(), {
        level: 0.16,
        charging: false,
        chargingTime: Infinity,
        dischargingTime: 2400,
      });

      Object.defineProperty(navigator, 'getBattery', {
        configurable: true,
        writable: true,
        value: vi.fn().mockResolvedValue(mockBattery),
      });

      render(<BatteryDeviceHealth />);

      await waitFor(() => {
        expect(screen.getByTestId('device-battery-level')).toHaveTextContent('16%');
      });

      const toggle = screen.getByTestId('low-battery-push-toggle');
      expect(toggle).toHaveAttribute('aria-checked', 'false');

      fireEvent.click(toggle);

      await waitFor(() => {
        expect(MockNotification.requestPermission).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('low-battery-push-status')).toHaveTextContent('Активно (фон)');
      });

      await waitFor(() => {
        expect(notificationSpy).toHaveBeenCalledWith(
          expect.stringContaining('16%'),
          expect.objectContaining({ tag: 'treeline-low-battery' })
        );
      });
    });

    it('handles denied notification permission gracefully on toggle', async () => {
      const MockNotification = Object.assign(vi.fn(), {
        permission: 'default' as NotificationPermission,
        requestPermission: vi.fn().mockResolvedValue('denied'),
      });

      Object.defineProperty(window, 'Notification', {
        configurable: true,
        writable: true,
        value: MockNotification,
      });

      Object.defineProperty(navigator, 'getBattery', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      render(<BatteryDeviceHealth />);

      const toggle = screen.getByTestId('low-battery-push-toggle');
      fireEvent.click(toggle);

      await waitFor(() => {
        expect(screen.getByTestId('low-battery-push-status')).toHaveTextContent('Заблокировано');
      });
      expect(toggle).toHaveAttribute('aria-checked', 'false');
    });

    it('hides low-battery warning when device is actively charging', async () => {
      const mockBattery = Object.assign(new EventTarget(), {
        level: 0.12,
        charging: true,
        chargingTime: 3600,
        dischargingTime: Infinity,
      });

      Object.defineProperty(navigator, 'getBattery', {
        configurable: true,
        writable: true,
        value: vi.fn().mockResolvedValue(mockBattery),
      });

      render(<BatteryDeviceHealth />);

      await waitFor(() => {
        expect(screen.getByTestId('device-battery-level')).toHaveTextContent('12%');
      });

      expect(screen.queryByTestId('low-battery-warning')).not.toBeInTheDocument();
      expect(screen.getByText('Зарядка')).toBeInTheDocument();
      expect(screen.getByTestId('battery-recharge-estimate')).toHaveTextContent(
        'Устройство на зарядке'
      );
    });

    it('renders graceful fallback when Web Battery API is unsupported', async () => {
      Object.defineProperty(navigator, 'getBattery', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      render(<BatteryDeviceHealth />);

      await waitFor(() => {
        expect(screen.getByText('Недоступно в браузере')).toBeInTheDocument();
      });
      expect(screen.getByTestId('device-battery-level')).toHaveTextContent('—');
      expect(screen.queryByTestId('battery-drain-chart')).not.toBeInTheDocument();
    });
  });

  describe('PendingSyncQueue', () => {
    it('shows zero pending packets, stable sparkline indicator, and synced status when queue is empty', async () => {
      render(<PendingSyncQueue />);

      expect(screen.getByTestId('pending-sync-count')).toHaveTextContent('0');
      expect(
        screen.getByText(/Все локальные пакеты синхронизированы/i)
      ).toBeInTheDocument();

      await waitFor(() => {
        expect(screen.getByTestId('sync-queue-sparkline')).toBeInTheDocument();
      });
      expect(screen.getByTestId('sync-bottleneck-badge')).toHaveTextContent('Канал стабилен');
    });

    it('tracks unsynced volume bottleneck in sparkline and displays specific pending data types, then flushes when online', async () => {
      ChaosSimulator.updateConfig({
        forceOfflineInternet: true,
        forceOfflineMesh: true,
      });

      // Queue 3 photos
      for (let i = 0; i < 3; i++) {
        await TransportManager.sendPacket({
          type: 'PHOTO_UPLOAD',
          priority: 'NORMAL',
          timestamp: Date.now(),
          payload: { mediaType: 'photo', fileName: `trail-${i}.jpg` },
        });
      }

      // Queue 5 GPS breadcrumbs
      for (let i = 0; i < 5; i++) {
        await TransportManager.sendPacket({
          type: 'LOCATION_UPDATE',
          priority: 'NORMAL',
          timestamp: Date.now(),
          payload: { lat: 43.355 + i * 0.001, lon: 42.439 },
        });
      }

      // Queue 1 chat message
      await TransportManager.sendPacket({
        type: 'CHAT_MESSAGE',
        priority: 'NORMAL',
        timestamp: Date.now(),
        payload: { text: 'Прошли перевал' },
      });

      // Queue 2 SOS alerts
      for (let i = 0; i < 2; i++) {
        await TransportManager.sendPacket({
          type: 'SOS_ALERT',
          priority: 'EMERGENCY_SOS',
          timestamp: Date.now(),
          payload: { message: `SOS #${i + 1}` },
        });
      }

      render(<PendingSyncQueue />);

      await waitFor(() => {
        expect(screen.getByTestId('pending-sync-count')).toHaveTextContent('11');
      });

      expect(screen.getByTestId('sync-queue-sparkline')).toHaveTextContent('Пик: 11 пак.');
      expect(screen.getByTestId('sync-bottleneck-badge')).toHaveTextContent('Узкое место сети');

      const list = screen.getByTestId('pending-sync-types-list');
      expect(list).toBeInTheDocument();
      expect(screen.getByTestId('pending-type-PHOTOS')).toHaveTextContent('3 фото');
      expect(screen.getByTestId('pending-type-GPS_BREADCRUMBS')).toHaveTextContent(
        '5 GPS-точек маршрута'
      );
      expect(screen.getByTestId('pending-type-MESSAGES')).toHaveTextContent('1 сообщение');
      expect(screen.getByTestId('pending-type-SOS_ALERTS')).toHaveTextContent('2 сигнала SOS');

      // Restore connection -> TransportManager auto-flushes queue
      ChaosSimulator.updateConfig({
        forceOfflineInternet: false,
        forceOfflineMesh: false,
      });

      await waitFor(() => {
        expect(screen.getByTestId('pending-sync-count')).toHaveTextContent('0');
      });
      expect(screen.getByTestId('sync-bottleneck-badge')).toHaveTextContent('Канал стабилен');
    });

    it('allows clearing queued local-only packets manually', async () => {
      ChaosSimulator.updateConfig({
        forceOfflineInternet: true,
        forceOfflineMesh: true,
      });

      await TransportManager.sendPacket({
        type: 'ROUTE_SYNC',
        priority: 'NORMAL',
        timestamp: Date.now(),
        payload: { routeId: 'r-1' },
      });

      render(<PendingSyncQueue />);

      await waitFor(() => {
        expect(screen.getByTestId('pending-sync-count')).toHaveTextContent('1');
      });

      expect(screen.getByTestId('pending-type-ROUTES')).toHaveTextContent('1 маршрут');

      const clearBtn = screen.getByRole('button', { name: /очистить буфер/i });
      fireEvent.click(clearBtn);

      await waitFor(() => {
        expect(screen.getByTestId('pending-sync-count')).toHaveTextContent('0');
      });
    });
  });
});
