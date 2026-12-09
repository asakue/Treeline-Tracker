'use client';

import { memo, useState, useEffect } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { cn } from '@/shared/lib/utils';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/shared/ui/overlays/sheet';
import MobileMenu from './mobile-menu';
import { useAppContext, type View } from '@/entities/app';
import { getMobileBottomNavItems } from '@/views/navigation/view-registry';
import { Rbac } from '@/core/security/rbac-service';
import type { UserRole } from '@/core/domain/types';

const MobileBottomNav = memo(() => {
  const { activeView, setView } = useAppContext();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [role, setRole] = useState<UserRole>('hiker');

  useEffect(() => {
    setRole(Rbac.getSession().role);
    return Rbac.subscribe((sess) => setRole(sess.role));
  }, []);

  const bottomNavItems = getMobileBottomNavItems(role);

  const handleViewChange = (view: View) => {
    setView(view);
    setIsMenuOpen(false);
  };

  return (
    <nav
      aria-label="Основная мобильная навигация"
      className="fixed bottom-0 left-0 right-0 bg-card/95 backdrop-blur-lg border-t border-border md:hidden z-50 pb-[env(safe-area-inset-bottom)]"
    >
      <div className="grid grid-cols-5 items-stretch px-1.5 py-1 gap-1">
        {bottomNavItems.map(({ id, icon: Icon, shortLabel, isEmergency }) => {
          const isActive = activeView === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              className={cn(
                'relative flex flex-col items-center justify-center min-w-0 min-h-[48px] overflow-hidden rounded-lg px-1 pt-1.5 pb-1 transition-all cursor-pointer select-none',
                !isEmergency &&
                  (isActive
                    ? 'bg-primary/15 text-primary font-semibold'
                    : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'),
                isEmergency &&
                  (isActive
                    ? 'bg-destructive text-destructive-foreground font-bold shadow-sm'
                    : 'bg-destructive/15 text-destructive font-semibold hover:bg-destructive/20')
              )}
            >
              {isActive && !isEmergency && (
                <span className="absolute top-0.5 left-1/2 -translate-x-1/2 w-5 h-0.5 rounded-full bg-primary pointer-events-none" />
              )}
              <Icon className="size-[18px] shrink-0" />
              <span className="text-[10px] mt-1 leading-none truncate max-w-full">
                {shortLabel}
              </span>
            </button>
          );
        })}

        <Sheet key="mobile-nav-more-sheet" open={isMenuOpen} onOpenChange={setIsMenuOpen}>
          <SheetTrigger asChild>
            <button
              type="button"
              className="flex flex-col items-center justify-center min-w-0 min-h-[48px] overflow-hidden rounded-lg px-1 pt-1.5 pb-1 text-muted-foreground hover:text-foreground hover:bg-secondary/50 transition-all cursor-pointer select-none"
            >
              <MoreHorizontal className="size-[18px] shrink-0" />
              <span className="text-[10px] mt-1 leading-none truncate max-w-full">Меню</span>
            </button>
          </SheetTrigger>
          <SheetContent side="bottom" className="h-auto max-h-[85dvh] overflow-y-auto pt-4 px-0 pb-4 rounded-t-2xl">
            <SheetHeader className="px-4 pb-3 border-b border-border">
              <SheetTitle className="text-base font-bold text-left">
                Навигация и инструменты
              </SheetTitle>
            </SheetHeader>
            <MobileMenu onNavigate={handleViewChange} />
          </SheetContent>
        </Sheet>
      </div>
    </nav>
  );
});
MobileBottomNav.displayName = 'MobileBottomNav';

export default MobileBottomNav;
