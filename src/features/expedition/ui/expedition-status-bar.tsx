'use client';

import { useState, useEffect, useRef } from 'react';
import {
  ShieldCheck,
  User,
  Shield,
  Siren,
  Sliders,
  Terminal,
  ChevronDown,
  Sun,
  Moon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { Button } from '@/shared/ui/primitives/button';
import { TransportManager } from '@/core/transport';
import { ChaosSimulator, type ChaosConfig } from '@/core/transport/chaos-simulator';
import { AuditLogger } from '@/core/transport/audit-logger';
import { Rbac, ROLE_PERMISSIONS, type AuthSession } from '@/core/security/rbac-service';
import type { UserRole, AuditLogEntry } from '@/core/domain/types';
import type { TransportStatus } from '@/core/transport/interfaces';
import { LocationFilter } from '@/core/location';
import { TelemetryIndicators } from './telemetry-indicators';
import { AuthModal } from '@/features/auth';
import { ChaosDialog } from './chaos-dialog';
import { AuditLogDialog } from './audit-log-dialog';
import { DemoModeToggle } from '@/features/demo-mode';
import { RoleActionHud } from './role-action-hud';
import { cn } from '@/shared/lib/utils';

const SSR_DEFAULT_TRANSPORT_STATUS: TransportStatus = {
  activeChannel: 'INTERNET',
  isInternetOnline: true,
  isMeshOnline: true,
  queuedCount: 0,
  totalPacketsSent: 0,
  totalPacketsDropped: 0,
  meshSignalDbm: -82,
};

const SSR_DEFAULT_SESSION: AuthSession = {
  uid: 'guest',
  email: null,
  displayName: 'Турист',
  isAnonymous: true,
  role: 'hiker',
  isMfaVerified: false,
  tokenExpiry: 0,
  provider: 'anonymous',
};

const SSR_DEFAULT_CHAOS_CONFIG: ChaosConfig = {
  forceOfflineInternet: false,
  forceOfflineMesh: false,
  packetDropRate: 0,
  latencyMs: 150,
  batteryOverride: null,
};

export default function ExpeditionStatusBar() {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  const [transportStatus, setTransportStatus] = useState<TransportStatus>(
    SSR_DEFAULT_TRANSPORT_STATUS
  );
  const [session, setSession] = useState<AuthSession>(SSR_DEFAULT_SESSION);
  const [chaosConfig, setChaosConfig] = useState<ChaosConfig>(SSR_DEFAULT_CHAOS_CONFIG);

  // GPS state with deadband filtering (use ref to avoid re-subscribing watchPosition on every fix)
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);
  const hasGpsFixRef = useRef(false);
  const locationFilterRef = useRef<LocationFilter>(
    new LocationFilter({ deadbandMeters: 5, minIntervalMs: 5000, adaptiveBatterySavings: true })
  );

  // Battery state
  const [batteryLevel, setBatteryLevel] = useState<number>(88);
  const [isCharging, setIsCharging] = useState<boolean>(false);

  // Modal dialog states
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isChaosModalOpen, setIsChaosModalOpen] = useState(false);
  const [isAuditModalOpen, setIsAuditModalOpen] = useState(false);

  // Audit entries state (hydrated on client mount to prevent SSR mismatch)
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Subscriptions to core services (hydrate from client storage after mount)
  useEffect(() => {
    const initialChaos = ChaosSimulator.getConfig();
    setChaosConfig(initialChaos);
    if (initialChaos.batteryOverride !== null) {
      setBatteryLevel(initialChaos.batteryOverride);
    }
    setAuditEntries(AuditLogger.getEntries());

    const unsubTransport = TransportManager.subscribe((status) => {
      setTransportStatus(status);
    });
    const unsubRbac = Rbac.subscribe((sess) => {
      setSession(sess);
    });
    const unsubChaos = ChaosSimulator.subscribe((cfg) => {
      setChaosConfig(cfg);
      if (cfg.batteryOverride !== null) {
        setBatteryLevel(cfg.batteryOverride);
      }
    });
    const unsubAudit = AuditLogger.subscribe(() => {
      setAuditEntries(AuditLogger.getEntries());
    });

    return () => {
      unsubTransport();
      unsubRbac();
      unsubChaos();
      unsubAudit();
    };
  }, []);

  // Battery API integration with proper event listener cleanup
  useEffect(() => {
    let isMounted = true;
    let batteryObj: any = null;
    const handleBatteryChange = () => {
      if (!isMounted || !batteryObj) return;
      if (ChaosSimulator.getConfig().batteryOverride === null) {
        setBatteryLevel(Math.round(batteryObj.level * 100));
        setIsCharging(Boolean(batteryObj.charging));
      }
    };

    const batteryApi = (
      navigator as Navigator & {
        getBattery?: () => Promise<{
          level: number;
          charging: boolean;
          addEventListener: (event: string, handler: () => void) => void;
        }>;
      }
    ).getBattery;

    if (typeof navigator !== 'undefined' && typeof batteryApi === 'function') {
      batteryApi
        .call(navigator)
        .then((battery) => {
          if (!isMounted) return;
          batteryObj = battery;
          handleBatteryChange();
          battery.addEventListener('levelchange', handleBatteryChange);
          battery.addEventListener('chargingchange', handleBatteryChange);
        })
        .catch(() => {});
    }

    return () => {
      isMounted = false;
      if (batteryObj) {
        batteryObj.removeEventListener('levelchange', handleBatteryChange);
        batteryObj.removeEventListener('chargingchange', handleBatteryChange);
      }
    };
  }, []);

  // Geolocation watch (stable subscription — never restarts on coordinate updates)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return;

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const raw = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          acc: Math.round(pos.coords.accuracy),
        };
        const filter = locationFilterRef.current;
        const evaluation = filter.evaluateTransmission({
          latitude: raw.lat,
          longitude: raw.lng,
          accuracy: raw.acc,
          timestamp: pos.timestamp,
        });

        if (evaluation.shouldTransmit || !hasGpsFixRef.current) {
          hasGpsFixRef.current = true;
          setGpsCoords({ lat: raw.lat, lng: raw.lng });
          setGpsAccuracy(raw.acc);
        }
      },
      (err) => {
        console.warn('[ExpeditionStatusBar] Geolocation notice:', err.message);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [session.uid]);

  const getRoleIcon = (role: UserRole) => {
    switch (role) {
      case 'hiker':
        return User;
      case 'guide':
        return ShieldCheck;
      case 'rescuer':
        return Siren;
      case 'admin':
        return Shield;
      default:
        return User;
    }
  };

  const RoleIcon = getRoleIcon(session.role);
  const isChaosActive =
    chaosConfig.forceOfflineInternet ||
    chaosConfig.forceOfflineMesh ||
    chaosConfig.packetDropRate > 0;

  return (
    <>
      <header className="h-12 bg-card/95 backdrop-blur-md border-b border-border px-2 sm:px-4 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 z-30 select-none min-w-0 overflow-hidden">
        {/* Left Telemetry: Active Channel, GPS, Battery */}
        <TelemetryIndicators
          transportStatus={transportStatus}
          gpsAccuracy={gpsAccuracy}
          gpsCoords={gpsCoords}
          batteryLevel={batteryLevel}
          isCharging={isCharging}
        />

        {/* Center Contextual Role Operations HUD */}
        <div className="hidden xl:flex items-center min-w-0 shrink">
          <RoleActionHud
            onOpenChaos={() => setIsChaosModalOpen(true)}
            onOpenAudit={() => setIsAuditModalOpen(true)}
          />
        </div>

        {/* Right Controls: Role Switcher, Theme Toggle, Diagnostics, Audit */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setIsAuthModalOpen(true)}
            className="h-8 px-2 sm:px-2.5 text-xs gap-1.5 border-border bg-secondary/40 hover:bg-secondary text-foreground font-medium shrink-0"
            title="Профиль, безопасность и полномочия текущей роли"
          >
            <RoleIcon className="size-3.5 text-primary shrink-0" />
            <span className="hidden xs:inline max-w-[76px] sm:max-w-none truncate">
              {ROLE_PERMISSIONS[session.role].label.split(' ')[0]}
            </span>
            <ChevronDown className="size-3 text-muted-foreground hidden sm:inline shrink-0" />
          </Button>

          {mounted && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
              className="size-8 text-muted-foreground hover:text-foreground shrink-0"
              title={
                resolvedTheme === 'dark'
                  ? 'Переключить на дневной режим (Glacier Light)'
                  : 'Переключить на ночной режим (Alpine Night)'
              }
            >
              {resolvedTheme === 'dark' ? (
                <Sun className="size-4 shrink-0" />
              ) : (
                <Moon className="size-4 shrink-0" />
              )}
              <span className="sr-only">Переключить тему</span>
            </Button>
          )}

          <DemoModeToggle />

          {/* Operator-only tools: hidden for roles without the capability (ADR-021). */}
          {Rbac.hasPermission('canAccessChaosSimulator') && (
            <Button
              variant={isChaosActive ? 'destructive' : 'ghost'}
              size="icon"
              onClick={() => setIsChaosModalOpen(true)}
              className={cn(
                'size-8 shrink-0',
                !isChaosActive && 'text-muted-foreground hover:text-foreground'
              )}
              title="Симулятор отказов связи (Хаос-тестирование)"
            >
              <Sliders className="size-4 shrink-0" />
              <span className="sr-only">Хаос-симулятор</span>
            </Button>
          )}

          {Rbac.hasPermission('canViewAuditLog') && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIsAuditModalOpen(true)}
              className="size-8 text-muted-foreground hover:text-foreground shrink-0 relative"
              title="Журнал аудита безопасности и транспорта"
            >
              <Terminal className="size-4 shrink-0" />
              {auditEntries.length > 0 && (
                <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary pointer-events-none" />
              )}
              <span className="sr-only">Журнал событий</span>
            </Button>
          )}
        </div>
      </header>

      <AuthModal
        open={isAuthModalOpen}
        onOpenChange={setIsAuthModalOpen}
        session={session}
      />

      <ChaosDialog
        open={isChaosModalOpen}
        onOpenChange={setIsChaosModalOpen}
        chaosConfig={chaosConfig}
      />

      <AuditLogDialog
        open={isAuditModalOpen}
        onOpenChange={setIsAuditModalOpen}
        entries={auditEntries}
        onClear={() => {
          AuditLogger.clear();
          setAuditEntries([]);
        }}
      />
    </>
  );
}
