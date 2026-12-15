import { BarChart3, RefreshCw } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import type { ReactNode } from 'react';

import type { DataTableField } from '../../../shared/views/data-table.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import type { FilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { StorageSectionSwitcher, type StorageSectionId } from './storage-section-switcher.js';

const strings = ui.portalSettings.storage;

/**
 * Шапка раздела «Настройки портала → Хранилище» (#1238):
 * единая строка `h-14` без `border-b` (живой эталон `AiRegistryHeader` и `ListToolbar`);
 * все фильтры и пресеты живут внутри выезжающей панели поисковой строки `ListToolbar`.
 */
export function StorageHeader<T>({
  section,
  count,
  trashCount,
  onSection,
  toolbar,
  filterDefs,
  builtinPresets,
  searchPlaceholder,
  viewKey,
  defs,
  chartsCollapsed,
  onToggleCharts,
  onRefresh,
  isRefreshing,
  extraRight,
}: {
  section: StorageSectionId;
  count: number | null;
  trashCount?: number;
  onSection: (next: StorageSectionId) => void;
  toolbar: FilterWorkspaceState;
  filterDefs: FilterFieldDef<unknown>[];
  builtinPresets: FilterPreset[];
  searchPlaceholder: string;
  viewKey?: string;
  defs?: DataTableField<T>[];
  chartsCollapsed: boolean;
  onToggleCharts: () => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  extraRight?: ReactNode;
}) {
  const rightActions = (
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
        <RefreshCw className={`size-4 ${isRefreshing ? 'animate-spin' : ''}`} strokeWidth={1.75} />
      </Button>
      {viewKey && defs ? <ViewSettings viewKey={viewKey} defs={defs} /> : null}
    </div>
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
            workspace={toolbar}
            defs={filterDefs}
            builtinPresets={builtinPresets}
            searchPlaceholder={searchPlaceholder}
            left={
              <StorageSectionSwitcher
                value={section}
                trashCount={trashCount}
                onChange={onSection}
              />
            }
            right={rightActions}
          />
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <StorageSectionSwitcher value={section} trashCount={trashCount} onChange={onSection} />
            {rightActions}
          </div>
        )}
      </div>
    </div>
  );
}
