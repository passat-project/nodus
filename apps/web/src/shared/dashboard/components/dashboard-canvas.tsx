import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import {
  ErrorCode,
  getDashboardWidgets,
  ui,
  type DashboardCustomRange,
  type DashboardDocument,
  type DashboardDocumentV2,
  type DashboardPeriod,
  type DashboardWidthMode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../api-client.js';
import { useIsMobile } from '../../lib/use-mobile.js';
import {
  removeCrossFilter,
  toggleCrossFilters,
  type ActiveCrossFilter,
} from '../model/cross-filter.js';
import {
  DashboardRuntimeProvider,
  type DashboardRuntimeContextValue,
  type DrilldownRequest,
} from '../model/dashboard-runtime.js';
import {
  DASHBOARD_WIDE_OVERRIDE_MIN_PX,
  resolveDashboardContainerMaxWidth,
  resolveDashboardLayoutMode,
  resolveEffectiveWidthMode,
} from '../model/responsive-layout.js';
import { useDashboardEditor } from '../model/use-dashboard-editor.js';
import { useWidthPreference } from '../model/use-width-preference.js';
import { normalizeDashboardTexts } from '../model/widget-metric-text.js';
import { DashboardAdaptiveView } from './dashboard-adaptive-view.js';
import { DashboardDialogs } from './dashboard-dialogs.js';
import { DashboardGrid } from './dashboard-grid.js';
import { DashboardToolbar } from './dashboard-toolbar.js';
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
  /** Контекст исполнения запросов виджетов, drill-down, загрузки медиа и экспорта. */
  runtime: Omit<DashboardRuntimeContextValue, 'customRange' | 'onOpenDrilldown'>;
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
  runtime,
  onSaveDocument,
  onResetDocument,
  onReloadDocument,
  onCopyToMyReports,
  copyPending = false,
  compact = false,
  renderHeader,
  headerSlot,
  toolbarLeftSlot,
}: DashboardCanvasProps) {
  const isMobile = useIsMobile();
  const normalizedDoc = useMemo(() => normalizeDashboardTexts(document), [document]);
  const editor = useDashboardEditor(normalizedDoc, revision);

  const [periodOverride, setPeriodOverride] = useState<DashboardPeriod | null>(null);
  const [customRange, setCustomRange] = useState<DashboardCustomRange | undefined>(
    normalizedDoc.defaults.customRange,
  );
  const [crossFilters, setCrossFilters] = useState<ActiveCrossFilter[]>([]);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetPending, setResetPending] = useState(false);
  const [drilldown, setDrilldown] = useState<DrilldownRequest | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const { containerWidth, widthOverride, setWidthOverride } = useWidthPreference(viewportRef);

  // Сбрасываем локальные фильтры/drill-down при переключении отчёта в дереве.
  const prevResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      editor.cancelEdit();
      setPeriodOverride(null);
      setCustomRange(normalizedDoc.defaults.customRange);
      setCrossFilters([]);
      setDrilldown(null);
    }
  }, [editor, normalizedDoc.defaults.customRange, resetKey]);

  // Автоматический вход в Edit для только что созданного пустого отчёта.
  const autoEnteredRef = useRef<string | null>(null);
  useEffect(() => {
    if (autoEnterEdit && canEdit && !isMobile && autoEnteredRef.current !== resetKey) {
      autoEnteredRef.current = resetKey;
      editor.enterEdit(normalizedDoc);
    }
  }, [autoEnterEdit, canEdit, editor, isMobile, normalizedDoc, resetKey]);

  const activeDoc = editor.isEditing && editor.draft ? editor.draft : normalizedDoc;
  const activeWidgets = getDashboardWidgets(activeDoc);
  const globalPeriod: DashboardPeriod = periodOverride ?? activeDoc.defaults.period ?? '30d';

  const layoutMode = resolveDashboardLayoutMode({
    containerWidth,
    isEditing: editor.isEditing,
  });
  const effectiveWidthMode = resolveEffectiveWidthMode({
    authorMode: activeDoc.layoutSettings.widthMode,
    personalOverride: widthOverride,
    containerWidth,
    isEditing: editor.isEditing,
  });
  const showWidthToggle = editor.isEditing || containerWidth >= DASHBOARD_WIDE_OVERRIDE_MIN_PX;

  const handleWidthModeChange = useCallback(
    (next: DashboardWidthMode) => {
      if (editor.isEditing) {
        editor.setWidthMode(next);
      } else {
        setWidthOverride(next);
      }
    },
    [editor, setWidthOverride],
  );

  const handleToggleCrossFilter = useCallback((next: ActiveCrossFilter, multiSelect: boolean) => {
    setCrossFilters((prev) => toggleCrossFilters(prev, next, multiSelect));
  }, []);

  const handleSave = async () => {
    if (!editor.draft || !onSaveDocument) return;
    setSaving(true);
    try {
      const saved = await onSaveDocument({
        expectedRevision: editor.baseRevision,
        document: editor.draft,
      });
      editor.finishEdit(saved.revision);
      toast.success(ui.home.dashboard.savedToast);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT ||
          error.code === ErrorCode.REPORT_REVISION_CONFLICT)
      ) {
        setConflictOpen(true);
        return;
      }
      toast.error(error instanceof ApiError ? error.message : ui.home.dashboard.saveError);
    } finally {
      setSaving(false);
    }
  };

  const handleResetConfirm = async () => {
    if (!onResetDocument) return;
    setResetPending(true);
    try {
      const reset = await onResetDocument();
      setResetConfirmOpen(false);
      editor.finishEdit(reset.revision);
      toast.success(ui.home.dashboard.resetToast);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : ui.home.dashboard.saveError);
    } finally {
      setResetPending(false);
    }
  };

  const fullRuntime = useMemo<DashboardRuntimeContextValue>(
    () => ({
      ...runtime,
      customRange,
      onOpenDrilldown: runtime.drilldownWidget ? (req) => setDrilldown(req) : undefined,
    }),
    [customRange, runtime],
  );

  const rightPanelOpen = Boolean(
    (editor.isEditing && editor.selectedWidget) || (!editor.isEditing && drilldown),
  );
  const containerMaxWidth = resolveDashboardContainerMaxWidth(effectiveWidthMode, rightPanelOpen);
  const effectiveCanEdit = canEdit && !isMobile && Boolean(onSaveDocument);
  // Чип периода показываем только когда в отчёте есть виджеты, зависящие от периода (не для чистых медиа-витрин).
  const hasPeriodWidgets = activeWidgets.some((w) => 'period' in w);

  const handleEnterEdit = useCallback(() => {
    setCrossFilters([]);
    setDrilldown(null);
    editor.enterEdit();
  }, [editor]);

  const headerNode = renderHeader?.({
    isEditing: !isMobile && editor.isEditing,
    canEdit: effectiveCanEdit,
    canUndo: editor.canUndo,
    canRedo: editor.canRedo,
    saving,
    hasRemoteUpdate: editor.hasRemoteUpdate,
    widthMode: effectiveWidthMode,
    showWidthToggle,
    onWidthModeChange: handleWidthModeChange,
    onEnterEdit: handleEnterEdit,
    onAddWidget: () => setCatalogOpen(true),
    onUndo: editor.undo,
    onRedo: editor.redo,
    onCancel: editor.cancelEdit,
    onSave: () => void handleSave(),
    onExportExcel: runtime.exportXlsx ? () => void runtime.exportXlsx?.() : undefined,
    onPrint: () => window.print(),
  });

  const canvasBody = (
    <div
      ref={viewportRef}
      className={cn('w-full min-w-0', renderHeader && 'min-h-0 flex-1 overflow-y-auto')}
    >
      <div
        className={cn(
          'mx-auto flex w-full flex-col gap-4',
          compact ? 'px-1 pb-4 pt-1' : 'px-4 pb-8 pt-3',
          containerMaxWidth,
        )}
      >
        {headerSlot}

        <DashboardToolbar
          isEditing={!isMobile && editor.isEditing}
          canEdit={effectiveCanEdit}
          hasRemoteUpdate={editor.hasRemoteUpdate}
          canUndo={editor.canUndo}
          canRedo={editor.canRedo}
          saving={saving}
          globalPeriod={globalPeriod}
          customRange={customRange}
          showPeriodFilter={hasPeriodWidgets}
          globalFilters={activeDoc.globalFilters}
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
          crossFilters={crossFilters}
          widthMode={effectiveWidthMode}
          showWidthToggle={showWidthToggle}
          onWidthModeChange={handleWidthModeChange}
          onPeriodChange={setPeriodOverride}
          onCustomRangeChange={setCustomRange}
          onRemoveFilter={(dim) => setCrossFilters((prev) => removeCrossFilter(prev, dim))}
          onClearAllFilters={() => setCrossFilters([])}
          onEnterEdit={handleEnterEdit}
          onAddWidget={() => setCatalogOpen(true)}
          onUndo={editor.undo}
          onRedo={editor.redo}
          onReset={onResetDocument ? () => setResetConfirmOpen(true) : undefined}
          onCancel={editor.cancelEdit}
          onSave={() => void handleSave()}
          onCopyToMyReports={onCopyToMyReports}
          copyPending={copyPending}
          onExportExcel={runtime.exportXlsx ? () => void runtime.exportXlsx?.() : undefined}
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
              {editor.isEditing ? (
                <Button type="button" size="sm" onClick={() => setCatalogOpen(true)}>
                  <Plus className="mr-1.5 size-4" />
                  {ui.home.dashboard.addWidget}
                </Button>
              ) : null}
            </div>
          ) : layoutMode === 'compact' || layoutMode === 'stack' ? (
            <DashboardAdaptiveView
              mode={layoutMode}
              widgets={activeWidgets}
              globalPeriod={globalPeriod}
              crossFilters={crossFilters}
              onToggleCrossFilter={handleToggleCrossFilter}
            />
          ) : (
            <DashboardGrid
              widgets={activeWidgets}
              globalPeriod={globalPeriod}
              isEditing={editor.isEditing}
              selectedId={editor.selectedId}
              crossFilters={editor.isEditing ? [] : crossFilters}
              onToggleCrossFilter={handleToggleCrossFilter}
              onLayoutChange={editor.applyLayout}
              onSelect={editor.setSelectedId}
              onDuplicate={editor.duplicateWidget}
              onRemove={editor.removeWidget}
            />
          )}

          <WidgetInspectorPanel
            widget={editor.isEditing ? editor.selectedWidget : null}
            sources={runtime.sources}
            builderSchema={runtime.builderSchema}
            onChange={(next) => editor.updateWidget(next.id, next)}
            onResizePreset={editor.resizePreset}
            onMoveStep={editor.moveStep}
            onClose={() => editor.setSelectedId(null)}
          />

          <WidgetDrilldownDrawer
            request={editor.isEditing ? null : drilldown}
            onClose={() => setDrilldown(null)}
          />
        </div>

        <WidgetCatalogDialog
          open={catalogOpen}
          onOpenChange={setCatalogOpen}
          onPick={editor.addWidget}
          allowCompanyWidgets={runtime.allowCompanyWidgets ?? true}
        />

        <DashboardDialogs
          resetOpen={resetConfirmOpen}
          onResetOpenChange={setResetConfirmOpen}
          resetPending={resetPending}
          onResetConfirm={() => void handleResetConfirm()}
          conflictOpen={conflictOpen}
          onConflictOpenChange={setConflictOpen}
          onConflictReload={() => {
            setConflictOpen(false);
            editor.cancelEdit();
            onReloadDocument?.();
          }}
        />
      </div>
    </div>
  );

  return (
    <DashboardRuntimeProvider value={fullRuntime}>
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
