import {
  Columns2,
  Filter,
  Pencil,
  Plus,
  RectangleHorizontal,
  Redo2,
  RotateCcw,
  Save,
  Undo2,
  X,
} from 'lucide-react';
import { ui, type DashboardFilterDimension, type DashboardPeriod } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import type { ActiveCrossFilter } from '../model/cross-filter.js';
import type { WideLayoutPreference } from '../model/responsive-layout.js';

const PERIOD_OPTIONS: readonly { value: DashboardPeriod; label: string }[] = [
  { value: '7d', label: ui.home.dashboard.periods['7d'] },
  { value: '30d', label: ui.home.dashboard.periods['30d'] },
  { value: '90d', label: ui.home.dashboard.periods['90d'] },
  { value: '365d', label: ui.home.dashboard.periods['365d'] },
];

interface DashboardToolbarProps {
  isEditing: boolean;
  canEdit: boolean;
  hasRemoteUpdate: boolean;
  canUndo: boolean;
  canRedo: boolean;
  saving: boolean;
  globalPeriod: DashboardPeriod;
  crossFilters: readonly ActiveCrossFilter[];
  /** Показывать ли переключатель «Две колонки / Одна колонка» (только на широких мониторах ≥ 2000px). */
  showWideToggle?: boolean;
  widePreference?: WideLayoutPreference;
  onWidePreferenceChange?: (next: WideLayoutPreference) => void;
  onPeriodChange: (period: DashboardPeriod) => void;
  onRemoveFilter: (dimension: DashboardFilterDimension) => void;
  onClearAllFilters: () => void;
  onEnterEdit: () => void;
  onAddWidget: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onReset: () => void;
  onCancel: () => void;
  onSave: () => void;
}

/**
 * Верхняя полоса управления корпоративной Главной (#1201):
 * - в View-режиме: переключатель периода, чипы кросс-фильтров (Power BI) и кнопка «Настроить»;
 * - в Edit-режиме: баннер правки, добавление виджета, Undo/Redo, сброс, отмена, сохранение.
 */
export function DashboardToolbar({
  isEditing,
  canEdit,
  hasRemoteUpdate,
  canUndo,
  canRedo,
  saving,
  globalPeriod,
  crossFilters,
  showWideToggle = false,
  widePreference = 'dual',
  onWidePreferenceChange,
  onPeriodChange,
  onRemoveFilter,
  onClearAllFilters,
  onEnterEdit,
  onAddWidget,
  onUndo,
  onRedo,
  onReset,
  onCancel,
  onSave,
}: DashboardToolbarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {isEditing ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <NodeChip tone="active">{ui.home.dashboard.editBanner}</NodeChip>
            {hasRemoteUpdate ? (
              <NodeChip tone="warning">{ui.home.dashboard.remoteUpdatedNotice}</NodeChip>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onAddWidget}>
              <Plus className="mr-1.5 size-4" />
              {ui.home.dashboard.addWidget}
            </Button>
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
            <Button type="button" variant="ghost" size="sm" onClick={onReset}>
              <RotateCcw className="mr-1.5 size-3.5" />
              {ui.home.dashboard.reset}
            </Button>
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
          <div className="flex flex-wrap items-center gap-2.5">
            <SegmentedControl
              value={globalPeriod}
              options={PERIOD_OPTIONS}
              onChange={onPeriodChange}
              ariaLabel={ui.home.dashboard.inspector.fieldPeriod}
              activeClassName={SEGMENTED_ACTIVE_TONAL}
              layout="grid"
              size="sm"
            />
            {crossFilters.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {crossFilters.map((filter) => (
                  <div
                    key={`${filter.dimension}:${filter.value}`}
                    title={ui.home.dashboard.multiFilterHint}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-medium text-foreground"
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
                ) : (
                  <span className="hidden text-xs text-muted-foreground xl:inline">
                    {ui.home.dashboard.multiFilterHint}
                  </span>
                )}
              </div>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {showWideToggle && onWidePreferenceChange ? (
              <div
                role="group"
                aria-label={ui.home.dashboard.layoutModeAria}
                className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
              >
                <button
                  type="button"
                  title={ui.home.dashboard.layoutDual}
                  aria-label={ui.home.dashboard.layoutDual}
                  aria-pressed={widePreference === 'dual'}
                  onClick={() => onWidePreferenceChange('dual')}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors',
                    widePreference === 'dual'
                      ? 'bg-primary/12 text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Columns2 className="size-3.5 shrink-0" />
                  <span className="leading-none pt-px">{ui.home.dashboard.layoutDual}</span>
                </button>
                <button
                  type="button"
                  title={ui.home.dashboard.layoutSingle}
                  aria-label={ui.home.dashboard.layoutSingle}
                  aria-pressed={widePreference === 'single'}
                  onClick={() => onWidePreferenceChange('single')}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors',
                    widePreference === 'single'
                      ? 'bg-primary/12 text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <RectangleHorizontal className="size-3.5 shrink-0" />
                  <span className="leading-none pt-px">{ui.home.dashboard.layoutSingle}</span>
                </button>
              </div>
            ) : null}
            {canEdit ? (
              <Button type="button" variant="ghost" size="sm" onClick={onEnterEdit}>
                <Pencil className="mr-1.5 size-3.5" />
                {ui.home.dashboard.editButton}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
