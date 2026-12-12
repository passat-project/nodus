import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

import { ApiError } from '../../api-client.js';
import { useIsMobile } from '../../lib/use-mobile.js';
import { toggleCrossFilters, type ActiveCrossFilter } from '../model/cross-filter.js';
import type { DashboardRuntimeContextValue, DrilldownRequest } from '../model/dashboard-runtime.js';
import {
  DASHBOARD_WIDE_OVERRIDE_MIN_PX,
  resolveDashboardContainerMaxWidth,
  resolveDashboardLayoutMode,
  resolveEffectiveWidthMode,
} from '../model/responsive-layout.js';
import { useDashboardEditor } from '../model/use-dashboard-editor.js';
import { useWidthPreference } from '../model/use-width-preference.js';
import { normalizeDashboardTexts } from '../model/widget-metric-text.js';
import type { DashboardHeaderActions } from './dashboard-canvas.js';

interface UseDashboardCanvasStateParams {
  resetKey: string;
  document: DashboardDocument;
  revision: number;
  canEdit: boolean;
  autoEnterEdit: boolean;
  runtime: Omit<DashboardRuntimeContextValue, 'customRange' | 'onOpenDrilldown'>;
  onSaveDocument?: (params: {
    expectedRevision: number;
    document: DashboardDocumentV2;
  }) => Promise<{ revision: number }>;
  onResetDocument?: () => Promise<{ revision: number }>;
}

/**
 * Управляет состоянием BI-полотна: режимом редактирования, фильтрами периода,
 * кросс-фильтрами, шириной контейнера, сохранением ревизий и обработкой конфликтов.
 */
export function useDashboardCanvasState({
  resetKey,
  document,
  revision,
  canEdit,
  autoEnterEdit,
  runtime,
  onSaveDocument,
  onResetDocument,
}: UseDashboardCanvasStateParams) {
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

  // Сбрасываем локальные фильтры и drill-down при переключении отчёта в дереве.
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

  const headerActions: DashboardHeaderActions = {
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
  };

  return {
    isMobile,
    editor,
    activeDoc,
    activeWidgets,
    globalPeriod,
    customRange,
    setCustomRange,
    setPeriodOverride,
    crossFilters,
    setCrossFilters,
    catalogOpen,
    setCatalogOpen,
    resetConfirmOpen,
    setResetConfirmOpen,
    conflictOpen,
    setConflictOpen,
    saving,
    resetPending,
    drilldown,
    setDrilldown,
    viewportRef,
    layoutMode,
    effectiveWidthMode,
    showWidthToggle,
    handleWidthModeChange,
    handleToggleCrossFilter,
    handleSave,
    handleResetConfirm,
    fullRuntime,
    containerMaxWidth,
    effectiveCanEdit,
    hasPeriodWidgets,
    handleEnterEdit,
    headerActions,
  };
}
