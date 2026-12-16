import { Filter, Plus, X } from 'lucide-react';
import {
  ui,
  type DashboardCrossFilters,
  type DashboardCustomRange,
  type DashboardFilterDimension,
  type DashboardGlobalFilterConfig,
  type DashboardPeriod,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { NodeChip } from '@nodus/ui/components/node-chip';

export { ToolbarViewActions } from './dashboard-toolbar-actions.js';

import type { ActiveCrossFilter } from '../model/cross-filter.js';
import { GlobalFilterViewChips } from './dashboard-global-filter-chips.js';
import { DashboardPeriodPicker } from './dashboard-period-picker.js';

export type GlobalFilterDim = DashboardGlobalFilterConfig['dimension'];

const CONFIGURABLE_GLOBAL_DIMENSIONS: readonly GlobalFilterDim[] = [
  'departmentId',
  'projectId',
  'portfolioId',
  'taskTypeId',
  'letterDirection',
  'taskStatus',
  'taskPriority',
  'userId',
];

/** Полоса настройки глобальных фильтров-чипов в режиме редактирования отчёта. */
export function GlobalFilterChipsEditor({
  hasRemoteUpdate,
  globalFilters,
  onAddGlobalFilter,
  onRemoveGlobalFilter,
}: {
  hasRemoteUpdate: boolean;
  globalFilters: readonly DashboardGlobalFilterConfig[];
  onAddGlobalFilter?: (dimension: GlobalFilterDim) => void;
  onRemoveGlobalFilter?: (id: string) => void;
}) {
  const availableDimensions = CONFIGURABLE_GLOBAL_DIMENSIONS.filter(
    (dim) => !globalFilters.some((f) => f.dimension === dim),
  );

  return (
    <div className="flex min-h-7 w-full flex-wrap items-center gap-1.5">
      {hasRemoteUpdate ? (
        <NodeChip tone="warning">{ui.home.dashboard.remoteUpdatedNotice}</NodeChip>
      ) : null}
      <span className="text-xs text-muted-foreground">
        {ui.reports.filters.globalFiltersTitle}:
      </span>
      {globalFilters.map((gf) => (
        <span
          key={gf.id}
          className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-xs text-foreground"
        >
          <Filter className="size-3 text-muted-foreground" />
          <span>{gf.label}</span>
          {onRemoveGlobalFilter ? (
            <button
              type="button"
              aria-label={ui.home.dashboard.clearFilter}
              onClick={() => onRemoveGlobalFilter(gf.id)}
              className="ml-0.5 flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </span>
      ))}
      {onAddGlobalFilter && availableDimensions.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs">
              <Plus className="size-3.5" />
              <span>{ui.reports.filters.addGlobalFilter}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-48">
            {availableDimensions.map((dim) => (
              <DropdownMenuItem key={dim} onSelect={() => onAddGlobalFilter(dim)}>
                <Filter className="mr-2 size-3.5 text-muted-foreground" />
                {ui.home.dashboard.filterDimensions[dim]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

/** Левая группа чипов режима просмотра: период, произвольный диапазон, глобальные фильтры, слот контекста и кросс-фильтры. */
export function ViewFilterChips({
  showPeriodFilter,
  globalPeriod,
  customRange,
  globalFilters = [],
  globalFilterValues = {},
  onGlobalFilterChange,
  leftSlot,
  crossFilters,
  onPeriodChange,
  onCustomRangeChange,
  onRemoveFilter,
  onClearAllFilters,
}: {
  showPeriodFilter: boolean;
  globalPeriod: DashboardPeriod;
  customRange?: DashboardCustomRange;
  globalFilters?: readonly DashboardGlobalFilterConfig[];
  globalFilterValues?: DashboardCrossFilters;
  onGlobalFilterChange?: (dimension: GlobalFilterDim, value: string | undefined) => void;
  leftSlot?: React.ReactNode;
  crossFilters: readonly ActiveCrossFilter[];
  onPeriodChange: (period: DashboardPeriod) => void;
  onCustomRangeChange?: (range: DashboardCustomRange) => void;
  onRemoveFilter: (dimension: DashboardFilterDimension) => void;
  onClearAllFilters: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {showPeriodFilter ? (
        <DashboardPeriodPicker
          globalPeriod={globalPeriod}
          customRange={customRange}
          onPeriodChange={onPeriodChange}
          onCustomRangeChange={onCustomRangeChange}
        />
      ) : null}

      {leftSlot}

      {globalFilters.length > 0 && onGlobalFilterChange ? (
        <GlobalFilterViewChips
          globalFilters={globalFilters}
          values={globalFilterValues}
          onChange={onGlobalFilterChange}
        />
      ) : null}

      {crossFilters.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {crossFilters.map((filter) => (
            <div
              key={`${filter.dimension}:${filter.value}`}
              title={ui.home.dashboard.multiFilterHint}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-2.5 text-xs font-medium text-foreground"
            >
              <Filter className="size-3.5 shrink-0 text-primary" />
              <span className="text-muted-foreground">
                {ui.home.dashboard.filterDimensions[filter.dimension]}:
              </span>
              <span className="max-w-[180px] truncate font-semibold">{filter.label}</span>
              <button
                type="button"
                title={ui.home.dashboard.clearFilter}
                aria-label={ui.home.dashboard.clearFilter}
                onClick={() => onRemoveFilter(filter.dimension)}
                className="ml-0.5 flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-primary/20 hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
          {crossFilters.length > 1 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClearAllFilters}
              className="h-7 px-2 text-xs text-muted-foreground"
            >
              {ui.home.dashboard.clearAllFilters}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
