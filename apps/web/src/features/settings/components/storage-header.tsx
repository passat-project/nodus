import { BarChart3, RefreshCw, X } from 'lucide-react';
import {
  storageFileCategorySchema,
  storageSourceSchema,
  ui,
  type StorageFileCategory,
  type StorageSource,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import type { ReactNode } from 'react';

import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import type { ListToolbarState } from '../../../shared/views/use-list-toolbar.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import type { DataTableField } from '../../../shared/views/data-table.js';
import { StorageSectionSwitcher, type StorageSectionId } from './storage-section-switcher.js';

const strings = ui.portalSettings.storage;
const ALL = '__all__';
const MB = 1024 * 1024;

export interface StorageFilterValues {
  ownerId?: string;
  ownerName?: string;
  source?: StorageSource;
  category?: StorageFileCategory;
  minBytes?: number;
  olderDays?: number;
  duplicatesOnly?: boolean;
}

/**
 * Шапка раздела «Настройки портала → Хранилище» (#1238):
 * одна строка `h-14` без `border-b` (живой эталон `AiRegistryHeader`).
 */
export function StorageHeader<T>({
  section,
  count,
  trashCount,
  onSection,
  toolbar,
  searchPlaceholder,
  viewKey,
  defs,
  chartsCollapsed,
  onToggleCharts,
  onRefresh,
  isRefreshing,
  filters,
  onChangeFilters,
  onResetFilters,
  extraRight,
}: {
  section: StorageSectionId;
  count: number | null;
  trashCount?: number;
  onSection: (next: StorageSectionId) => void;
  toolbar: ListToolbarState;
  searchPlaceholder: string;
  viewKey?: string;
  defs?: DataTableField<T>[];
  chartsCollapsed: boolean;
  onToggleCharts: () => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  filters?: StorageFilterValues;
  onChangeFilters?: (patch: Partial<StorageFilterValues>) => void;
  onResetFilters?: () => void;
  extraRight?: ReactNode;
}) {
  const showFileFilters =
    (section === 'files' || section === 'direct') && filters && onChangeFilters;
  const hasActiveFilter = Boolean(
    filters?.ownerId ||
    (section === 'files' && filters?.source) ||
    filters?.category ||
    filters?.minBytes ||
    filters?.olderDays ||
    filters?.duplicatesOnly,
  );

  return (
    <div className="shrink-0">
      <div className="flex h-14 items-center gap-3 px-6">
        <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
          {strings.title}
          {count !== null ? (
            <span className="ml-2 align-middle font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
              {count}
            </span>
          ) : null}
        </h1>

        {section !== 'cleanup' ? (
          <ListToolbar
            className="min-w-0 flex-1 px-0"
            toolbar={toolbar}
            defs={[]}
            searchPlaceholder={searchPlaceholder}
            left={
              <StorageSectionSwitcher
                value={section}
                trashCount={trashCount}
                onChange={onSection}
              />
            }
            right={
              <div className="flex shrink-0 items-center gap-1">
                {extraRight}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onToggleCharts}
                  aria-pressed={!chartsCollapsed}
                  className="whitespace-nowrap"
                >
                  <BarChart3 className="size-4" strokeWidth={1.75} data-icon="inline-start" />
                  {chartsCollapsed ? strings.toolbar.showCharts : strings.toolbar.hideCharts}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={onRefresh}
                  disabled={isRefreshing}
                  aria-label={strings.toolbar.refresh}
                  title={strings.toolbar.refresh}
                >
                  <RefreshCw
                    className={`size-4 ${isRefreshing ? 'animate-spin' : ''}`}
                    strokeWidth={1.75}
                  />
                </Button>
                {viewKey && defs ? <ViewSettings viewKey={viewKey} defs={defs} /> : null}
              </div>
            }
          />
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <StorageSectionSwitcher value={section} trashCount={trashCount} onChange={onSection} />
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                onClick={onToggleCharts}
                aria-pressed={!chartsCollapsed}
                className="whitespace-nowrap"
              >
                <BarChart3 className="size-4" strokeWidth={1.75} data-icon="inline-start" />
                {chartsCollapsed ? strings.toolbar.showCharts : strings.toolbar.hideCharts}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onRefresh}
                disabled={isRefreshing}
                aria-label={strings.toolbar.refresh}
                title={strings.toolbar.refresh}
              >
                <RefreshCw
                  className={`size-4 ${isRefreshing ? 'animate-spin' : ''}`}
                  strokeWidth={1.75}
                />
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Компактная полоса быстрых фильтров в один ряд для реестров файлов. */}
      {showFileFilters ? (
        <div className="flex flex-wrap items-center gap-2 px-6 pb-3">
          {section === 'files' ? (
            <Select
              value={filters.source ?? ALL}
              onValueChange={(v) =>
                onChangeFilters({ source: v === ALL ? undefined : (v as StorageSource) })
              }
            >
              <SelectTrigger className="h-8 w-auto min-w-40 text-sm">
                <SelectValue placeholder={strings.toolbar.allSources} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{strings.toolbar.allSources}</SelectItem>
                {storageSourceSchema.options.map((src) => (
                  <SelectItem key={src} value={src}>
                    {strings.sources[src]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          <Select
            value={filters.category ?? ALL}
            onValueChange={(v) =>
              onChangeFilters({ category: v === ALL ? undefined : (v as StorageFileCategory) })
            }
          >
            <SelectTrigger className="h-8 w-auto min-w-36 text-sm">
              <SelectValue placeholder={strings.toolbar.allCategories} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{strings.toolbar.allCategories}</SelectItem>
              {storageFileCategorySchema.options.map((cat) => (
                <SelectItem key={cat} value={cat}>
                  {strings.categories[cat]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={filters.minBytes ? String(filters.minBytes) : ALL}
            onValueChange={(v) => onChangeFilters({ minBytes: v === ALL ? undefined : Number(v) })}
          >
            <SelectTrigger className="h-8 w-auto min-w-36 text-sm">
              <SelectValue placeholder={strings.toolbar.anySize} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{strings.toolbar.anySize}</SelectItem>
              <SelectItem value={String(10 * MB)}>{strings.toolbar.size10Mb}</SelectItem>
              <SelectItem value={String(50 * MB)}>{strings.toolbar.size50Mb}</SelectItem>
              <SelectItem value={String(100 * MB)}>{strings.toolbar.size100Mb}</SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={filters.olderDays ? String(filters.olderDays) : ALL}
            onValueChange={(v) => onChangeFilters({ olderDays: v === ALL ? undefined : Number(v) })}
          >
            <SelectTrigger className="h-8 w-auto min-w-36 text-sm">
              <SelectValue placeholder={strings.toolbar.anyAge} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{strings.toolbar.anyAge}</SelectItem>
              <SelectItem value="90">{strings.toolbar.age3Months}</SelectItem>
              <SelectItem value="180">{strings.toolbar.age6Months}</SelectItem>
              <SelectItem value="365">{strings.toolbar.age12Months}</SelectItem>
            </SelectContent>
          </Select>

          <Button
            type="button"
            variant="ghost"
            onClick={() => onChangeFilters({ duplicatesOnly: !filters.duplicatesOnly })}
            className={
              filters.duplicatesOnly ? 'h-8 bg-accent text-foreground' : 'h-8 text-muted-foreground'
            }
          >
            {strings.toolbar.duplicatesOnly}
          </Button>

          {filters.ownerId ? (
            <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-accent px-2.5 text-xs text-foreground">
              <span>{filters.ownerName ?? strings.columns.owner}</span>
              <button
                type="button"
                aria-label={strings.toolbar.resetFilters}
                onClick={() => onChangeFilters({ ownerId: undefined, ownerName: undefined })}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </span>
          ) : null}

          {hasActiveFilter && onResetFilters ? (
            <Button type="button" variant="ghost" onClick={onResetFilters} className="h-8 text-xs">
              <X className="size-3.5" data-icon="inline-start" />
              {strings.toolbar.resetFilters}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
