import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  ErrorCode,
  getDashboardWidgets,
  ui,
  type DashboardCrossFilters,
  type DashboardCustomRange,
  type DashboardDocument,
  type DashboardDocumentV2,
  type DashboardGlobalFilterConfig,
  type DashboardPeriod,
  type DashboardWidthMode,
} from '@nodus/contracts';

import { ApiError } from '../../api-client.js';
import { useIsMobile } from '../../lib/use-mobile.js';
import { toggleCrossFilters, type ActiveCrossFilter } from '../model/cross-filter.js';
import { loadDashboardDraft } from '../model/dashboard-editor-draft.js';
import type { DashboardRuntimeContextValue, DrilldownRequest } from '../model/dashboard-runtime.js';
import {
  DASHBOARD_WIDE_OVERRIDE_MIN_PX,
  resolveDashboardContainerMaxWidth,
  resolveDashboardLayoutMode,
  resolveEffectiveWidthMode,
} from '../model/responsive-layout.js';
import { useDashboardEditor } from '../model/use-dashboard-editor.js';
import { useDashboardLiveSync } from '../model/use-dashboard-live-sync.js';
import { useWidthPreference } from '../model/use-width-preference.js';
import { normalizeDashboardTexts } from '../model/widget-metric-text.js';
import type { DashboardHeaderActions } from './dashboard-canvas.js';

interface UseDashboardCanvasStateParams {
  resetKey: string;
  document: DashboardDocument;
  revision: number;
  canEdit: boolean;
  autoEnterEdit: boolean;
  toastContext?: 'home' | 'report';
  runtime: Omit<
    DashboardRuntimeContextValue,
    'customRange' | 'globalFilterValues' | 'onOpenDrilldown'
  >;
  onSaveDocument?: (params: {
    expectedRevision: number;
    document: DashboardDocumentV2;
  }) => Promise<{ revision: number }>;
  onResetDocument?: () => Promise<{ revision: number }>;
}

/**
 * Управляет состоянием BI-полотна: режимом редактирования, фильтрами периода,
 * глобальными фильтрами шапки, кросс-фильтрами, шириной контейнера и сохранением ревизий.
 */
