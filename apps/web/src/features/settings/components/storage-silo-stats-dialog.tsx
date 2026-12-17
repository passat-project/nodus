import { FolderArchive } from 'lucide-react';
import { ui, type StorageSiloStats, type StorageTopSavedFile } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { FileTypeIcon } from '../../../shared/files/file-type-icon.js';
import { formatStorageBytes, plural } from '../../../shared/lib/format.js';

const strings = ui.portalSettings.storage;

/**
 * Окно подробной аналитики файлового хранилища SILO (#1504):
 * открывается по клику на KPI-карточку «Файлы SILO» без сброса фильтров и скролла таблицы.
 * Показывает реальный физический объём, экономию от контентной дедупликации (в строгом стиле
 * темы «Инструмент», без яркой раскраски), состав SILO и топ-5 файлов с наибольшей экономией.
 */
export function StorageSiloStatsDialog({
  open,
  silo,
  onClose,
  onSelectTopFile,
}: {
  open: boolean;
  silo: StorageSiloStats | undefined;
  onClose: () => void;
  onSelectTopFile?: (item: StorageTopSavedFile) => void;
}) {
  if (!open || !silo) return null;

  const logical = Math.max(silo.logicalBytes, silo.totalBytes);
  const physicalShare =
    logical > 0 ? Math.min(100, Math.round((silo.totalBytes / logical) * 100)) : 100;

  const physicalActiveOriginals = Math.max(
    0,
    silo.totalBytes - silo.versionsBytes - silo.derivativesBytes - silo.reclaimableTrashBytes,
  );
  const breakdownRows = [
    {
      key: 'originals',
      label: strings.dialogs.siloBreakdownOriginals,
      bytes: physicalActiveOriginals,
      meta: `${silo.uniqueActiveCount} ${plural(silo.uniqueActiveCount, strings.kpi.filesWord)}`,
    },
    {
      key: 'versions',
      label: strings.dialogs.siloBreakdownVersions,
      bytes: silo.versionsBytes,
      meta: `${silo.oldVersionsCount}`,
    },
    {
      key: 'derivatives',
      label: strings.dialogs.siloBreakdownDerivatives,
      bytes: silo.derivativesBytes,
      meta: '—',
    },
    {
      key: 'trash',
      label: strings.dialogs.siloBreakdownTrash,
      bytes: silo.reclaimableTrashBytes,
      meta: `${silo.uniqueTrashCount} ${plural(silo.uniqueTrashCount, strings.kpi.filesWord)}`,
    },
  ];
  const breakdownSum = breakdownRows.reduce((s, r) => s + r.bytes, 0) || 1;

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      {/* Префикс sm: обязателен — перебивает дефолтный sm:max-w-sm базового DialogContent. */}
      <DialogContent className="sm:max-w-2xl">
        <div className="flex items-center gap-2 pr-8">
          <FolderArchive className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <DialogTitle>{strings.dialogs.siloStatsTitle}</DialogTitle>
        </div>
        <DialogDescription className="text-xs text-muted-foreground">
          {strings.dialogs.siloStatsSubtitle}
        </DialogDescription>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto overflow-x-hidden pr-0.5 text-sm">
          {/* 3 спокойных KPI-показателя и горизонтальная шкала соотношения «на диске / сэкономлено». */}
          <div className="space-y-3 rounded-xl bg-muted/35 p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <div className="text-label-xs text-muted-foreground">
                  {strings.dialogs.siloPhysicalLabel}
                </div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-foreground tabular-nums">
                  {formatStorageBytes(silo.totalBytes)}
                </div>
                <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                  {silo.uniqueActiveCount} {strings.dialogs.siloUniqueFiles}
                </div>
              </div>

              <div>
                <div className="text-label-xs text-muted-foreground">
                  {strings.dialogs.siloLogicalLabel}
                </div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-foreground tabular-nums">
                  {formatStorageBytes(silo.logicalBytes)}
                </div>
                <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                  {silo.activeCount} {strings.dialogs.siloTotalRefs}
                </div>
              </div>

              <div>
                <div className="text-label-xs text-muted-foreground">
                  {strings.dialogs.siloSavedLabel}
                </div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <span className="font-mono text-lg font-semibold text-foreground tabular-nums">
                    {formatStorageBytes(silo.savedBytes)}
                  </span>
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-label-xs text-muted-foreground tabular-nums">
                    {silo.savedPercent}%
                  </span>
                </div>
              </div>
            </div>

            {silo.logicalBytes > 0 ? (
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${physicalShare}%` }}
                />
              </div>
            ) : null}
          </div>

          {/* Состав хранилища (визуально 1-в-1 со StorageDbBreakdown). */}
          <section className="space-y-2">
            <NodeLabel label={strings.dialogs.siloBreakdownTitle} />
            <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
              <div className="divide-y divide-border/60">
                {breakdownRows.map((row) => {
                  const share = Math.round((row.bytes / breakdownSum) * 100);
                  return (
                    <div
                      key={row.key}
                      className="grid grid-cols-[minmax(12rem,1fr)_6.5rem_7rem_6rem] items-center gap-3 px-4 py-2.5 text-body-xs"
                    >
                      <span className="truncate text-foreground">{row.label}</span>
                      <span className="whitespace-nowrap text-right font-mono text-label-xs text-muted-foreground tabular-nums">
                        {row.meta}
                      </span>
                      <div className="flex items-center justify-end gap-2">
                        <div className="h-1.5 w-12 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-primary"
                            style={{ width: `${Math.min(100, share)}%` }}
                          />
                        </div>
                        <span className="w-8 whitespace-nowrap text-right font-mono text-label-xs text-muted-foreground tabular-nums">
                          {share}%
                        </span>
                      </div>
                      <span className="whitespace-nowrap text-right font-mono font-medium text-foreground tabular-nums">
                        {formatStorageBytes(row.bytes)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Топ-5 файлов с наибольшей экономией места. */}
          <section className="space-y-2">
            <NodeLabel label={strings.dialogs.siloTopSavedTitle} />
            {silo.topSavedFiles.length === 0 ? (
              <div className="rounded-xl border border-border/70 bg-card px-4 py-4 text-xs text-muted-foreground">
                {strings.dialogs.siloTopSavedEmpty}
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
                <div className="divide-y divide-border/60">
                  {silo.topSavedFiles.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={!onSelectTopFile}
                      onClick={() => onSelectTopFile?.(item)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-accent/40 disabled:pointer-events-none"
                    >
                      <FileTypeIcon mime={item.mime} name={item.name} className="size-5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-body-xs font-medium text-foreground">
                          {item.name}
                        </div>
                        <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                          {item.copyCount} {plural(item.copyCount, strings.badges.placesWord)} ·{' '}
                          {strings.dialogs.siloTopSavedOnDisk}{' '}
                          {formatStorageBytes(item.physicalBytes)}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-mono text-body-xs font-medium text-foreground tabular-nums">
                          −{formatStorageBytes(item.savedBytes)}
                        </div>
                        <div className="text-label-xs text-muted-foreground">
                          {strings.dialogs.siloTopSavedEconomy}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="flex items-center justify-end pt-1">
          <Button variant="ghost" onClick={onClose}>
            {ui.common.close}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
