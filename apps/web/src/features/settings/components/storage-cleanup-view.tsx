import { useState } from 'react';
import { CheckCircle2, FileStack, HardDrive, ImageOff, Search, Trash2 } from 'lucide-react';
import { ui, type StorageCleanupSummary, type StorageDatabaseStats } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { toast } from 'sonner';

import { formatDateTimeCompact, formatStorageBytes, plural } from '../../../shared/lib/format.js';
import { useRunStorageCleanup, useScanSiloOrphans } from '../api/storage.js';
import { StorageDbBreakdown } from './storage-db-breakdown.js';

const strings = ui.portalSettings.storage;

type CleanupActionId =
  'prune-versions' | 'unclaimed-and-exports' | 'stale-avatars-and-previews' | 's3-orphans';

/**
 * Раздел «Уборка» (#1238):
 * 1) 4 безопасных 1-кликовых сценария очистки служебного мусора без риска для
 *    рабочих документов (версии ONLYOFFICE, брошенные загрузки + выгрузки,
 *    старые аватарки + превью ссылок, сверка физических сирот бакета SILO);
 * 2) компактная таблица распределения веса базы данных PostgreSQL по группам.
 */
export function StorageCleanupView({
  summary,
  database,
  isLoading,
}: {
  summary: StorageCleanupSummary | undefined;
  database: StorageDatabaseStats | undefined;
  isLoading: boolean;
}) {
  const runCleanup = useRunStorageCleanup();
  const scanSilo = useScanSiloOrphans();
  const [confirmAction, setConfirmAction] = useState<{
    id: CleanupActionId;
    title: string;
    bytes: number;
  } | null>(null);

  async function handleConfirm() {
    if (!confirmAction) return;
    try {
      const res = await runCleanup.mutateAsync(confirmAction.id);
      toast.success(`${strings.toasts.cleanupDone}: ${formatStorageBytes(res.freedBytes)}`);
      setConfirmAction(null);
    } catch {
      toast.error(strings.toasts.actionError);
    }
  }

  async function handleScan() {
    try {
      const res = await scanSilo.mutateAsync();
      toast.success(
        `${strings.toasts.scanDone}: ${res.orphanCount} (${formatStorageBytes(res.orphanBytes)})`,
      );
    } catch {
      toast.error(strings.toasts.actionError);
    }
  }

  if (isLoading && !summary) {
    return (
      <div className="space-y-3 px-6 pb-6">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  const cards = [
    {
      id: 'prune-versions' as const,
      icon: FileStack,
      title: strings.cleanup.oldVersionsTitle,
      desc: strings.cleanup.oldVersionsDesc,
      count: summary?.oldVersions.count ?? 0,
      bytes: summary?.oldVersions.bytes ?? 0,
    },
    {
      id: 'unclaimed-and-exports' as const,
      icon: Trash2,
      title: strings.cleanup.unclaimedTitle,
      desc: strings.cleanup.unclaimedDesc,
      count: summary?.unclaimedAndExports.count ?? 0,
      bytes: summary?.unclaimedAndExports.bytes ?? 0,
    },
    {
      id: 'stale-avatars-and-previews' as const,
      icon: ImageOff,
      title: strings.cleanup.staleAvatarsTitle,
      desc: strings.cleanup.staleAvatarsDesc,
      count: summary?.staleAvatarsAndPreviews.count ?? 0,
      bytes: summary?.staleAvatarsAndPreviews.bytes ?? 0,
    },
  ];

  const s3 = summary?.s3Orphans ?? null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
      <div className="max-w-5xl space-y-6">
        <section className="space-y-2.5">
          <div>
            <NodeLabel label={strings.cleanup.sectionTitle} />
            <p className="mt-0.5 text-xs text-muted-foreground">{strings.cleanup.sectionHint}</p>
          </div>

          <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-card">
            {cards.map((item) => {
              const Icon = item.icon;
              const clean = item.count === 0 && item.bytes === 0;
              return (
                <div key={item.id} className="flex items-center gap-4 px-4 py-3.5">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                    <Icon className="size-4" strokeWidth={1.75} aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-foreground">{item.title}</div>
                    <div className="text-xs text-muted-foreground">{item.desc}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    {clean ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                        <CheckCircle2 className="size-4" strokeWidth={1.75} />
                        {strings.actions.cleanState}
                      </span>
                    ) : (
                      <>
                        <div className="font-mono text-sm font-semibold text-foreground tabular-nums">
                          {formatStorageBytes(item.bytes)}
                        </div>
                        <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                          {item.count} {plural(item.count, strings.kpi.filesWord)}
                        </div>
                      </>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={clean || runCleanup.isPending}
                    onClick={() =>
                      setConfirmAction({ id: item.id, title: item.title, bytes: item.bytes })
                    }
                    className="shrink-0"
                  >
                    {strings.actions.runCleanup}
                  </Button>
                </div>
              );
            })}

            {/* Двухшаговая сверка физического бакета SILO с БД. */}
            <div className="flex items-center gap-4 px-4 py-3.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                <HardDrive className="size-4" strokeWidth={1.75} aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">
                  {strings.cleanup.s3OrphansTitle}
                </div>
                <div className="text-xs text-muted-foreground">
                  {s3
                    ? `${strings.cleanup.s3LastScan}: ${formatDateTimeCompact(s3.scannedAt)} · ${strings.cleanup.s3ScannedObjects}: ${s3.scannedObjects}`
                    : strings.cleanup.s3NotScanned}
                </div>
              </div>
              <div className="shrink-0 text-right">
                {s3 ? (
                  s3.orphanCount === 0 ? (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                      <CheckCircle2 className="size-4" strokeWidth={1.75} />
                      {strings.actions.cleanState}
                    </span>
                  ) : (
                    <>
                      <div className="font-mono text-sm font-semibold text-foreground tabular-nums">
                        {formatStorageBytes(s3.orphanBytes)}
                      </div>
                      <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                        {s3.orphanCount} {plural(s3.orphanCount, strings.kpi.filesWord)}
                      </div>
                    </>
                  )
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={scanSilo.isPending}
                  onClick={() => void handleScan()}
                >
                  <Search className="size-4" strokeWidth={1.75} data-icon="inline-start" />
                  {scanSilo.isPending ? strings.actions.scanning : strings.actions.scanSilo}
                </Button>
                {s3 && s3.orphanCount > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={runCleanup.isPending}
                    onClick={() =>
                      setConfirmAction({
                        id: 's3-orphans',
                        title: strings.cleanup.s3OrphansTitle,
                        bytes: s3.orphanBytes,
                      })
                    }
                  >
                    {strings.actions.runCleanup}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </section>

        {/* Распределение базы данных PostgreSQL по подсистемам (только просмотр). */}
        {database ? <StorageDbBreakdown database={database} /> : null}
      </div>

      {confirmAction ? (
        <Dialog open onOpenChange={(open) => !open && setConfirmAction(null)}>
          <DialogContent className="max-w-md" aria-describedby={undefined}>
            <DialogTitle>{strings.dialogs.cleanupConfirmTitle}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {confirmAction.title} — {strings.dialogs.cleanupConfirmDesc}
            </DialogDescription>
            <div className="rounded-lg bg-muted/40 px-3 py-2 font-mono text-sm text-foreground tabular-nums">
              {strings.actions.freedEstimate} {formatStorageBytes(confirmAction.bytes)}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                onClick={() => setConfirmAction(null)}
                disabled={runCleanup.isPending}
              >
                {ui.common.cancel}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void handleConfirm()}
                disabled={runCleanup.isPending}
              >
                {strings.actions.runCleanup}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
