import {
  Calendar,
  ChevronDown,
  CopyPlus,
  FileSpreadsheet,
  Filter,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  Redo2,
  RotateCcw,
  Save,
  Undo2,
  X,
} from 'lucide-react';
import {
  ui,
  type DashboardCustomRange,
  type DashboardFilterDimension,
  type DashboardGlobalFilterConfig,
  type DashboardPeriod,
  type DashboardWidthMode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import type { ActiveCrossFilter } from '../model/cross-filter.js';

const ALL_PERIOD_OPTIONS: readonly DashboardPeriod[] = [
  '7d',
  '30d',
  'this_month',
  'prev_month',
  '90d',
  '365d',
  'all',
  'custom',
];

type GlobalFilterDim = DashboardGlobalFilterConfig['dimension'];

const CONFIGURABLE_GLOBAL_DIMENSIONS: readonly GlobalFilterDim[] = [
  'departmentId',
  'projectId',
  'portfolioId',
  'letterDirection',
  'taskStatus',
  'taskPriority',
  'userId',
];

interface DashboardToolbarProps {
  isEditing: boolean;
  canEdit: boolean;
  hasRemoteUpdate: boolean;
  canUndo: boolean;
  canRedo: boolean;
  saving: boolean;
  globalPeriod: DashboardPeriod;
  customRange?: DashboardCustomRange;
  /** Показывать ли чип выбора периода (скрывается на чисто статических/медиа-отчётах). */
  showPeriodFilter?: boolean;
  /** Глобальные фильтры-чипы, вынесенные автором в шапку отчёта. */
  globalFilters?: readonly DashboardGlobalFilterConfig[];
  onAddGlobalFilter?: (dimension: GlobalFilterDim) => void;
  onRemoveGlobalFilter?: (id: string) => void;
  crossFilters: readonly ActiveCrossFilter[];
  /** Текущий режим ширины (`standard` | `full`). */
  widthMode: DashboardWidthMode;
  /** Показывать ли пункт переключения ширины (в Edit — всегда, в View — на `>= 1800px`). */
  showWidthToggle: boolean;
  onWidthModeChange: (next: DashboardWidthMode) => void;
  onPeriodChange: (period: DashboardPeriod) => void;
  onCustomRangeChange?: (range: DashboardCustomRange) => void;
  onRemoveFilter: (dimension: DashboardFilterDimension) => void;
  onClearAllFilters: () => void;
  onEnterEdit: () => void;
  onAddWidget: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onReset?: () => void;
  onCancel: () => void;
  onSave: () => void;
  /** Кнопка «Скопировать в Мои отчёты» (в меню `...`). */
  onCopyToMyReports?: () => void;
  copyPending?: boolean;
  /** Экспорт всего отчёта в Excel (в меню `...`). */
  onExportExcel?: () => void;
  /** Печать / сохранение в PDF (в меню `...`). */
  onPrint?: () => void;
  /** Скрыть правую группу кнопок просмотра, если они уже вынесены во внешнюю шапку (`ReportHeader`). */
  hideViewActions?: boolean;
  /** Компактный вид (внутри вкладки карточки проекта). */
  compact?: boolean;
  /** Дополнительный компактный чип слева рядом с периодом (контекст проекта/портфеля). */
  leftSlot?: React.ReactNode;
}

/**
 * Верхняя полоса полотна дашборда и отчёта (#1201, #1466):
 * - в View-режиме — лёгкие чипы фильтров (период, контекст шаблона, кросс-фильтры) без тяжёлых Select-инпутов;
 * - действия «Скопировать в Мои отчёты» и «Экспорт» спрятаны в `...`, а в разделе «Отчёты» — в единой шапке `ReportHeader`;
 * - в Edit-режиме — настройка состава фильтров-чипов (`+ Фильтр`), добавление виджетов, ширина и Undo/Redo.
 */
export function DashboardToolbar({
  isEditing,
  canEdit,
  hasRemoteUpdate,
  canUndo,
  canRedo,
  saving,
  globalPeriod,
  customRange,
  showPeriodFilter = true,
  globalFilters = [],
  onAddGlobalFilter,
  onRemoveGlobalFilter,
  crossFilters,
  widthMode,
  showWidthToggle,
  onWidthModeChange,
  onPeriodChange,
  onCustomRangeChange,
  onRemoveFilter,
  onClearAllFilters,
  onEnterEdit,
  onAddWidget,
  onUndo,
  onRedo,
  onReset,
  onCancel,
  onSave,
  onCopyToMyReports,
  copyPending = false,
  onExportExcel,
  onPrint,
  hideViewActions = false,
  compact = false,
  leftSlot,
}: DashboardToolbarProps) {
  const hasMoreMenu = Boolean(onCopyToMyReports || onExportExcel || onPrint || showWidthToggle);
  const hasLeftControls = showPeriodFilter || Boolean(leftSlot) || crossFilters.length > 0;
  const hasRightViewControls = !hideViewActions && (canEdit || hasMoreMenu);

  // Если полоса в режиме просмотра полностью пуста (например, медиа-витрина в «Отчётах») — не занимаем место.
  if (!isEditing && !hasLeftControls && !hasRightViewControls) {
    return null;
  }

  const availableDimensions = CONFIGURABLE_GLOBAL_DIMENSIONS.filter(
    (dim) => !globalFilters.some((f) => f.dimension === dim),
  );

  return (
    <div
      className={cn(
        '@container flex flex-wrap items-center justify-between gap-2.5 print:hidden',
        compact && 'gap-2',
      )}
    >
      {isEditing ? (
        hideViewActions ? (
          /* В разделе «Отчёты» кнопки редактора живут в шапке `ReportHeader` (`h-14`),
             поэтому под шапкой остаётся ровно ОДНА строка `h-7` с чипами фильтров — Δy = 0px! */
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
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs"
                  >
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
        ) : (
          /* На Главной (`/home`), где нет внешней шапки, держим ОДНУ строку — Δy = 0px. */
          <div className="flex min-h-8 w-full flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button type="button" variant="ghost" size="sm" onClick={onAddWidget}>
                <Plus className="mr-1.5 size-4" />
                {ui.home.dashboard.addWidget}
              </Button>
              {hasRemoteUpdate ? (
                <NodeChip tone="warning">{ui.home.dashboard.remoteUpdatedNotice}</NodeChip>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {showWidthToggle ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title={
                    widthMode === 'full'
                      ? ui.reports.header.widthStandard
                      : ui.reports.header.widthFull
                  }
                  aria-label={
                    widthMode === 'full'
                      ? ui.reports.header.widthStandard
                      : ui.reports.header.widthFull
                  }
                  onClick={() => onWidthModeChange(widthMode === 'full' ? 'standard' : 'full')}
                >
                  {widthMode === 'full' ? (
                    <Minimize2 className="size-4" />
                  ) : (
                    <Maximize2 className="size-4" />
                  )}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={!canUndo}
                title={ui.home.dashboard.undo}
                aria-label={ui.home.dashboard.undo}
                onClick={onUndo}
              >
                <Undo2 className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={!canRedo}
                title={ui.home.dashboard.redo}
                aria-label={ui.home.dashboard.redo}
                onClick={onRedo}
              >
                <Redo2 className="size-4" />
              </Button>
              {onReset ? (
                <Button type="button" variant="ghost" size="sm" onClick={onReset}>
                  <RotateCcw className="mr-1.5 size-4" />
                  {ui.home.dashboard.reset}
                </Button>
              ) : null}
              <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
                <X className="mr-1.5 size-4" />
                {ui.home.dashboard.cancel}
              </Button>
              <Button type="button" size="sm" disabled={saving} onClick={onSave}>
                <Save className="mr-1.5 size-4" />
                {saving ? ui.home.dashboard.saving : ui.home.dashboard.save}
              </Button>
            </div>
          </div>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {showPeriodFilter ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={ui.home.dashboard.inspector.fieldPeriod}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Calendar className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="optical-center whitespace-nowrap">
                      {ui.home.dashboard.periods[globalPeriod]}
                    </span>
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-44">
                  <DropdownMenuRadioGroup
                    value={globalPeriod}
                    onValueChange={(val) => onPeriodChange(val as DashboardPeriod)}
                  >
                    {ALL_PERIOD_OPTIONS.map((p) => (
                      <DropdownMenuRadioItem key={p} value={p}>
                        {ui.home.dashboard.periods[p]}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}

            {leftSlot}

            {showPeriodFilter && globalPeriod === 'custom' && onCustomRangeChange ? (
              <div className="flex items-center gap-1.5">
                <Input
                  type="date"
                  aria-label={ui.reports.filters.from}
                  value={customRange?.from ?? ''}
                  onChange={(e) =>
                    onCustomRangeChange({
                      from: e.target.value,
                      to: customRange?.to || e.target.value,
                    })
                  }
                  className="h-7 w-36 text-xs"
                />
                <span className="text-xs text-muted-foreground">–</span>
                <Input
                  type="date"
                  aria-label={ui.reports.filters.to}
                  value={customRange?.to ?? ''}
                  onChange={(e) =>
                    onCustomRangeChange({
                      from: customRange?.from || e.target.value,
                      to: e.target.value,
                    })
                  }
                  className="h-7 w-36 text-xs"
                />
              </div>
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

          {hasRightViewControls ? (
            <div className="flex items-center gap-1">
              {canEdit ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  title={ui.home.dashboard.editButton}
                  aria-label={ui.home.dashboard.editButton}
                  onClick={onEnterEdit}
                  className="gap-1.5"
                >
                  <Pencil className="size-4 shrink-0" />
                  <span className="optical-center hidden @min-[560px]:inline">
                    {ui.home.dashboard.editButton}
                  </span>
                </Button>
              ) : null}

              {hasMoreMenu ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      title={ui.reports.aria.reportMenu}
                      aria-label={ui.reports.aria.reportMenu}
                    >
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    {onCopyToMyReports ? (
                      <DropdownMenuItem disabled={copyPending} onSelect={onCopyToMyReports}>
                        <CopyPlus className="mr-2 size-4" />
                        {ui.reports.tree.copyToMyReports}
                      </DropdownMenuItem>
                    ) : null}
                    {onCopyToMyReports && (onExportExcel || onPrint) ? (
                      <DropdownMenuSeparator />
                    ) : null}
                    {onExportExcel ? (
                      <DropdownMenuItem onSelect={onExportExcel}>
                        <FileSpreadsheet className="mr-2 size-4" />
                        {ui.reports.header.exportExcel}
                      </DropdownMenuItem>
                    ) : null}
                    {onPrint ? (
                      <DropdownMenuItem onSelect={onPrint}>
                        <Printer className="mr-2 size-4" />
                        {ui.reports.header.print}
                      </DropdownMenuItem>
                    ) : null}
                    {showWidthToggle ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onSelect={() =>
                            onWidthModeChange(widthMode === 'full' ? 'standard' : 'full')
                          }
                        >
                          {widthMode === 'full' ? (
                            <Minimize2 className="mr-2 size-4" />
                          ) : (
                            <Maximize2 className="mr-2 size-4" />
                          )}
                          {widthMode === 'full'
                            ? ui.reports.header.widthStandard
                            : ui.reports.header.widthFull}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
