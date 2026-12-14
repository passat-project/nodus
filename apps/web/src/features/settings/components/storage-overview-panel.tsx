import { useMemo } from 'react';
import { Database, FolderArchive, HardDrive, Trash2 } from 'lucide-react';
import {
  ui,
  type StorageFileCategory,
  type StorageOverviewResponse,
  type StorageSource,
} from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { EChartsCanvas, useEChartsThemePalette } from '../../../shared/charts/echarts-canvas.js';
import { formatDateTimeCompact, formatStorageBytes, plural } from '../../../shared/lib/format.js';
import {
  buildCategoryBarsOption,
  buildMonthlyGrowthOption,
  buildSourceDonutOption,
} from './storage-chart-options.js';
import { diskToneClass, StorageOverviewCollapsedBar } from './storage-overview-collapsed.js';

const strings = ui.portalSettings.storage;

/**
 * Верхняя сворачиваемая аналитика раздела «Хранилище» (#1238):
 * - в развёрнутом виде: 4 KPI-карточки в ряд + 3 интерактивных графика ECharts 6
 *   (клик по графику «По источникам» / «По типам» фильтрует таблицу файлов ниже);
 * - в свёрнутом виде: одна компактная строка со шкалой диска и ключевыми объёмами,
 *   отдающая ~90% высоты рабочей таблице `DataTable`.
 */
