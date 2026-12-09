'use client';

import dynamic from 'next/dynamic';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, WifiOff } from 'lucide-react';
import { SidebarProvider } from '@/shared/ui/layout/sidebar';
import { Button } from '@/shared/ui/primitives/button';
import { useIsMobile } from '@/shared/hooks/use-mobile';
import DesktopSidebar from '@/views/navigation/desktop-sidebar';
import MobileBottomNav from '@/views/navigation/mobile-bottom-nav';
import { useAppContext } from '@/entities/app';
import ViewLoader from '@/shared/ui/feedback/view-loader';
import ViewErrorBoundary from '@/shared/ui/feedback/view-error-boundary';
import { getViewDefinition } from '@/views/navigation/view-registry';
import { AuditLogger } from '@/core/transport/audit-logger';

import LocationTracker from '@/views/location-tracker';
import GroupChat from '@/views/group-chat';
import WeatherForecast from '@/views/weather-forecast';
import RoutePlanner from '@/views/route-planner';
import LostHikerTool from '@/features/hiker-search/ui/lost-hiker-tool';
import EmergencyServices from '@/views/emergency-services';
import ProfilePage from '@/views/profile-page';
import AnalyticsView from '@/views/analytics-view';
import AboutUs from '@/views/info/about-us';
import AboutApp from '@/views/info/about-app';
import ExpeditionStatusBar from '@/features/expedition/ui/expedition-status-bar';

const MapView = dynamic(() => import('@/views/map-view'), {
  ssr: false,
  loading: () => <ViewLoader />,
});

const MapRouteDrawer = dynamic(
  () => import('@/features/route-drawing/ui/map-route-drawer'),
  {
    ssr: false,
    loading: () => <ViewLoader />,
  }
);

export default function AppLayout() {
  const { activeView, setView, viewProps } = useAppContext();
  const isMobile = useIsMobile();
  const activeDef = getViewDefinition(activeView);
  const [isBrowserOffline, setIsBrowserOffline] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setIsBrowserOffline(!navigator.onLine);
    const handleOnline = () => setIsBrowserOffline(false);
    const handleOffline = () => setIsBrowserOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const renderViewContent = () => {
    switch (activeView) {
      case 'tracker':
        return <LocationTracker />;
      case 'weather':
        return <WeatherForecast />;
      case 'routes':
        return <RoutePlanner />;
      case 'analytics':
        return <AnalyticsView />;
      case 'search':
        return <LostHikerTool />;
      case 'emergency':
        return <EmergencyServices />;
      case 'profile':
        return <ProfilePage />;
      case 'about':
        return <AboutUs />;
      case 'about-app':
        return <AboutApp />;
      default:
        return null;
    }
  };

  const handleBoundaryError = (viewName: string) => (error: Error) => {
    AuditLogger.log(
      'TRANSPORT',
      `[ИЗОЛЯЦИЯ СБОЯ] Модуль «${viewName}»: ${error.message || 'ошибка рендеринга'}`
    );
  };

  const renderMainContent = () => {
    if (activeView === 'map' && viewProps?.drawingMode) {
      return (
        <ViewErrorBoundary
          viewName="Редактор маршрута"
          resetKey={`${activeView}-drawing`}
          onGoToMap={() => setView('map')}
          onError={handleBoundaryError('Редактор маршрута')}
        >
          <MapRouteDrawer />
        </ViewErrorBoundary>
      );
    }

    if (activeView === 'chat') {
      return (
        <ViewErrorBoundary
          viewName={activeDef.label}
          resetKey={activeView}
          onGoToMap={() => setView('map')}
          onError={handleBoundaryError(activeDef.label)}
        >
          <GroupChat />
        </ViewErrorBoundary>
      );
    }

    const currentViewContent = renderViewContent();

    if (!currentViewContent) {
      return (
        <div className="absolute inset-0">
          <ViewErrorBoundary
            viewName="Интерактивная карта"
            resetKey={activeView}
            onGoToMap={() => setView('map')}
            onError={handleBoundaryError('Интерактивная карта')}
          >
            <MapView {...viewProps} />
          </ViewErrorBoundary>
        </div>
      );
    }

    return (
      <>
        <div className="absolute inset-0 z-0">
          <ViewErrorBoundary
            viewName="Интерактивная карта"
            resetKey={activeView}
            onGoToMap={() => setView('map')}
            onError={handleBoundaryError('Интерактивная карта')}
          >
            <MapView {...viewProps} />
          </ViewErrorBoundary>
        </div>
        <div className="absolute inset-0 z-10 bg-background overflow-y-auto pb-20 md:pb-6 animate-fade-in">
          <div className="sticky top-0 z-20 flex items-center justify-between px-4 sm:px-6 py-2 bg-background/95 backdrop-blur-md border-b border-border/70">
            <div className="flex items-center gap-2 min-w-0">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setView('map')}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground gap-1.5"
              >
                <ArrowLeft className="size-3.5" />
                <span>Карта</span>
              </Button>
              <span className="text-border">/</span>
              <span className="text-xs font-semibold text-foreground truncate">
                {activeDef.label}
              </span>
            </div>
            <span className="hidden sm:inline text-[11px] text-muted-foreground truncate max-w-md">
              {activeDef.tooltip}
            </span>
          </div>

          <ViewErrorBoundary
            key={activeView}
            viewName={activeDef.label}
            resetKey={activeView}
            onGoToMap={() => setView('map')}
            onError={handleBoundaryError(activeDef.label)}
          >
            {currentViewContent}
          </ViewErrorBoundary>
        </div>
      </>
    );
  };

  return (
    <SidebarProvider>
      <div className="flex h-[100dvh] w-full bg-background overflow-hidden">
        {!isMobile && <DesktopSidebar />}
        <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden relative">
          <ExpeditionStatusBar />
          {isBrowserOffline && (
            <div
              role="status"
              className="bg-amber-500/15 border-b border-amber-500/30 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-center gap-2 shrink-0"
            >
              <WifiOff className="size-3.5 shrink-0" />
              <span className="font-medium truncate">
                Автономный режим: данные сохраняются локально и синхронизируются при появлении сети.
              </span>
            </div>
          )}
          <main className="flex-1 relative overflow-hidden min-h-0" role="main">
            <React.Suspense fallback={<ViewLoader />}>
              {renderMainContent()}
            </React.Suspense>
          </main>
        </div>
        {isMobile && <MobileBottomNav />}
      </div>
    </SidebarProvider>
  );
}
