import { useRef } from 'react';
import type { ProjectTypeRole } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { X } from 'lucide-react';

import { SchemeUsageWarning } from '../../../../shared/ui/scheme-usage-warning.js';
import { useDeleteProjectTypeRole, useProjectTypeRoleUsage } from '../../api/project-type-roles.js';

/**
 * Диалог подтверждения удаления роли типа проекта (#38 п.13, п.20).
 * Загружает сводку `/usage` и перечисляет схемы, которые ссылаются на эту роль.
 */
export function ProjectTypeRoleDeleteDialog({
  typeId,
  role,
  onClose,
}: {
  typeId: string;
  role: ProjectTypeRole;
  onClose: () => void;
}) {
  const s = ui.projectScheme.roles;
  const usageQuery = useProjectTypeRoleUsage(typeId, role.id, true);
  const deleteRole = useDeleteProjectTypeRole(typeId);
  const submittingRef = useRef(false);
  // Fail-closed: ждём свежий ответ `/usage` (в т.ч. при фоновом refetch на повторном открытии).
  const usageBusy = usageQuery.isPending || usageQuery.isFetching;
  const deleteDisabled =
    deleteRole.isPending || usageBusy || usageQuery.isError || !usageQuery.data;

  /** Удаляет роль с синхронной защитой от двойного клика. */
  const handleDelete = () => {
    if (deleteDisabled || submittingRef.current) return;
    submittingRef.current = true;
    deleteRole.mutate(role.id, {
      onSuccess: onClose,
      onSettled: () => {
        submittingRef.current = false;
      },
    });
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !deleteRole.isPending && onClose()}>
      <DialogContent
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        className="flex max-w-[460px] flex-col gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="flex-row items-center justify-between gap-2 space-y-0 border-b border-border px-5 py-3.5">
          <DialogTitle className="text-base font-semibold">{s.deleteRoleConfirmTitle}</DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={ui.common.close}
            onClick={onClose}
            disabled={deleteRole.isPending}
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        </DialogHeader>

        <div className="flex flex-col gap-4 p-5">
          <DialogDescription className="text-sm text-muted-foreground">
            {`${role.name}. ${s.deleteRoleConfirmHint}`}
          </DialogDescription>

          <SchemeUsageWarning
            usage={usageQuery.data}
            isLoading={usageBusy}
            isError={usageQuery.isError}
            title={s.deleteRoleUsageWarning}
          />

          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={deleteRole.isPending}>
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteDisabled}
              onClick={handleDelete}
            >
              {s.deleteRole}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
