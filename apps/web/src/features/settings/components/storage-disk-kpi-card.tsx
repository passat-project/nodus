import { HardDrive } from 'lucide-react';
import {
  ui,
  type StorageBackupStats,
  type StorageDiskHealth,
  type StorageDiskStats,
} from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTimeCompact, formatStorageBytes } from '../../../shared/lib/format.js';
import { StorageDiskHealthTrigger } from './storage-disk-health-trigger.js';
import { diskToneClass } from './storage-overview-collapsed.js';

const strings = ui.portalSettings.storage;

/**
 * KPI-карточка «Диск сервера» в панели аналитики «Хранилище» (#1238, #1609):
 * - клик по карточке открывает раздел «Все файлы» (фоновый button без вложенных button);
 * - клик по компактному индикатору дисков справа в шапке открывает окно S.M.A.R.T.
 */
export function StorageDiskKpiCard({
  disk,
  diskHealth,
  backup,
  onOpenFiles,
  onOpenDiskHealth,
}: {
  disk: StorageDiskStats;
  diskHealth: StorageDiskHealth | null;
  backup: StorageBackupStats | null;
  onOpenFiles: () => void;
  onOpenDiskHealth: () => void;
}) {
  const hasDiskHealth = (diskHealth?.disks.length ?? 0) > 0;

  return (
    <div className="relative flex flex-col justify-between gap-1.5 rounded-xl border border-border/70 bg-card px-4 py-2.5 text-left transition-colors hover:bg-accent/30 @[1900px]/storage:px-3 @[2500px]/storage:px-4">
      <button
        type="button"
        onClick={onOpenFiles}
        aria-label={strings.kpi.diskTitle}
        className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="pointer-events-none relative flex items-center justify-between gap-2">
        <NodeLabel label={strings.kpi.diskTitle} className="whitespace-nowrap" />
        {hasDiskHealth ? (
          <StorageDiskHealthTrigger
            diskHealth={diskHealth}
            onOpen={onOpenDiskHealth}
            compact
            className="pointer-events-auto relative z-10"
          />
        ) : (
          <HardDrive
            className="size-4 shrink-0 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden
          />
        )}
      </div>
      {disk.available ? (
        <>
          <div className="pointer-events-none relative flex items-baseline justify-between gap-2">
            <span className="font-mono text-lg font-semibold text-foreground tabular-nums">
              {formatStorageBytes(disk.usedBytes)}
            </span>
            <span className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
              {strings.kpi.diskOf} {formatStorageBytes(disk.totalBytes)} ({disk.usedPercent}%)
            </span>
          </div>
          <div className="pointer-events-none relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn('h-full rounded-full transition-all', diskToneClass(disk.usedPercent))}
              style={{ width: `${Math.min(100, disk.usedPercent)}%` }}
            />
          </div>
          <div className="pointer-events-none relative flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="whitespace-nowrap font-mono tabular-nums">
              {formatStorageBytes(disk.freeBytes)} {strings.kpi.diskFree}
            </span>
            <span
              className="pointer-events-auto relative z-10 truncate"
              title={
                backup?.lastDailyAt
                  ? `${backup.lastDailyOk ? strings.kpi.backupOk : strings.kpi.backupFail} · ${formatDateTimeCompact(backup.lastDailyAt)}`
                  : strings.kpi.backupMissing
              }
            >
              {backup?.lastDailyAt
                ? backup.lastDailyOk
                  ? strings.kpi.backupOk
                  : strings.kpi.backupFail
                : strings.kpi.backupMissing}
            </span>
          </div>
        </>
      ) : (
        <div className="pointer-events-none relative text-xs text-muted-foreground">
          {strings.kpi.diskUnavailable}
        </div>
      )}
    </div>
  );
}
