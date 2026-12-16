import { HardDrive } from 'lucide-react';
import { ui, type StorageDiskHealth, type StorageDiskHealthItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@nodus/ui/components/dialog';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTimeCompact, formatStorageBytes } from '../../../shared/lib/format.js';
import {
  diskHealthBarToneClass,
  diskHealthTextToneClass,
  isDiskHealthStale,
  resolveDiskTone,
  resolveOverallDiskTone,
  sortDisksByRisk,
} from './storage-disk-health-trigger.js';

const strings = ui.portalSettings.storage;

/** Форматирует наработку накопителя: сутки при ≥ 48 ч, иначе часы. */
function formatPowerOnHours(hours: number): string {
  if (hours >= 48) {
    return `${Math.round(hours / 24)} ${strings.dialogs.diskHealthDaysSuffix}`;
  }
  return `${hours} ${strings.dialogs.diskHealthHoursSuffix}`;
}

/** Собирает компактную сводку состава накопителей по типам (`1 NVMe · 1 SSD · 1 HDD`). */
function summarizeDiskKinds(disks: StorageDiskHealthItem[]): string {
  const order = ['nvme', 'ssd', 'sas', 'hdd'] as const;
  const counts = new Map<string, number>();
  for (const d of disks) {
    counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1);
  }
  return order
    .filter((k) => (counts.get(k) ?? 0) > 0)
    .map((k) => `${counts.get(k)} ${strings.dialogs.diskKinds[k]}`)
    .join(' · ');
}

/** Возвращает текстовую сводку общего состояния S.M.A.R.T. всех дисков. */
function overallSmartLabel(disks: StorageDiskHealthItem[]): { text: string; className: string } {
  const tone = resolveOverallDiskTone(disks);
  if (tone === 'danger') {
    return { text: strings.dialogs.diskHealthSmartFail, className: 'text-danger' };
  }
  if (tone === 'warning') {
    return { text: strings.dialogs.diskHealthSmartWarn, className: 'text-warning' };
  }
  if (tone === 'ok') {
    return { text: strings.dialogs.diskHealthSmartAllOk, className: 'text-success' };
  }
  return { text: strings.dialogs.diskHealthSmartUnknown, className: 'text-muted-foreground' };
}

/**
 * Окно подробного состояния физических дисков сервера (#1609):
 * визуальный двойник живого эталона `StorageSiloStatsDialog`.
 * Открывается по клику на индикатор дисков в карточке «Диск сервера» или свёрнутой полосе
 * без сброса фильтров и скролла таблицы файлов.
 */
