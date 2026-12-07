import { useCallback, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { ErrorCode, Permission, ui, type DashboardPeriod } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import {
  useHomeDashboard,
  useHomeSources,
  useResetHomeDashboard,
  useSaveHomeDashboard,
} from '../api/home-dashboard-api.js';
import { DashboardAdaptiveView } from '../components/dashboard-adaptive-view.js';
import { DashboardDialogs } from '../components/dashboard-dialogs.js';
import { DashboardGrid } from '../components/dashboard-grid.js';
import { DashboardToolbar } from '../components/dashboard-toolbar.js';
import { WidgetCatalogDialog } from '../components/widget-catalog-dialog.js';
import { WidgetInspectorPanel } from '../components/widget-inspector-panel.js';
import {
  removeCrossFilter,
  toggleCrossFilters,
  type ActiveCrossFilter,
} from '../model/cross-filter.js';
import {
  DASHBOARD_DUAL_MIN_PX,
  resolveDashboardLayoutMode,
  splitWidgetsIntoDualColumns,
} from '../model/responsive-layout.js';
import { useDashboardEditor } from '../model/use-dashboard-editor.js';
import { normalizeDashboardTexts } from '../model/widget-metric-text.js';
import { useWideLayoutPreference } from '../model/use-wide-layout-preference.js';

/**
 * Корпоративный сайт-дашборд и BI-конструктор Главной (`/home`, #1201,
 * эпик #40, ADR-0058):
 * - View-режим для всех: чистое полотно, переключение глобального периода,
 *   интерактивные графики ECharts с Power BI кросс-фильтрацией (`Ctrl + клик`);
 * - Edit-режим для держателей `Permission.HOME_MANAGE`: карандаш «Настроить»,
 *   12-колоночная сетка со swap и FLIP-анимацией, каталог, правый инспектор,
 *   Undo/Redo, сохранение с проверкой ревизии (`409` → диалог обновления) и сброс.
 */
export function HomeDashboardPage() {
  // Возвращаем примитив из селектора без создания нового массива `[]` (PERF-07).
  const canEdit =
    useAuthStore((s) => s.user?.permissions)?.includes(Permission.HOME_MANAGE) ?? false;

  const dashboardQuery = useHomeDashboard();
  const serverData = dashboardQuery.data;
  // Сохранённые раскладки могли остаться со старым заголовком после смены
  // показателя (#1231): чиним известные тексты показателей при чтении.
  const serverDoc = useMemo(
    () => (serverData ? normalizeDashboardTexts(serverData.document) : undefined),
    [serverData],
  );
  const serverRevision = serverData?.revision ?? 0;

  const editor = useDashboardEditor(serverDoc, serverRevision);
  const sourcesQuery = useHomeSources(editor.isEditing);
  const saveMutation = useSaveHomeDashboard();
  const resetMutation = useResetHomeDashboard();

  const [periodOverride, setPeriodOverride] = useState<DashboardPeriod | null>(null);
  const [crossFilters, setCrossFilters] = useState<ActiveCrossFilter[]>([]);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);

  // Измеряем реальную ширину мягкой рамы для клиентского адаптива (1 / 12 / 2×12 колонок).
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const { containerWidth, widePreference, setWidePreference } =
    useWideLayoutPreference(viewportRef);

  const handleToggleCrossFilter = useCallback((next: ActiveCrossFilter, multiSelect: boolean) => {
    setCrossFilters((prev) => toggleCrossFilters(prev, next, multiSelect));
  }, []);

  const activeDoc = editor.isEditing && editor.draft ? editor.draft : serverDoc;
  const globalPeriod: DashboardPeriod = periodOverride ?? activeDoc?.defaults.period ?? '30d';

  const dualLayout = useMemo(
    () => (activeDoc ? splitWidgetsIntoDualColumns(activeDoc.widgets) : null),
    [activeDoc],
  );
  const canUseDual = containerWidth >= DASHBOARD_DUAL_MIN_PX && dualLayout !== null;
  const layoutMode = resolveDashboardLayoutMode({
    containerWidth,
    isEditing: editor.isEditing,
    canSplitDual: dualLayout !== null,
    widePreference,
  });

  const handleSave = async () => {
    if (!editor.draft) return;
    try {
      const saved = await saveMutation.mutateAsync({
        expectedRevision: editor.baseRevision,
        document: editor.draft,
      });
      editor.finishEdit(saved.revision);
      toast.success(ui.home.dashboard.savedToast);
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT) {
        setConflictOpen(true);
        return;
      }
      toast.error(error instanceof ApiError ? error.message : ui.home.dashboard.saveError);
    }
  };

  const handleResetConfirm = async () => {
    try {
      const reset = await resetMutation.mutateAsync();
      setResetConfirmOpen(false);
      editor.finishEdit(reset.revision);
      toast.success(ui.home.dashboard.resetToast);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : ui.home.dashboard.saveError);
    }
  };

  const isMobile = useIsMobile();
  if (dashboardQuery.isPending) {
    return (
      <div ref={viewportRef} className="w-full min-w-0">
        <div className="mx-auto w-full max-w-[1960px] space-y-4 px-4 pb-8 pt-2">
          <div className="h-9 w-72 max-w-full animate-pulse rounded-lg bg-muted" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="node-panel h-28 animate-pulse bg-muted/50" />
            ))}
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <div className="node-panel h-72 animate-pulse bg-muted/50 md:col-span-8" />
            <div className="node-panel h-72 animate-pulse bg-muted/50 md:col-span-4" />
          </div>
        </div>
      </div>
    );
  }

  if (dashboardQuery.isError || !activeDoc) {
    return (
      <div ref={viewportRef} className="w-full min-w-0">
        <div className="mx-auto flex w-full max-w-xl flex-col items-start gap-3 p-6">
          <p className="text-sm text-muted-foreground">{ui.home.dashboard.loadingError}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void dashboardQuery.refetch()}
          >
            {ui.home.dashboard.retry}
          </Button>
        </div>
      </div>
    );
  }

  // На ультрашироких экранах 2 крыла занимают всю ширину рамы (до 3200px);
  // в Edit-режиме с инспектором даём дополнительное место под правую панель, чтобы не сжимать сетку.
  const containerMaxWidth =
    layoutMode === 'dual'
      ? 'max-w-[3200px]'
      : editor.isEditing && editor.selectedWidget
        ? 'max-w-[2280px]'
        : 'max-w-[1960px]';

  return (
    <div ref={viewportRef} className="w-full min-w-0">
      <div className={cn('mx-auto flex w-full flex-col gap-4 px-4 pb-8 pt-2', containerMaxWidth)}>
        <DashboardToolbar
          isEditing={!isMobile && editor.isEditing}
          canEdit={canEdit && !isMobile}
          hasRemoteUpdate={editor.hasRemoteUpdate}
          canUndo={editor.canUndo}
          canRedo={editor.canRedo}
          saving={saveMutation.isPending}
          globalPeriod={globalPeriod}
          crossFilters={crossFilters}
          showWideToggle={!editor.isEditing && canUseDual}
          widePreference={widePreference}
          onWidePreferenceChange={setWidePreference}
          onPeriodChange={setPeriodOverride}
          onRemoveFilter={(dim) => setCrossFilters((prev) => removeCrossFilter(prev, dim))}
          onClearAllFilters={() => setCrossFilters([])}
          onEnterEdit={() => {
            setCrossFilters([]);
            editor.enterEdit();
          }}
          onAddWidget={() => setCatalogOpen(true)}
          onUndo={editor.undo}
          onRedo={editor.redo}
          onReset={() => setResetConfirmOpen(true)}
          onCancel={editor.cancelEdit}
          onSave={() => void handleSave()}
        />

        {/* Рабочая зона: адаптивное полотно (1 / 12 / 2×12 колонок) + выдвижной инспектор */}
        <div className="flex min-w-0 items-start gap-4">
          {activeDoc.widgets.length === 0 ? (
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
          ) : layoutMode === 'dual' || layoutMode === 'compact' || layoutMode === 'stack' ? (
            <DashboardAdaptiveView
              mode={layoutMode}
              widgets={activeDoc.widgets}
              dualLayout={dualLayout}
              globalPeriod={globalPeriod}
              crossFilters={crossFilters}
              onToggleCrossFilter={handleToggleCrossFilter}
            />
          ) : (
            <DashboardGrid
              widgets={activeDoc.widgets}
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
            sources={sourcesQuery.data}
            onChange={(next) => editor.updateWidget(next.id, next)}
            onResizePreset={editor.resizePreset}
            onMoveStep={editor.moveStep}
            onClose={() => editor.setSelectedId(null)}
          />
        </div>

        <WidgetCatalogDialog
          open={catalogOpen}
          onOpenChange={setCatalogOpen}
          onPick={editor.addWidget}
        />

        <DashboardDialogs
          resetOpen={resetConfirmOpen}
          onResetOpenChange={setResetConfirmOpen}
          resetPending={resetMutation.isPending}
          onResetConfirm={() => void handleResetConfirm()}
          conflictOpen={conflictOpen}
          onConflictOpenChange={setConflictOpen}
          onConflictReload={() => {
            setConflictOpen(false);
            editor.cancelEdit();
            void dashboardQuery.refetch();
          }}
        />
      </div>
    </div>
  );
}