export function useDashboardCanvasState({
  resetKey,
  document,
  revision,
  canEdit,
  autoEnterEdit,
  toastContext = 'report',
  runtime,
  onSaveDocument,
  onResetDocument,
}: UseDashboardCanvasStateParams) {
  const isMobile = useIsMobile();
  const effectiveCanEdit = canEdit && !isMobile && Boolean(onSaveDocument);
  const normalizedDoc = useMemo(() => normalizeDashboardTexts(document), [document]);
  const editor = useDashboardEditor(resetKey, normalizedDoc, revision, effectiveCanEdit);
  const isEditing = effectiveCanEdit && editor.isEditing;

  const [periodOverride, setPeriodOverride] = useState<DashboardPeriod | null>(null);
  const [customRange, setCustomRange] = useState<DashboardCustomRange | undefined>(
    normalizedDoc.defaults.customRange,
  );
  const [globalFilterValues, setGlobalFilterValues] = useState<DashboardCrossFilters>({});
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
  // Состояние редактора и черновики переключает сам persistence-хук (#1538) без удаления чужого черновика.
  const prevResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      setPeriodOverride(null);
      setCustomRange(normalizedDoc.defaults.customRange);
      setGlobalFilterValues({});
      setCrossFilters([]);
      setDrilldown(null);
    }
  }, [normalizedDoc.defaults.customRange, resetKey]);

  // Автоматический вход в Edit для только что созданного пустого отчёта.
  const autoEnteredRef = useRef<string | null>(null);
  useEffect(() => {
    if (autoEnterEdit && effectiveCanEdit && autoEnteredRef.current !== resetKey) {
      autoEnteredRef.current = resetKey;
      // #1538: если под этим полотном есть черновик — persistence-хук уже
      // восстановил правку; авто-вход с серверным документом затёр бы её.
      if (!loadDashboardDraft(resetKey)) editor.enterEdit(normalizedDoc);
    }
  }, [autoEnterEdit, editor, effectiveCanEdit, normalizedDoc, resetKey]);

  const activeDoc = isEditing && editor.draft ? editor.draft : normalizedDoc;
  const activeWidgets = getDashboardWidgets(activeDoc);
  const globalPeriod: DashboardPeriod = periodOverride ?? activeDoc.defaults.period ?? '30d';

  const layoutMode = resolveDashboardLayoutMode({
    containerWidth,
    isEditing,
  });
  const effectiveWidthMode = resolveEffectiveWidthMode({
    authorMode: activeDoc.layoutSettings.widthMode,
    personalOverride: widthOverride,
    containerWidth,
    isEditing,
  });
  const showWidthToggle = isEditing || containerWidth >= DASHBOARD_WIDE_OVERRIDE_MIN_PX;

  const handleWidthModeChange = useCallback(
    (next: DashboardWidthMode) => {
      if (isEditing) {
        editor.setWidthMode(next);
      } else {
        setWidthOverride(next);
      }
    },
    [editor, isEditing, setWidthOverride],
  );

  const handleGlobalFilterChange = useCallback(
    (dimension: DashboardGlobalFilterConfig['dimension'], value: string | undefined) => {
      setGlobalFilterValues((prev) => {
        const next: Record<string, unknown> = { ...prev };
        if (value === undefined) {
          delete next[dimension];
        } else {
          next[dimension] = value;
        }
        return next as DashboardCrossFilters;
      });
    },
    [],
  );

  const handleToggleCrossFilter = useCallback((next: ActiveCrossFilter, multiSelect: boolean) => {
    setCrossFilters((prev) => toggleCrossFilters(prev, next, multiSelect));
  }, []);

  const savedToastText =
    toastContext === 'home' ? ui.home.dashboard.savedToast : ui.reports.labels.savedToast;
  const saveErrorText =
    toastContext === 'home' ? ui.home.dashboard.saveError : ui.reports.labels.saveErrorToast;

  const handleSave = async () => {
    if (!editor.draft || !onSaveDocument) return;
    setSaving(true);
    try {
      const saved = await onSaveDocument({
        expectedRevision: editor.baseRevision,
        document: editor.draft,
      });
      editor.finishEdit(saved.revision);
      toast.success(savedToastText);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT ||
          error.code === ErrorCode.REPORT_REVISION_CONFLICT)
      ) {
        setConflictOpen(true);
        return;
      }
      toast.error(error instanceof ApiError ? error.message : saveErrorText);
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
      toast.error(error instanceof ApiError ? error.message : saveErrorText);
    } finally {
      setResetPending(false);
    }
  };

  const mergedExportFilters = useMemo<DashboardCrossFilters | undefined>(() => {
    const merged: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(globalFilterValues)) {
      if (val !== undefined && val !== '') merged[key] = val;
    }
    for (const filter of crossFilters) {
      if (filter.dimension !== 'customField') merged[filter.dimension] = filter.value;
    }
    return Object.keys(merged).length > 0 ? (merged as DashboardCrossFilters) : undefined;
  }, [crossFilters, globalFilterValues]);

  const fullRuntime = useMemo<DashboardRuntimeContextValue>(
    () => ({
      ...runtime,
      customRange,
      globalFilterValues,
      onOpenDrilldown: runtime.drilldownWidget ? (req) => setDrilldown(req) : undefined,
    }),
    [customRange, globalFilterValues, runtime],
  );

  // Единый срез полотна при смене фильтров/периода и фоновая свежесть живых трудозатрат (#2065).
  useDashboardLiveSync({
    resetKey,
    queryPrefix: runtime.queryPrefix,
    scopeContext: runtime.scopeContext,
    widgets: activeWidgets,
    isEditing,
    queriesEnabled: runtime.queriesEnabled,
    globalPeriod,
    customRange,
    globalFilterValues,
    crossFilters,
  });

  const rightPanelOpen = Boolean((isEditing && editor.selectedWidget) || (!isEditing && drilldown));
  const containerMaxWidth = resolveDashboardContainerMaxWidth(effectiveWidthMode, rightPanelOpen);
  // Чип периода показываем только когда в отчёте есть виджеты, зависящие от периода (не для чистых медиа-витрин).
  const hasPeriodWidgets = activeWidgets.some((w) => 'period' in w);

  const handleEnterEdit = useCallback(() => {
    if (!effectiveCanEdit) return;
    setCrossFilters([]);
    setDrilldown(null);
    editor.enterEdit();
  }, [editor, effectiveCanEdit]);

  const headerActions: DashboardHeaderActions = {
    isEditing,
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
    onExportExcel: runtime.exportXlsx
      ? () =>
          void runtime.exportXlsx?.({
            period: globalPeriod,
            customRange: globalPeriod === 'custom' ? customRange : undefined,
            filters: mergedExportFilters,
          })
      : undefined,
    onPrint: () => window.print(),
  };

  return {
    isMobile,
    isEditing,
    editor,
    activeDoc,
    activeWidgets,
    globalPeriod,
    customRange,
    setCustomRange,
    setPeriodOverride,
    globalFilterValues,
    handleGlobalFilterChange,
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
