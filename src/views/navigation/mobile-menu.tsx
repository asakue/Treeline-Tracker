'use client';

import { useState, useEffect } from 'react';
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from '@/shared/ui/primitives/avatar';
import { Button } from '@/shared/ui/primitives/button';
import { Separator } from '@/shared/ui/primitives/separator';
import { User, ChevronRight } from 'lucide-react';
import type { View } from '@/entities/app';
import { useAppContext } from '@/entities/app';
import { getMobileDrawerItems } from '@/views/navigation/view-registry';
import { Rbac, ROLE_PERMISSIONS } from '@/core/security/rbac-service';
import type { UserRole } from '@/core/domain/types';
import { RoleActionHud } from '@/features/expedition/ui/role-action-hud';
import { cn } from '@/shared/lib/utils';

type MobileMenuProps = {
  onNavigate: (view: View) => void;
};

export default function MobileMenu({ onNavigate }: MobileMenuProps) {
  const { activeView, userProfile } = useAppContext();
  const [role, setRole] = useState<UserRole>('hiker');

  useEffect(() => {
    setRole(Rbac.getSession().role);
    return Rbac.subscribe((sess) => setRole(sess.role));
  }, []);

  const userInitial = userProfile.displayName
    ? userProfile.displayName.charAt(0).toUpperCase()
    : '';

  return (
    <div className="p-4 flex flex-col space-y-3">
      <button
        type="button"
        className="flex items-center justify-between gap-3 p-3 rounded-xl border border-border/70 bg-muted/35 hover:bg-muted/60 transition-colors text-left w-full"
        onClick={() => onNavigate('profile')}
      >
        <div className="flex items-center gap-3 min-w-0">
          <Avatar className="size-10 border border-border">
            {userProfile.avatarUrl ? (
              <AvatarImage
                src={userProfile.avatarUrl}
                alt={userProfile.displayName || 'Профиль'}
                width={40}
                height={40}
              />
            ) : null}
            <AvatarFallback className="text-sm bg-primary/15 text-primary font-semibold">
              {userInitial || <User className="size-5" />}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="font-semibold text-foreground text-sm truncate">
              {userProfile.displayName || 'Мой профиль'}
            </p>
            <p className="text-xs text-muted-foreground font-mono truncate">
              {ROLE_PERMISSIONS[role].label}
            </p>
          </div>
        </div>
        <ChevronRight className="size-4 text-muted-foreground shrink-0" />
      </button>

      <div className="py-0.5">
        <RoleActionHud />
      </div>

      <Separator />

      <div className="grid grid-cols-1 gap-1 pt-1">
        {getMobileDrawerItems(role).map(({ id, icon: Icon, label }) => {
          const isActive = activeView === id;
          return (
            <Button
              key={id}
              variant={isActive ? 'secondary' : 'ghost'}
              className={cn(
                'justify-start gap-3 h-11 text-sm font-medium',
                isActive && 'bg-primary/15 text-primary hover:bg-primary/20'
              )}
              onClick={() => onNavigate(id)}
            >
              <Icon
                className={cn(
                  'size-4 shrink-0',
                  isActive ? 'text-primary' : 'text-muted-foreground'
                )}
              />
              <span>{label}</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