export function StorageOverviewPanel({
  data,
  isLoading,
  collapsed,
  activeSource,
  activeCategory,
  onSelectSource,
  onSelectCategory,
  onOpenTrash,
  onOpenCleanup,
}: {
  data: StorageOverviewResponse | undefined;
  isLoading: boolean;
  collapsed: boolean;
  activeSource?: StorageSource;
  activeCategory?: StorageFileCategory;
  onSelectSource: (source: StorageSource) => void;
  onSelectCategory: (category: StorageFileCategory) => void;
  onOpenTrash: () => void;
  onOpenCleanup: () => void;
}) {
  const palette = useEChartsThemePalette();

  const topSources = useMemo(() => (data?.bySource ?? []).slice(0, 6), [data?.bySource]);
  const orderedCategories = useMemo(
    () => [...(data?.byCategory ?? [])].slice(0, 6).reverse(),
    [data?.byCategory],
  );

  const sourceOption = useMemo(
    () => buildSourceDonutOption(data?.bySource ?? [], activeSource, palette),
    [data?.bySource, activeSource, palette],
  );
  const categoryOption = useMemo(
    () => buildCategoryBarsOption(data?.byCategory ?? [], activeCategory, palette),
    [data?.byCategory, activeCategory, palette],
  );
  const growthOption = useMemo(
    () => buildMonthlyGrowthOption(data?.monthlyGrowth ?? [], palette),
    [data?.monthlyGrowth, palette],
  );

  if (isLoading && !data) {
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

  if (!data) return null;

  const reclaimableBytes = data.silo.reclaimableTrashBytes + data.silo.unusedBytes;

  if (collapsed) {
    return <StorageOverviewCollapsedBar data={data} onOpenTrash={onOpenTrash} />;
  }

  return (
    <div className="shrink-0 space-y-3 px-6 pb-3 @[1900px]/storage:px-4 @[1900px]/storage:py-3.5">
      {/* Полоса 4 KPI-карточек (на широких экранах ≥1900px — сетка 2×2 в правой панели). */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4 @[1900px]/storage:grid-cols-2">
        <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border/70 bg-card px-4 py-2.5 @[1900px]/storage:px-3 @[2500px]/storage:px-4">
          <div className="flex items-center justify-between gap-2">
            <NodeLabel label={strings.kpi.diskTitle} />
            <HardDrive
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
          </div>
          {data.disk.available ? (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-lg font-semibold text-foreground tabular-nums">
                  {formatStorageBytes(data.disk.usedBytes)}
                </span>
                <span className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
                  {strings.kpi.diskOf} {formatStorageBytes(data.disk.totalBytes)} (
                  {data.disk.usedPercent}%)
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    diskToneClass(data.disk.usedPercent),
                  )}
                  style={{ width: `${Math.min(100, data.disk.usedPercent)}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="whitespace-nowrap font-mono tabular-nums">
                  {formatStorageBytes(data.disk.freeBytes)} {strings.kpi.diskFree}
                </span>
                <span
                  className="truncate"
                  title={
                    data.backup?.lastDailyAt
                      ? `${data.backup.lastDailyOk ? strings.kpi.backupOk : strings.kpi.backupFail} · ${formatDateTimeCompact(data.backup.lastDailyAt)}`
                      : strings.kpi.backupMissing
                  }
                >
                  {data.backup?.lastDailyAt
                    ? data.backup.lastDailyOk
                      ? strings.kpi.backupOk
                      : strings.kpi.backupFail
                    : strings.kpi.backupMissing}
                </span>
              </div>
            </>
          ) : (
            <div className="text-xs text-muted-foreground">{strings.kpi.diskUnavailable}</div>
          )}
        </div>

        <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border/70 bg-card px-4 py-2.5 @[1900px]/storage:px-3 @[2500px]/storage:px-4">
          <div className="flex items-center justify-between gap-2">
            <NodeLabel label={strings.kpi.siloTitle} />
            <FolderArchive
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-lg font-semibold text-foreground tabular-nums">
              {formatStorageBytes(data.silo.totalBytes)}
            </span>
            <span className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
              {data.silo.activeCount} {plural(data.silo.activeCount, strings.kpi.filesWord)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs text-muted-foreground tabular-nums">
            {data.silo.savedBytes > 0 ? (
              <span
                className="whitespace-nowrap font-medium text-success"
                title={`${strings.kpi.siloLogical}: ${formatStorageBytes(data.silo.logicalBytes)} · ${strings.kpi.siloVersions}: ${formatStorageBytes(data.silo.versionsBytes)} · ${strings.kpi.siloDerivatives}: ${formatStorageBytes(data.silo.derivativesBytes)}`}
              >
                {strings.kpi.siloSaved} {formatStorageBytes(data.silo.savedBytes)} (
                {data.silo.savedPercent}%)
              </span>
            ) : (
              <>
                <span className="whitespace-nowrap">
                  {strings.kpi.siloVersions}: {formatStorageBytes(data.silo.versionsBytes)}
                </span>
                <span className="whitespace-nowrap">
                  {strings.kpi.siloDerivatives}: {formatStorageBytes(data.silo.derivativesBytes)}
                </span>
              </>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenCleanup}
          className="flex flex-col justify-between gap-1.5 rounded-xl border border-border/70 bg-card px-4 py-2.5 text-left transition-colors hover:bg-accent/30 @[1900px]/storage:px-3 @[2500px]/storage:px-4"
        >
          <div className="flex items-center justify-between gap-2">
            <NodeLabel label={strings.kpi.dbTitle} />
            <Database
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-lg font-semibold text-foreground tabular-nums">
              {formatStorageBytes(data.database.totalBytes)}
            </span>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">PostgreSQL</span>
          </div>
          <div
            className="truncate text-xs text-muted-foreground"
            title={data.database.groups
              .map((g) => `${strings.dbGroups[g.key]}: ${formatStorageBytes(g.bytes)}`)
              .join(' · ')}
          >
            {data.database.groups[0]
              ? `${strings.dbGroups[data.database.groups[0].key]}: ${formatStorageBytes(data.database.groups[0].bytes)}`
              : strings.kpi.dbBreakdownHint}
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenTrash}
          className="flex flex-col justify-between gap-1.5 rounded-xl border border-border/70 bg-card px-4 py-2.5 text-left transition-colors hover:bg-accent/30 @[1900px]/storage:px-3 @[2500px]/storage:px-4"
        >
          <div className="flex items-center justify-between gap-2">
            <NodeLabel label={strings.kpi.trashTitle} />
            <Trash2
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden
            />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-lg font-semibold text-foreground tabular-nums">
              {formatStorageBytes(reclaimableBytes)}
            </span>
            <span className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
              {data.silo.trashCount} {plural(data.silo.trashCount, strings.kpi.filesWord)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs text-muted-foreground tabular-nums">
            <span
              className="whitespace-nowrap"
              title={
                data.silo.trashBytes > data.silo.reclaimableTrashBytes
                  ? `${strings.kpi.siloLogical}: ${formatStorageBytes(data.silo.trashBytes)}`
                  : undefined
              }
            >
              {strings.kpi.trashLabel}: {formatStorageBytes(data.silo.reclaimableTrashBytes)}
            </span>
            <span className="whitespace-nowrap">
              {strings.kpi.unusedLabel}: {formatStorageBytes(data.silo.unusedBytes)}
            </span>
          </div>
        </button>
      </div>

      {/* Полоса 3 графиков ECharts 6 (≥1900px — столбиком, ≥2500px — 2 сверху + широкий рост снизу). */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3 @[1900px]/storage:grid-cols-1 @[2500px]/storage:grid-cols-2">
        <div className="rounded-xl border border-border/70 bg-card px-4 py-2.5">
          <div className="mb-1 flex items-center justify-between gap-2">
            <NodeLabel label={strings.charts.bySourceTitle} className="whitespace-nowrap" />
            <span className="whitespace-nowrap text-label-xs text-muted-foreground">
              {strings.charts.clickToFilter}
            </span>
          </div>
          <div className="h-[144px] @[1900px]/storage:h-[156px]">
            <EChartsCanvas
              option={sourceOption}
              ariaLabel={strings.charts.bySourceTitle}
              onItemClick={(idx) => {
                const hit = topSources[idx];
                if (hit) onSelectSource(hit.source);
              }}
            />
          </div>
        </div>

        <div className="rounded-xl border border-border/70 bg-card px-4 py-2.5">
          <div className="mb-1 flex items-center justify-between gap-2">
            <NodeLabel label={strings.charts.byCategoryTitle} className="whitespace-nowrap" />
            <span className="whitespace-nowrap text-label-xs text-muted-foreground">
              {strings.charts.clickToFilter}
            </span>
          </div>
          <div className="h-[144px] @[1900px]/storage:h-[156px]">
            <EChartsCanvas
              option={categoryOption}
              ariaLabel={strings.charts.byCategoryTitle}
              onItemClick={(idx) => {
                const hit = orderedCategories[idx];
                if (hit) onSelectCategory(hit.category);
              }}
            />
          </div>
        </div>

        <div className="rounded-xl border border-border/70 bg-card px-4 py-2.5 @[2500px]/storage:col-span-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <NodeLabel label={strings.charts.monthlyGrowthTitle} className="whitespace-nowrap" />
          </div>
          <div className="h-[144px] @[1900px]/storage:h-[156px] @[2500px]/storage:h-[184px]">
            <EChartsCanvas option={growthOption} ariaLabel={strings.charts.monthlyGrowthTitle} />
          </div>
        </div>
      </div>
    </div>
  );
}
