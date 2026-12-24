import { Maximize2, Minimize2, Plus, Redo2, RotateCcw, Save, Undo2, X } from 'lucide-react';
import {
  ui,
  type DashboardCrossFilters,
  type DashboardCustomRange,
  type DashboardFilterDimension,
  type DashboardGlobalFilterConfig,
  type DashboardPeriod,
  type DashboardWidthMode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import type { ActiveCrossFilter } from '../model/cross-filter.js';
import {
  GlobalFilterChipsEditor,
  ToolbarViewActions,
  ViewFilterChips,
  type GlobalFilterDim,
} from './dashboard-toolbar-filters.js';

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
  globalFilterValues?: DashboardCrossFilters;
  onGlobalFilterChange?: (dimension: GlobalFilterDim, value: string | undefined) => void;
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
  /** Идёт ли выгрузка отчёта в Excel (блокирует повторный запуск). */
  exportPending?: boolean;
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
  globalFilterValues,
  onGlobalFilterChange,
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
  exportPending = false,
  onExportExcel,
  onPrint,
  hideViewActions = false,
  compact = false,
  leftSlot,
}: DashboardToolbarProps) {
  const hasMoreMenu = Boolean(onCopyToMyReports || onExportExcel || onPrint || showWidthToggle);
  const hasLeftControls =
    showPeriodFilter || Boolean(leftSlot) || globalFilters.length > 0 || crossFilters.length > 0;
  const hasRightViewControls = !hideViewActions && (canEdit || hasMoreMenu);

  // Если полоса в режиме просмотра полностью пуста (например, медиа-витрина в «Отчётах») — не занимаем место.
  if (!isEditing && !hasLeftControls && !hasRightViewControls) {
    return null;
  }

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
          <GlobalFilterChipsEditor
            hasRemoteUpdate={hasRemoteUpdate}
            globalFilters={globalFilters}
            onAddGlobalFilter={onAddGlobalFilter}
            onRemoveGlobalFilter={onRemoveGlobalFilter}
          />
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
          <ViewFilterChips
            showPeriodFilter={showPeriodFilter}
            globalPeriod={globalPeriod}
            customRange={customRange}
            globalFilters={globalFilters}
            globalFilterValues={globalFilterValues}
            onGlobalFilterChange={onGlobalFilterChange}
            leftSlot={leftSlot}
            crossFilters={crossFilters}
            onPeriodChange={onPeriodChange}
            onCustomRangeChange={onCustomRangeChange}
            onRemoveFilter={onRemoveFilter}
            onClearAllFilters={onClearAllFilters}
          />

          {hasRightViewControls ? (
            <ToolbarViewActions
              canEdit={canEdit}
              hasMoreMenu={hasMoreMenu}
              copyPending={copyPending}
              exportPending={exportPending}
              showWidthToggle={showWidthToggle}
              widthMode={widthMode}
              onEnterEdit={onEnterEdit}
              onCopyToMyReports={onCopyToMyReports}
              onExportExcel={onExportExcel}
              onPrint={onPrint}
              onWidthModeChange={onWidthModeChange}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
