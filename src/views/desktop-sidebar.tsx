'use client';

import { memo, useState, useEffect } from 'react';
import {
  Mountain,
  PanelLeft,
  Info,
  Code,
  User,
} from 'lucide-react';
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarFooter,
  SidebarTrigger,
  SidebarSeparator,
  SidebarGroup,
  SidebarGroupLabel,
} from '@/shared/ui/sidebar';
import { Avatar, AvatarFallback, AvatarImage } from '@/shared/ui/avatar';
import { cn } from '@/shared/lib/utils';
import { useAppContext } from '@/entities/app';
import { getDesktopPrimaryNav, getDesktopSafetyNav } from '@/shared/lib/view-registry';
import { Rbac, ROLE_PERMISSIONS } from '@/core/security/rbac-service';
import type { UserRole } from '@/core/domain/types';

const DesktopSidebar = memo(() => {
  const { activeView, setView, userProfile } = useAppContext();
  const [role, setRole] = useState<UserRole>('hiker');

  useEffect(() => {
    setRole(Rbac.getSession().role);
    return Rbac.subscribe((sess) => setRole(sess.role));
  }, []);

  const userInitial = userProfile.displayName
    ? userProfile.displayName.charAt(0).toUpperCase()
    : '';

  const getRoleDotClass = (r: UserRole) => {
    switch (r) {
      case 'hiker':
        return 'bg-emerald-500';
      case 'guide':
        return 'bg-amber-500';
      case 'rescuer':
        return 'bg-rose-500';
      case 'admin':
        return 'bg-sky-500';
      default:
        return 'bg-primary';
    }
  };

  return (
    <Sidebar collapsible="icon" className="border-r border-sidebar-border">
      <SidebarHeader className="p-2.5">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              onClick={() => setView('map')}
              tooltip="Дозор — Treeline Command"
              className="hover:bg-sidebar-accent/70 transition-colors"
            >
              <div className="flex size-8 items-center justify-center rounded-lg bg-primary/15 border border-primary/30 text-primary shrink-0">
                <Mountain className="size-4.5" />
              </div>
              <div className="flex flex-col group-data-[collapsible=icon]:hidden leading-tight min-w-0">
                <span className="font-bold tracking-tight text-sm text-foreground truncate">
                  ДОЗОР
                </span>
                <span className="text-[10px] text-muted-foreground flex items-center gap-1.5 font-mono uppercase tracking-wider truncate">
                  <span
                    className={cn('size-1.5 rounded-full shrink-0', getRoleDotClass(role))}
                  />
                  {ROLE_PERMISSIONS[role].label.split(' ')[0]}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarSeparator />

      <SidebarContent className="px-2 py-2 space-y-2">
        <SidebarGroup className="p-0">
          <SidebarGroupLabel className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground/75 px-2 mb-1">
            Экспедиция
          </SidebarGroupLabel>
          <SidebarMenu className="space-y-0.5">
            {getDesktopPrimaryNav(role).map(({ id, icon: Icon, label, tooltip }) => {
              const isActive = activeView === id;
              return (
                <SidebarMenuItem key={`desktop-nav-${id}`}>
                  <SidebarMenuButton
                    onClick={() => setView(id)}
                    isActive={isActive}
                    tooltip={tooltip}
                    className={cn(
                      'h-9 rounded-lg transition-all font-medium',
                      isActive
                        ? 'bg-primary/14 text-primary font-semibold border border-primary/25 shadow-xs'
                        : 'text-sidebar-foreground/85 hover:bg-sidebar-accent/70 hover:text-foreground border border-transparent'
                    )}
                  >
                    <Icon
                      className={cn(
                        'size-4 shrink-0',
                        isActive ? 'text-primary' : 'text-muted-foreground'
                      )}
                    />
                    <span className="group-data-[collapsible=icon]:hidden truncate">
                      {label}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>

        <SidebarSeparator />

        <SidebarGroup className="p-0">
          <SidebarGroupLabel className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground/75 px-2 mb-1">
            Безопасность
          </SidebarGroupLabel>
          <SidebarMenu className="space-y-1">
            {getDesktopSafetyNav(role).map(({ id, icon: Icon, label, tooltip }) => {
              const isActive = activeView === id;
              const isEmergency = id === 'emergency';
              const isSearch = id === 'search';
              return (
                <SidebarMenuItem key={`desktop-sec-${id}`}>
                  <SidebarMenuButton
                    onClick={() => setView(id)}
                    isActive={isActive}
                    tooltip={tooltip}
                    className={cn(
                      'h-9 rounded-lg transition-all font-medium border',
                      isSearch &&
                        (isActive
                          ? 'bg-amber-500/18 text-amber-600 dark:text-amber-300 border-amber-500/35 font-semibold'
                          : 'border-transparent hover:bg-amber-500/10 hover:text-amber-600 dark:hover:text-amber-300'),
                      isEmergency &&
                        (isActive
                          ? 'bg-destructive text-destructive-foreground border-destructive font-bold shadow-sm hover:bg-destructive/90'
                          : 'bg-destructive/15 text-destructive border-destructive/25 hover:bg-destructive/20 hover:text-destructive font-semibold')
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="group-data-[collapsible=icon]:hidden truncate">
                      {label}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="p-2 border-t border-sidebar-border">
        <SidebarMenu className="space-y-0.5">
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="О проекте"
              onClick={() => setView('about')}
              isActive={activeView === 'about'}
              className="h-8 text-xs text-muted-foreground hover:text-foreground"
            >
              <Info className="size-3.5" />
              <span className="group-data-[collapsible=icon]:hidden">О нас</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Архитектура и протоколы"
              onClick={() => setView('about-app')}
              isActive={activeView === 'about-app'}
              className="h-8 text-xs text-muted-foreground hover:text-foreground"
            >
              <Code className="size-3.5" />
              <span className="group-data-[collapsible=icon]:hidden">О приложении</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem className="pt-1">
            <SidebarMenuButton
              tooltip={userProfile.displayName || 'Личный кабинет'}
              onClick={() => setView('profile')}
              isActive={activeView === 'profile'}
              className={cn(
                'h-10 rounded-lg border transition-colors',
                activeView === 'profile'
                  ? 'bg-primary/14 border-primary/25 text-foreground'
                  : 'bg-sidebar-accent/40 border-sidebar-border/70 hover:bg-sidebar-accent'
              )}
            >
              <Avatar className="size-6 shrink-0 border border-border">
                {userProfile.avatarUrl ? (
                  <AvatarImage
                    src={userProfile.avatarUrl}
                    alt={userProfile.displayName || 'Профиль'}
                    width={24}
                    height={24}
                  />
                ) : null}
                <AvatarFallback className="text-[11px] bg-primary/15 text-primary font-semibold">
                  {userInitial || <User className="size-3.5" />}
                </AvatarFallback>
              </Avatar>
              <div className="flex flex-col group-data-[collapsible=icon]:hidden min-w-0 leading-tight">
                <span className="text-xs font-semibold truncate text-foreground">
                  {userProfile.displayName || 'Мой профиль'}
                </span>
                <span className="text-[10px] text-muted-foreground truncate">
                  Настройки и E2EE
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>

        <div className="pt-1">
          <SidebarTrigger
            variant="ghost"
            size="icon"
            className="w-full h-7 text-muted-foreground hover:text-foreground"
          >
            <PanelLeft className="size-4" />
          </SidebarTrigger>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
});
DesktopSidebar.displayName = 'DesktopSidebar';

export default DesktopSidebar;
