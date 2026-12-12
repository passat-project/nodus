import {
  Calendar,
  CopyPlus,
  Download,
  FileSpreadsheet,
  Filter,
  Maximize2,
  Minimize2,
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
  type DashboardPeriod,
  type DashboardWidthMode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { NodeChip } from '@nodus/ui/components/node-chip';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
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

interface DashboardToolbarProps {
  isEditing: boolean;
  canEdit: boolean;
  hasRemoteUpdate: boolean;
  canUndo: boolean;
  canRedo: boolean;
  saving: boolean;
  globalPeriod: DashboardPeriod;
  customRange?: DashboardCustomRange;
  crossFilters: readonly ActiveCrossFilter[];
  /** Текущий режим ширины (`standard` | `full`). */
  widthMode: DashboardWidthMode;
  /** Показывать ли кнопку переключения ширины (в Edit — всегда, в View — на `>= 1800px`). */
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
  /** Кнопка «Скопировать в Мои отчёты» (Главная / общие отчёты). */
  onCopyToMyReports?: () => void;
  copyPending?: boolean;
  /** Экспорт всего отчёта в Excel. */
  onExportExcel?: () => void;
  /** Печать / сохранение в PDF. */
  onPrint?: () => void;
  /** Скрыть полосу при компактном встраивании (например, внутри вкладки проекта). */
  compact?: boolean;
  /** Дополнительный контрол слева рядом с периодом (например, выбор проекта/портфеля в шаблонах). */
  leftSlot?: React.ReactNode;
}

/**
 * Верхняя полоса управления полотном дашборда и отчёта (#1201, #1466):
 * периоды (включая «Этот месяц / Прошлый месяц / Всё время / Свой период»),
 * чипы кросс-фильтров, чистый переключатель ширины «Стандартная / Во всю ширину»,
 * меню экспорта и действия редактора.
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
  compact = false,
  leftSlot,
}: DashboardToolbarProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 print:hidden',
        compact && 'gap-2',
      )}
    >
      {isEditing ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <NodeChip tone="active">{ui.home.dashboard.editBanner}</NodeChip>
            {hasRemoteUpdate ? (
              <NodeChip tone="warning">{ui.home.dashboard.remoteUpdatedNotice}</NodeChip>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onAddWidget}>
              <Plus className="mr-1.5 size-4" />
              {ui.home.dashboard.addWidget}
            </Button>
            {showWidthToggle ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                title={
                  widthMode === 'full'
                    ? ui.reports.header.widthStandard
                    : ui.reports.header.widthFull
                }
                onClick={() => onWidthModeChange(widthMode === 'full' ? 'standard' : 'full')}
              >
                {widthMode === 'full' ? (
                  <Minimize2 className="mr-1.5 size-4" />
                ) : (
                  <Maximize2 className="mr-1.5 size-4" />
                )}
                <span className="optical-center">
                  {widthMode === 'full'
                    ? ui.reports.header.widthFull
                    : ui.reports.header.widthStandard}
                </span>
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
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={globalPeriod}
              onValueChange={(val) => onPeriodChange(val as DashboardPeriod)}
            >
              <SelectTrigger
                className="h-8 w-auto min-w-[148px] gap-1.5 bg-card text-xs"
                aria-label={ui.home.dashboard.inspector.fieldPeriod}
              >
                <Calendar className="size-4 shrink-0 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {ALL_PERIOD_OPTIONS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {ui.home.dashboard.periods[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {leftSlot}

            {globalPeriod === 'custom' && onCustomRangeChange ? (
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
                  className="h-8 w-36 text-xs"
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
                  className="h-8 w-36 text-xs"
                />
              </div>
            ) : null}

            {crossFilters.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {crossFilters.map((filter) => (
                  <div
                    key={`${filter.dimension}:${filter.value}`}
                    title={ui.home.dashboard.multiFilterHint}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-medium text-foreground"
                  >
                    <Filter className="size-4 shrink-0 text-primary" />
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
                    className="h-8 px-2 text-xs text-muted-foreground"
                  >
                    {ui.home.dashboard.clearAllFilters}
                  </Button>
                ) : (
                  <span className="hidden text-xs text-muted-foreground xl:inline">
                    {ui.home.dashboard.multiFilterHint}
                  </span>
                )}
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            {showWidthToggle ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={widthMode === 'full'}
                title={
                  widthMode === 'full'
                    ? ui.reports.header.widthStandard
                    : ui.reports.header.widthFull
                }
                onClick={() => onWidthModeChange(widthMode === 'full' ? 'standard' : 'full')}
              >
                {widthMode === 'full' ? (
                  <Minimize2 className="mr-1.5 size-4" />
                ) : (
                  <Maximize2 className="mr-1.5 size-4" />
                )}
                <span className="optical-center">
                  {widthMode === 'full'
                    ? ui.reports.header.widthStandard
                    : ui.reports.header.widthFull}
                </span>
              </Button>
            ) : null}

            {onExportExcel || onPrint ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="sm">
                    <Download className="mr-1.5 size-4" />
                    <span className="optical-center">{ui.reports.labels.exportMenu}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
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
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}

            {onCopyToMyReports ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={copyPending}
                onClick={onCopyToMyReports}
              >
                <CopyPlus className="mr-1.5 size-4" />
                <span className="optical-center">{ui.reports.tree.copyToMyReports}</span>
              </Button>
            ) : null}

            {canEdit ? (
              <Button type="button" variant="ghost" size="sm" onClick={onEnterEdit}>
                <Pencil className="mr-1.5 size-4" />
                <span className="optical-center">{ui.home.dashboard.editButton}</span>
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
