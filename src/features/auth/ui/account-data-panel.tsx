'use client';

/**
 * @fileoverview Data-subject actions: download everything we hold, or delete the account.
 *
 * Both actions are the ones a person is entitled to on a public service, and both are irreversible or
 * sensitive, so the UI makes the consequences explicit: the export says what the file contains, and
 * deletion asks for the password (plus the second factor when enabled) with a written confirmation of
 * what will happen to shared expedition data.
 */

import { useState } from 'react';
import { Download, Trash2, TriangleAlert } from 'lucide-react';
import { Button } from '@/shared/ui/primitives/button';
import { Input } from '@/shared/ui/forms/input';
import { Label } from '@/shared/ui/primitives/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui/overlays/dialog';
import { useToast } from '@/shared/ui/feedback/use-toast';
import { Rbac } from '@/core/security/rbac-service';

interface AccountDataPanelProps {
  mfaEnabled?: boolean;
  onDeleted?: () => void;
}

export function AccountDataPanel({ mfaEnabled = false, onDeleted }: AccountDataPanelProps) {
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [deleting, setDeleting] = useState(false);

  const downloadExport = async () => {
    setExporting(true);
    try {
      const response = await fetch('/api/account/export', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error ?? `Сервер ответил ${response.status}`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `treeline-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast({
        title: 'Файл сформирован',
        description: 'Профиль, участие в группах, последняя позиция и журнал событий.',
      });
    } catch (error) {
      toast({
        title: 'Не удалось выгрузить данные',
        description: error instanceof Error ? error.message : 'Повторите позже.',
        variant: 'destructive',
      });
    } finally {
      setExporting(false);
    }
  };

  const deleteAccount = async () => {
    setDeleting(true);
    try {
      const response = await fetch('/api/account', {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password, code: code || undefined, confirm: true }),
      });
      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(payload.error ?? `Сервер ответил ${response.status}`);
      }

      toast({
        title: 'Аккаунт удалён',
        description: 'Профиль, участие в группах и последняя позиция удалены. Сеанс завершён.',
      });
      setDialogOpen(false);
      setPassword('');
      setCode('');
      await Rbac.signOut(true);
      onDeleted?.();
    } catch (error) {
      toast({
        title: 'Удаление не выполнено',
        description: error instanceof Error ? error.message : 'Проверьте пароль и код.',
        variant: 'destructive',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="p-3 rounded-md bg-card border border-border/70 space-y-3" data-testid="account-data-panel">
      <div className="text-xs font-semibold text-foreground">Мои данные</div>
      <p className="text-[11px] text-muted-foreground">
        Выгрузка содержит то, что сервер знает об аккаунте: профиль, участие в группах, последнюю
        позицию, собственные события SOS и записи журнала о ваших действиях.
      </p>

      <div className="flex flex-col sm:flex-row gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 text-xs gap-1.5"
          onClick={() => void downloadExport()}
          disabled={exporting}
        >
          <Download className="size-3.5" aria-hidden />
          {exporting ? 'Готовим файл…' : 'Скачать мои данные (JSON)'}
        </Button>

        <Button
          type="button"
          size="sm"
          variant="destructive"
          className="h-8 text-xs gap-1.5"
          onClick={() => setDialogOpen(true)}
        >
          <Trash2 className="size-3.5" aria-hidden />
          Удалить аккаунт
        </Button>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <TriangleAlert className="size-4 text-destructive" aria-hidden />
              Удалить аккаунт безвозвратно
            </DialogTitle>
            <DialogDescription className="text-xs">
              Удаляются профиль, вход, участие в группах и последняя позиция. Группы, маршруты и данные
              других участников остаются: история экспедиции не стирается.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label htmlFor="delete-password" className="text-[11px] text-muted-foreground">
                Текущий пароль
              </Label>
              <Input
                id="delete-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="h-8 text-xs"
              />
            </div>

            {mfaEnabled && (
              <div className="space-y-1">
                <Label htmlFor="delete-code" className="text-[11px] text-muted-foreground">
                  Код второго фактора
                </Label>
                <Input
                  id="delete-code"
                  inputMode="numeric"
                  placeholder="123456 или код восстановления"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  className="h-8 font-mono text-xs"
                />
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" size="sm" className="text-xs" onClick={() => setDialogOpen(false)}>
              Отмена
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="text-xs gap-1.5"
              onClick={() => void deleteAccount()}
              disabled={deleting || password.length === 0 || (mfaEnabled && code.trim().length < 6)}
            >
              <Trash2 className="size-3.5" aria-hidden />
              {deleting ? 'Удаляем…' : 'Удалить навсегда'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
