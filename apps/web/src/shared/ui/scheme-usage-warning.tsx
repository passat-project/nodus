import { useEffect, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, X } from 'lucide-react';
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

/** Типизированная цель запроса `/usage` (без произвольных строковых URL). */
export type SchemeUsageTarget =
  { kind: 'node_kind'; id: string } | { kind: 'process_type'; id: string };

/** Строит безопасный закрытый путь `/usage` по типизированной цели. */
function buildSchemeUsagePath(target: SchemeUsageTarget): string {
  const safeId = encodeURIComponent(target.id);
  return target.kind === 'node_kind'
    ? `/projects/node-kinds/${safeId}/usage`
    : `/workflows/types/${safeId}/usage`;
}

/**
 * Компактный блок предупреждения о ссылках в схемах типов проектов и идущих проектов (#38 п.20).
 * Используется в диалогах удаления/архивации роли проекта, типа папки и типа задачи.
 */
export function SchemeUsageWarning({
  usage,
  isLoading,
  isError = false,
  title = ui.projectScheme.scheme.usageWarningTitle,
}: {
  usage: ProjectSchemeUsageResponse | undefined;
  isLoading: boolean;
  isError?: boolean;
  title?: string;
}) {
  if (isLoading) {
    return (
      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        {ui.common.loading}
      </div>
    );
  }
  if (isError) {
    return (
      <div className="flex items-center gap-1.5 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
        <AlertCircle className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
        <span>{ui.projectScheme.scheme.usageLoadError}</span>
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
 * с ленивой загрузкой `/usage` и fail-closed блокировкой подтверждения на время
 * загрузки или при ошибке проверки ссылок (#38 п.20).
 */
export function ArchiveWithUsageDialog({
  open,
  entityName,
  usageTarget,
  pending,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  entityName: string;
  usageTarget?: SchemeUsageTarget | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [usageEntry, setUsageEntry] = useState<{
    key: string;
    data: ProjectSchemeUsageResponse;
  } | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState(false);
  const submittingRef = useRef(false);

  const targetKind = usageTarget?.kind ?? null;
  const targetId = usageTarget?.id ?? null;
  const currentTargetKey = targetKind && targetId ? `${targetKind}:${targetId}` : null;
  const hasUsageTarget = currentTargetKey !== null;

  // Сбрасываем синхронный флаг двойного клика при завершении мутации (в т.ч. при ошибке, когда диалог остаётся открыт).
  useEffect(() => {
    if (!pending) submittingRef.current = false;
  }, [pending]);

  useEffect(() => {
    submittingRef.current = false;
    if (!open || !targetKind || !targetId || !currentTargetKey) {
      setUsageEntry(null);
      setUsageLoading(false);
      setUsageError(false);
      return;
    }
    let cancelled = false;
    setUsageEntry(null);
    setUsageLoading(true);
    setUsageError(false);
    void api<ProjectSchemeUsageResponse>(buildSchemeUsagePath({ kind: targetKind, id: targetId }))
      .then((res) => {
        if (!cancelled) setUsageEntry({ key: currentTargetKey, data: res });
      })
      .catch(() => {
        if (!cancelled) {
          setUsageEntry(null);
          setUsageError(true);
        }
      })
      .finally(() => {
        if (!cancelled) setUsageLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, targetKind, targetId, currentTargetKey]);

  if (!open) return null;
  const s = ui.projectScheme.scheme;
  const currentUsage =
    currentTargetKey && usageEntry?.key === currentTargetKey ? usageEntry.data : undefined;
  // Fail-closed: пока `/usage` для текущей цели не загружен (включая первый кадр смены цели), подтверждение заблокировано.
  const confirmDisabled =
    pending || usageLoading || usageError || (hasUsageTarget && !currentUsage);
  const handleConfirm = () => {
    if (confirmDisabled || submittingRef.current) return;
    submittingRef.current = true;
    onConfirm();
  };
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
          <SchemeUsageWarning
            usage={currentUsage}
            isLoading={usageLoading || (hasUsageTarget && !currentUsage && !usageError)}
            isError={usageError}
          />
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleConfirm}
              disabled={confirmDisabled}
            >
              {s.archiveWithUsageConfirmAction}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
