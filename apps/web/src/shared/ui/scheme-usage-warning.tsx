import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { ui, type ProjectSchemeUsageResponse } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { api } from '../api-client.js';

/**
 * Компактный блок предупреждения о ссылках в схемах типов проектов и идущих проектов (#38 п.20).
 * Используется в диалогах удаления/архивации роли проекта, типа папки и типа задачи.
 */
export function SchemeUsageWarning({
  usage,
  isLoading,
  title = ui.projectScheme.scheme.usageWarningTitle,
}: {
  usage: ProjectSchemeUsageResponse | undefined;
  isLoading: boolean;
  title?: string;
}) {
  if (isLoading) {
    return (
      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        {ui.common.loading}
      </div>
    );
  }
  if (!usage || (usage.projectTypes.length === 0 && usage.projects.length === 0)) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs">
      <div className="flex items-center gap-1.5 font-medium text-foreground">
        <AlertTriangle className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden />
        <span>{title}</span>
      </div>
      {usage.projectTypes.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            {ui.projectScheme.scheme.usageProjectTypes}
          </span>
          <ul className="list-disc space-y-0.5 pl-4 text-foreground">
            {usage.projectTypes.map((item) => (
              <li key={item.id}>{item.name}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {usage.projects.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            {ui.projectScheme.scheme.usageProjects}
          </span>
          <ul className="list-disc space-y-0.5 pl-4 text-foreground">
            {usage.projects.map((item) => (
              <li key={item.id}>{item.name}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Диалог подтверждения архивации сущности (типа папки или типа задачи)
 * с ленивой загрузкой `/usage` и перечислением ссылающихся на неё схем проектов (#38 п.20).
 */
export function ArchiveWithUsageDialog({
  open,
  entityName,
  usagePath,
  pending,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  entityName: string;
  usagePath?: string | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [usage, setUsage] = useState<ProjectSchemeUsageResponse | undefined>(undefined);
  const [usageLoading, setUsageLoading] = useState(false);

  useEffect(() => {
    if (!open || !usagePath) {
      setUsage(undefined);
      setUsageLoading(false);
      return;
    }
    let cancelled = false;
    setUsageLoading(true);
    void api<ProjectSchemeUsageResponse>(usagePath)
      .then((res) => {
        if (!cancelled) setUsage(res);
      })
      .catch(() => {
        if (!cancelled) setUsage(undefined);
      })
      .finally(() => {
        if (!cancelled) setUsageLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, usagePath]);

  if (!open) return null;
  const s = ui.projectScheme.scheme;
  return (
    <Dialog open onOpenChange={(next) => !next && !pending && onCancel()}>
      <DialogContent
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        className="flex max-w-[460px] flex-col gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="flex-row items-center justify-between gap-2 space-y-0 border-b border-border px-5 py-3.5">
          <DialogTitle className="text-base font-semibold">
            {s.archiveWithUsageConfirmTitle}
          </DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={ui.common.close}
            onClick={onCancel}
            disabled={pending}
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        </DialogHeader>
        <div className="flex flex-col gap-4 p-5">
          <DialogDescription className="text-sm text-muted-foreground">
            {entityName}
          </DialogDescription>
          <SchemeUsageWarning usage={usage} isLoading={usageLoading} />
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
              {ui.common.cancel}
            </Button>
            <Button type="button" variant="destructive" onClick={onConfirm} disabled={pending}>
              {s.archiveWithUsageConfirmAction}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
