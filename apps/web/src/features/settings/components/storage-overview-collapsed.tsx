import { HardDrive } from 'lucide-react';
import { ui, type StorageOverviewResponse } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { formatStorageBytes } from '../../../shared/lib/format.js';
import { StorageDiskHealthTrigger } from './storage-disk-health-trigger.js';

const strings = ui.portalSettings.storage;

/** Скелетон загрузки верхней аналитики раздела «Хранилище» (#1238). */
export function StorageOverviewSkeleton({ collapsed }: { collapsed: boolean }) {
  return (
    <div className="shrink-0 space-y-3 px-6 pb-3 @[1900px]/storage:px-4 @[1900px]/storage:py-3.5">
      <div className="grid grid-cols-4 gap-3 @[1900px]/storage:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-xl" />
        ))}
      </div>
      {!collapsed ? (
        <div className="grid grid-cols-3 gap-3 @[1900px]/storage:grid-cols-1 @[2500px]/storage:grid-cols-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-[188px] w-full rounded-xl" />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Цвет полосы заполнения диска по порогам: < 75% success, 75–85% warning, ≥ 85% danger. */
export function diskToneClass(usedPercent: number): string {
  if (usedPercent >= 85) return 'bg-danger';
  if (usedPercent >= 75) return 'bg-warning';
  return 'bg-success';
}

/**
 * Компактная полоса сводки при свёрнутых графиках (#1238):
 * сохраняет индикатор диска, объём SILO, БД и ссылку в корзину, отдавая ~90% высоты таблице.
 */
export function StorageOverviewCollapsedBar({
  data,
  onOpenDiskHealth,
  onOpenSiloStats,
  onOpenTrash,
}: {
  data: StorageOverviewResponse;
  onOpenDiskHealth: () => void;
  onOpenSiloStats: () => void;
  onOpenTrash: () => void;
}) {
  const reclaimableBytes = data.silo.reclaimableTrashBytes + data.silo.unusedBytes;

  return (
    <div className="shrink-0 px-6 pb-3">
      <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-border/70 bg-card px-4 py-2 text-sm">
        <div className="flex items-center gap-2.5">
          <HardDrive className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          {data.disk.available ? (
            <>
              <span className="whitespace-nowrap font-mono font-medium text-foreground tabular-nums">
                {formatStorageBytes(data.disk.usedBytes)} /{' '}
                {formatStorageBytes(data.disk.totalBytes)}
              </span>
              <div className="h-1.5 w-28 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn('h-full rounded-full', diskToneClass(data.disk.usedPercent))}
                  style={{ width: `${Math.min(100, data.disk.usedPercent)}%` }}
                />
              </div>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {data.disk.usedPercent}%
              </span>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">{strings.kpi.diskUnavailable}</span>
          )}
          <StorageDiskHealthTrigger diskHealth={data.diskHealth} onOpen={onOpenDiskHealth} />
        </div>
        <span className="h-3.5 w-px bg-border/70" aria-hidden />
        <button
          type="button"
          onClick={onOpenSiloStats}
          className="whitespace-nowrap font-mono text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline tabular-nums"
        >
          {strings.kpi.siloTitle}:{' '}
          <strong className="font-medium text-foreground">
            {formatStorageBytes(data.silo.totalBytes)}
          </strong>
        </button>
        <span className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
          {strings.kpi.dbTitle}:{' '}
          <strong className="font-medium text-foreground">
            {formatStorageBytes(data.database.totalBytes)}
          </strong>
        </span>
        <button
          type="button"
          onClick={onOpenTrash}
          className="whitespace-nowrap font-mono text-xs text-primary underline-offset-2 hover:underline tabular-nums"
        >
          {strings.kpi.trashTitle}: {formatStorageBytes(reclaimableBytes)}
        </button>
      </div>
    </div>
  );
}
