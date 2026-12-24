import { Plus } from 'lucide-react';
import { useMemo } from 'react';
import {
  ui,
  type DashboardDocument,
  type DashboardDocumentV2,
  type DashboardWidthMode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { calendarAvailableForModules } from '../../api/calendar-available.js';
import { useAuthStore } from '../../auth-store.js';
import { removeCrossFilter } from '../model/cross-filter.js';
import {
  DashboardRuntimeProvider,
  type DashboardRuntimeContextValue,
} from '../model/dashboard-runtime.js';
import { DashboardAdaptiveView } from './dashboard-adaptive-view.js';
import { DashboardDialogs } from './dashboard-dialogs.js';
import { DashboardGrid } from './dashboard-grid.js';
import { DashboardToolbar } from './dashboard-toolbar.js';
import { useDashboardCanvasState } from './use-dashboard-canvas-state.js';
import { WidgetCatalogDialog } from './widget-catalog-dialog.js';
import { WidgetDrilldownDrawer } from './widget-drilldown-drawer.js';
import { WidgetInspectorPanel } from './widget-inspector-panel.js';

export interface DashboardHeaderActions {
  /** Идёт ли редактирование полотна. */
  isEditing: boolean;
  /** Разрешено ли редактирование на текущем устройстве. */
  canEdit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  saving: boolean;
  hasRemoteUpdate: boolean;
  widthMode: DashboardWidthMode;
  showWidthToggle: boolean;
  onWidthModeChange: (next: DashboardWidthMode) => void;
  onEnterEdit: () => void;
  onAddWidget: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onCancel: () => void;
  onSave: () => void;
  onExportExcel?: () => void;
  onPrint: () => void;
}

export interface DashboardCanvasProps {
  /** Идентификатор/контекст полотна (смена сбрасывает локальные фильтры и режим правки). */
  resetKey: string;
  document: DashboardDocument;
  revision: number;
  canEdit: boolean;
  /** Сразу открыть полотно в режиме редактирования (например, сразу после создания отчёта). */
  autoEnterEdit?: boolean;
  /** Контекст текстов тостов сохранения (`home` — Главная, `report` — Отчёт). */
  toastContext?: 'home' | 'report';
  /** Контекст исполнения запросов виджетов, drill-down, загрузки медиа и экспорта. */
  runtime: Omit<
    DashboardRuntimeContextValue,
    'customRange' | 'globalFilterValues' | 'onOpenDrilldown'
  >;
  /** Сохранение документа v2 с проверкой ревизии (`409` → диалог конфликта). */
  onSaveDocument?: (params: {
    expectedRevision: number;
    document: DashboardDocumentV2;
  }) => Promise<{ revision: number }>;
  /** Сброс к шаблону по умолчанию (опционально — для Главной). */
  onResetDocument?: () => Promise<{ revision: number }>;
  /** Перезагрузка документа при конфликте ревизий. */
  onReloadDocument?: () => void;
  /** Копировать в «Мои отчёты». */
  onCopyToMyReports?: () => void;
  copyPending?: boolean;
  /** Идёт ли сейчас выгрузка отчёта в Excel (блокирует повторный клик). */
  exportPending?: boolean;
  /** Компактный режим (для встроенной вкладки внутри карточки проекта). */
  compact?: boolean;
  /** Внешняя полноширинная шапка над областью прокрутки (например, `ReportHeader` в «Отчётах»). */
  renderHeader?: (actions: DashboardHeaderActions) => React.ReactNode;
  /** Дополнительный слот внутри области полотна над тулбаром. */
  headerSlot?: React.ReactNode;
  /** Дополнительный компактный чип слева в тулбаре рядом с периодом (селектор проекта/портфеля). */
  toolbarLeftSlot?: React.ReactNode;
}

/**
 * Единый самодостаточный компонент BI-полотна Nodus (#1466):
 * переиспользуется без дублирования на Главной (`/home`), в разделе «Отчёты»
 * (`/reports/*`) и во вкладке «Отчёт» карточки проекта.
 */
export function DashboardCanvas({
  resetKey,
  document,
  revision,
  canEdit,
  autoEnterEdit = false,
  toastContext = 'report',
  runtime,
  onSaveDocument,
  onResetDocument,
  onReloadDocument,
  onCopyToMyReports,
  copyPending = false,
  exportPending = false,
  compact = false,
  renderHeader,
  headerSlot,
  toolbarLeftSlot,
}: DashboardCanvasProps) {
  const state = useDashboardCanvasState({
    resetKey,
    document,
    revision,
    canEdit,
    autoEnterEdit,
    toastContext,
    runtime,
    onSaveDocument,
    onResetDocument,
  });

  const { editor, activeDoc } = state;
  const calendarEnabled = useAuthStore((s) => calendarAvailableForModules(s.user?.modules));
  const activeWidgets = useMemo(
    () =>
      calendarEnabled
        ? state.activeWidgets
        : state.activeWidgets.filter((widget) => widget.kind !== 'calendar_today'),
    [calendarEnabled, state.activeWidgets],
  );
  const headerNode = renderHeader?.(state.headerActions);

  const canvasBody = (
    <div
      ref={state.viewportRef}
      className={cn('w-full min-w-0', renderHeader && 'min-h-0 flex-1 overflow-y-auto')}
    >
      <div
        className={cn(
          'mx-auto flex w-full flex-col gap-4',
          compact ? 'px-1 pb-4 pt-1' : 'px-4 pb-8 pt-3',
          state.containerMaxWidth,
        )}
      >
        {headerSlot}

        <DashboardToolbar
          isEditing={state.isEditing}
          canEdit={state.effectiveCanEdit}
          hasRemoteUpdate={editor.hasRemoteUpdate}
          canUndo={editor.canUndo}
          canRedo={editor.canRedo}
          saving={state.saving}
          globalPeriod={state.globalPeriod}
          customRange={state.customRange}
          showPeriodFilter={state.hasPeriodWidgets}
          globalFilters={activeDoc.globalFilters}
          globalFilterValues={state.globalFilterValues}
          onGlobalFilterChange={state.handleGlobalFilterChange}
          onAddGlobalFilter={(dimension) =>
            editor.setGlobalFilters([
              ...activeDoc.globalFilters,
              {
                id: `gf-${dimension}`,
                dimension,
                label: ui.home.dashboard.filterDimensions[dimension],
              },
            ])
          }
          onRemoveGlobalFilter={(id) =>
            editor.setGlobalFilters(activeDoc.globalFilters.filter((f) => f.id !== id))
          }
          crossFilters={state.crossFilters}
          widthMode={state.effectiveWidthMode}
          showWidthToggle={state.showWidthToggle}
          onWidthModeChange={state.handleWidthModeChange}
          onPeriodChange={state.setPeriodOverride}
          onCustomRangeChange={state.setCustomRange}
          onRemoveFilter={(dim) => state.setCrossFilters((prev) => removeCrossFilter(prev, dim))}
          onClearAllFilters={() => state.setCrossFilters([])}
          onEnterEdit={state.handleEnterEdit}
          onAddWidget={() => state.setCatalogOpen(true)}
          onUndo={editor.undo}
          onRedo={editor.redo}
          onReset={onResetDocument ? () => state.setResetConfirmOpen(true) : undefined}
          onCancel={editor.cancelEdit}
          onSave={() => void state.handleSave()}
          onCopyToMyReports={onCopyToMyReports}
          copyPending={copyPending}
          exportPending={exportPending}
          onExportExcel={state.headerActions.onExportExcel}
          onPrint={() => window.print()}
          hideViewActions={Boolean(renderHeader)}
          compact={compact}
          leftSlot={toolbarLeftSlot}
        />

        <div className="flex min-w-0 items-start gap-4">
          {activeWidgets.length === 0 ? (
            <div className="node-panel flex min-h-[260px] flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <h2 className="text-base font-semibold text-foreground">
                {ui.home.dashboard.emptyCanvasTitle}
              </h2>
              <p className="max-w-md text-sm text-muted-foreground">
                {ui.home.dashboard.emptyCanvasHint}
              </p>
              {state.isEditing ? (
                <Button type="button" size="sm" onClick={() => state.setCatalogOpen(true)}>
                  <Plus className="mr-1.5 size-4" />
                  {ui.home.dashboard.addWidget}
                </Button>
              ) : null}
            </div>
          ) : state.layoutMode === 'compact' || state.layoutMode === 'stack' ? (
            <DashboardAdaptiveView
              mode={state.layoutMode}
              widgets={activeWidgets}
              globalPeriod={state.globalPeriod}
              crossFilters={state.crossFilters}
              onToggleCrossFilter={state.handleToggleCrossFilter}
            />
          ) : (
            <DashboardGrid
              widgets={activeWidgets}
              globalPeriod={state.globalPeriod}
              isEditing={state.isEditing}
              selectedId={editor.selectedId}
              crossFilters={state.isEditing ? [] : state.crossFilters}
              onToggleCrossFilter={state.handleToggleCrossFilter}
              onLayoutChange={editor.applyLayout}
              onSelect={editor.setSelectedId}
              onDuplicate={editor.duplicateWidget}
              onRemove={editor.removeWidget}
            />
          )}

          <WidgetInspectorPanel
            widget={state.isEditing ? editor.selectedWidget : null}
            sources={runtime.sources}
            builderSchema={runtime.builderSchema}
            onChange={(next) => editor.updateWidget(next.id, next)}
            onResizePreset={editor.resizePreset}
            onMoveStep={editor.moveStep}
            onClose={() => editor.setSelectedId(null)}
          />

          <WidgetDrilldownDrawer
            request={state.isEditing ? null : state.drilldown}
            onClose={() => state.setDrilldown(null)}
          />
        </div>

        <WidgetCatalogDialog
          open={state.catalogOpen}
          onOpenChange={state.setCatalogOpen}
          onPick={editor.addWidget}
          allowCompanyWidgets={runtime.allowCompanyWidgets ?? true}
          allowCalendar={calendarEnabled && runtime.queryPrefix === 'home'}
        />

        <DashboardDialogs
          resetOpen={state.resetConfirmOpen}
          onResetOpenChange={state.setResetConfirmOpen}
          resetPending={state.resetPending}
          onResetConfirm={() => void state.handleResetConfirm()}
          conflictOpen={state.conflictOpen}
          onConflictOpenChange={state.setConflictOpen}
          onConflictReload={() => {
            state.setConflictOpen(false);
            editor.cancelEdit();
            onReloadDocument?.();
          }}
        />
      </div>
    </div>
  );

  return (
    <DashboardRuntimeProvider value={state.fullRuntime}>
      {renderHeader ? (
        <>
          {headerNode}
          {canvasBody}
        </>
      ) : (
        canvasBody
      )}
    </DashboardRuntimeProvider>
  );
}
