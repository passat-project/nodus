import { useState } from 'react';
import { Pencil, Plus, Redo2, RotateCcw, Save, Undo2, X } from 'lucide-react';
import { toast } from 'sonner';
import { ErrorCode, Permission, ui, type DashboardPeriod } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { NodeChip } from '@nodus/ui/components/node-chip';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import {
  useHomeDashboard,
  useHomeSources,
  useResetHomeDashboard,
  useSaveHomeDashboard,
} from '../api/home-dashboard-api.js';
import { DashboardGrid } from '../components/dashboard-grid.js';
import { WidgetCatalogDialog } from '../components/widget-catalog-dialog.js';
import { WidgetInspectorPanel } from '../components/widget-inspector-panel.js';
import { useDashboardEditor } from '../model/use-dashboard-editor.js';

const PERIOD_OPTIONS: readonly { value: DashboardPeriod; label: string }[] = [
  { value: '7d', label: ui.home.dashboard.periods['7d'] },
  { value: '30d', label: ui.home.dashboard.periods['30d'] },
  { value: '90d', label: ui.home.dashboard.periods['90d'] },
  { value: '365d', label: ui.home.dashboard.periods['365d'] },
];

/**
 * Корпоративный сайт-дашборд и BI-конструктор Главной (`/home`, #1201,
 * эпик #40, ADR-0058):
 * - View-режим для всех: чистое полотно, переключение глобального периода,
 *   интерактивные графики и корпоративные блоки;
 * - Edit-режим для держателей `Permission.HOME_MANAGE`: карандаш «Настроить»,
 *   12-колоночная сетка, каталог добавления, правый инспектор, Undo/Redo,
 *   сохранение с проверкой ревизии (`409` → диалог обновления) и сброс.
 */
export function HomeDashboardPage() {
  const permissions = useAuthStore((s) => s.user?.permissions ?? []);
  const canEdit = permissions.includes(Permission.HOME_MANAGE);

  const dashboardQuery = useHomeDashboard();
  const serverData = dashboardQuery.data;
  const serverDoc = serverData?.document;
  const serverRevision = serverData?.revision ?? 0;

  const editor = useDashboardEditor(serverDoc, serverRevision);
  const sourcesQuery = useHomeSources(editor.isEditing);
  const saveMutation = useSaveHomeDashboard();
  const resetMutation = useResetHomeDashboard();

  const [periodOverride, setPeriodOverride] = useState<DashboardPeriod | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);

  const activeDoc = editor.isEditing && editor.draft ? editor.draft : serverDoc;
  const globalPeriod: DashboardPeriod = periodOverride ?? activeDoc?.defaults.period ?? '30d';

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

  if (dashboardQuery.isPending) {
    return (
      <div className="mx-auto w-full max-w-[1600px] space-y-4 p-4">
        <div className="h-9 w-72 animate-pulse rounded-lg bg-muted" />
        <div className="grid grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="node-panel h-28 animate-pulse bg-muted/50" />
          ))}
        </div>
        <div className="grid grid-cols-12 gap-4">
          <div className="node-panel col-span-8 h-72 animate-pulse bg-muted/50" />
          <div className="node-panel col-span-4 h-72 animate-pulse bg-muted/50" />
        </div>
      </div>
    );
  }

  if (dashboardQuery.isError || !activeDoc) {
    return (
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
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 px-4 pb-8 pt-2">
      {/* Верхняя полоса управления: View (период + карандаш) или Edit-тулбар */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {editor.isEditing ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <NodeChip tone="active">{ui.home.dashboard.editBanner}</NodeChip>
              {editor.hasRemoteUpdate ? (
                <NodeChip tone="warning">{ui.home.dashboard.remoteUpdatedNotice}</NodeChip>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCatalogOpen(true)}
              >
                <Plus className="mr-1.5 size-4" />
                {ui.home.dashboard.addWidget}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={!editor.canUndo}
                title={ui.home.dashboard.undo}
                aria-label={ui.home.dashboard.undo}
                onClick={editor.undo}
              >
                <Undo2 className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={!editor.canRedo}
                title={ui.home.dashboard.redo}
                aria-label={ui.home.dashboard.redo}
                onClick={editor.redo}
              >
                <Redo2 className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setResetConfirmOpen(true)}
              >
                <RotateCcw className="mr-1.5 size-3.5" />
                {ui.home.dashboard.reset}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={editor.cancelEdit}>
                <X className="mr-1.5 size-4" />
                {ui.home.dashboard.cancel}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={saveMutation.isPending}
                onClick={() => void handleSave()}
              >
                <Save className="mr-1.5 size-4" />
                {saveMutation.isPending ? ui.home.dashboard.saving : ui.home.dashboard.save}
              </Button>
            </div>
          </>
        ) : (
          <>
            <SegmentedControl
              value={globalPeriod}
              options={PERIOD_OPTIONS}
              onChange={setPeriodOverride}
              ariaLabel={ui.home.dashboard.inspector.fieldPeriod}
              activeClassName={SEGMENTED_ACTIVE_TONAL}
              layout="grid"
              size="sm"
            />
            {canEdit ? (
              <Button type="button" variant="ghost" size="sm" onClick={editor.enterEdit}>
                <Pencil className="mr-1.5 size-3.5" />
                {ui.home.dashboard.editButton}
              </Button>
            ) : null}
          </>
        )}
      </div>

      {/* Рабочая зона: 12-колоночная сетка + выдвижной инспектор */}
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
        ) : (
          <DashboardGrid
            widgets={activeDoc.widgets}
            globalPeriod={globalPeriod}
            isEditing={editor.isEditing}
            selectedId={editor.selectedId}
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

      {/* Каталог добавления виджетов */}
      <WidgetCatalogDialog
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        onPick={editor.addWidget}
      />

      {/* Подтверждение сброса к системному пресету */}
      <Dialog open={resetConfirmOpen} onOpenChange={setResetConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{ui.home.dashboard.resetConfirmTitle}</DialogTitle>
            <DialogDescription>{ui.home.dashboard.resetConfirmBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setResetConfirmOpen(false)}>
              {ui.home.dashboard.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={resetMutation.isPending}
              onClick={() => void handleResetConfirm()}
            >
              {ui.home.dashboard.resetConfirmAction}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Конфликт ревизии 409 при параллельном сохранении */}
      <Dialog open={conflictOpen} onOpenChange={setConflictOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{ui.home.dashboard.conflictTitle}</DialogTitle>
            <DialogDescription>{ui.home.dashboard.conflictBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConflictOpen(false)}>
              {ui.home.dashboard.cancel}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setConflictOpen(false);
                editor.cancelEdit();
                void dashboardQuery.refetch();
              }}
            >
              {ui.home.dashboard.conflictReload}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