export function StorageDiskHealthDialog({
  open,
  diskHealth,
  onClose,
}: {
  open: boolean;
  diskHealth: StorageDiskHealth | null | undefined;
  onClose: () => void;
}) {
  if (!open || !diskHealth) return null;

  const { disks, collectedAt } = diskHealth;
  const isStale = isDiskHealthStale(collectedAt);
  const orderedDisks = sortDisksByRisk(disks);

  const ssdDisks = disks.filter((d) => d.lifePercent !== null);
  const lowestLifeDisk = ssdDisks.reduce<StorageDiskHealthItem | null>((min, cur) => {
    if (!min) return cur;
    return (cur.lifePercent ?? 100) < (min.lifePercent ?? 100) ? cur : min;
  }, null);
  const smartSummary = overallSmartLabel(disks);

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      {/* Префикс sm: обязателен — перебивает дефолтный sm:max-w-sm базового DialogContent. */}
      <DialogContent className="sm:max-w-2xl">
        <div className="flex items-center gap-2 pr-8">
          <HardDrive className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <DialogTitle>{strings.dialogs.diskHealthTitle}</DialogTitle>
        </div>
        <DialogDescription className="text-xs text-muted-foreground">
          {strings.dialogs.diskHealthSubtitle} · {strings.dialogs.diskHealthUpdatedPrefix}{' '}
          {formatDateTimeCompact(collectedAt)}
        </DialogDescription>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto overflow-x-hidden pr-0.5 text-sm">
          {isStale ? (
            <div className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-2.5 text-xs text-warning">
              {strings.dialogs.diskHealthStaleNotice}
            </div>
          ) : null}

          {/* 3 спокойных KPI-показателя сводки (1-в-1 с StorageSiloStatsDialog). */}
          <div className="rounded-xl bg-muted/35 p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <div className="text-label-xs text-muted-foreground">
                  {strings.dialogs.diskHealthCountLabel}
                </div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-foreground tabular-nums">
                  {disks.length}
                </div>
                <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                  {summarizeDiskKinds(disks) || '—'}
                </div>
              </div>

              <div>
                <div className="text-label-xs text-muted-foreground">
                  {strings.dialogs.diskHealthMinLifeLabel}
                </div>
                <div
                  className={cn(
                    'mt-0.5 font-mono text-lg font-semibold tabular-nums',
                    lowestLifeDisk
                      ? diskHealthTextToneClass(resolveDiskTone(lowestLifeDisk))
                      : 'text-foreground',
                  )}
                >
                  {lowestLifeDisk?.lifePercent !== null && lowestLifeDisk !== null
                    ? `${lowestLifeDisk.lifePercent}%`
                    : '—'}
                </div>
                <div className="font-mono text-label-xs text-muted-foreground">
                  {lowestLifeDisk ? `${lowestLifeDisk.label} · ${lowestLifeDisk.device}` : '—'}
                </div>
              </div>

              <div>
                <div className="text-label-xs text-muted-foreground">
                  {strings.dialogs.diskHealthSmartLabel}
                </div>
                <div className={cn('mt-0.5 text-base font-semibold', smartSummary.className)}>
                  {smartSummary.text}
                </div>
                <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                  {formatDateTimeCompact(collectedAt)}
                </div>
              </div>
            </div>
          </div>

          {/* Список физических накопителей. */}
          <section className="space-y-2">
            <NodeLabel label={strings.dialogs.diskHealthListTitle} />
            {disks.length === 0 ? (
              <div className="rounded-xl border border-border/70 bg-card px-4 py-4 text-xs text-muted-foreground">
                {strings.dialogs.diskHealthEmpty}
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
                <div className="divide-y divide-border/60">
                  {orderedDisks.map((disk, idx) => {
                    const tone = resolveDiskTone(disk);
                    const tempTone =
                      disk.temperatureC !== null && disk.temperatureC >= 75
                        ? 'text-danger'
                        : disk.temperatureC !== null && disk.temperatureC >= 65
                          ? 'text-warning'
                          : 'text-foreground';

                    return (
                      <div key={`${disk.device}-${idx}`} className="space-y-2.5 px-4 py-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="whitespace-nowrap rounded bg-muted px-1.5 py-0.5 font-mono text-label-xs font-medium text-foreground">
                                {disk.label}
                              </span>
                              <span className="font-medium text-foreground">{disk.model}</span>
                            </div>
                            <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                              {disk.device}
                              {disk.capacityBytes !== null
                                ? ` · ${formatStorageBytes(disk.capacityBytes)}`
                                : ''}
                            </div>
                          </div>

                          <div className="shrink-0 text-right">
                            {disk.lifePercent !== null ? (
                              <div
                                className={cn(
                                  'font-mono text-base font-semibold tabular-nums',
                                  diskHealthTextToneClass(tone),
                                )}
                              >
                                {disk.lifePercent}%
                              </div>
                            ) : null}
                            {disk.smartPassed !== null ? (
                              <div
                                className={cn(
                                  'whitespace-nowrap font-mono text-label-xs',
                                  disk.smartPassed ? 'text-muted-foreground' : 'text-danger',
                                )}
                              >
                                {disk.smartPassed
                                  ? strings.dialogs.diskHealthSmartPassed
                                  : strings.dialogs.diskHealthSmartFailed}
                              </div>
                            ) : null}
                          </div>
                        </div>

                        {disk.lifePercent !== null ? (
                          <div
                            role="progressbar"
                            aria-label={strings.dialogs.diskHealthLifeLabel}
                            aria-valuenow={disk.lifePercent}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                          >
                            <div
                              className={cn(
                                'h-full rounded-full transition-all',
                                diskHealthBarToneClass(tone),
                              )}
                              style={{ width: `${Math.min(100, Math.max(0, disk.lifePercent))}%` }}
                            />
                          </div>
                        ) : null}

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-label-xs text-muted-foreground tabular-nums">
                          {disk.temperatureC !== null ? (
                            <span className="whitespace-nowrap">
                              {strings.dialogs.diskHealthTempLabel}:{' '}
                              <strong className={cn('font-medium', tempTone)}>
                                {disk.temperatureC} °C
                              </strong>
                            </span>
                          ) : null}
                          {disk.dataWrittenBytes !== null ? (
                            <span className="whitespace-nowrap">
                              {strings.dialogs.diskHealthWrittenLabel}:{' '}
                              <strong className="font-medium text-foreground">
                                {formatStorageBytes(disk.dataWrittenBytes)}
                              </strong>
                            </span>
                          ) : null}
                          {disk.powerOnHours !== null ? (
                            <span className="whitespace-nowrap">
                              {strings.dialogs.diskHealthPowerOnLabel}:{' '}
                              <strong className="font-medium text-foreground">
                                {formatPowerOnHours(disk.powerOnHours)}
                              </strong>
                            </span>
                          ) : null}
                          {disk.availableSparePercent !== null ? (
                            <span className="whitespace-nowrap">
                              {strings.dialogs.diskHealthSpareLabel}:{' '}
                              <strong className="font-medium text-foreground">
                                {disk.availableSparePercent}%
                              </strong>
                            </span>
                          ) : null}
                          {disk.mediaErrors !== null ? (
                            <span className="whitespace-nowrap">
                              {strings.dialogs.diskHealthErrorsLabel}:{' '}
                              <strong
                                className={cn(
                                  'font-medium',
                                  disk.mediaErrors > 0 ? 'text-danger' : 'text-foreground',
                                )}
                              >
                                {disk.mediaErrors}
                              </strong>
                            </span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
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
