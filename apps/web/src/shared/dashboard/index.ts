/**
 * Общий BI-движок полотна дашбордов и отчётов Nodus (#1201, #1466, ADR-0058).
 * Переиспользуется Главной (`/home`), разделом «Отчёты» (`/reports/*`) и вкладками Проектов.
 */
export { DashboardCanvas, type DashboardCanvasProps } from './components/dashboard-canvas.js';
export { DashboardAdaptiveView } from './components/dashboard-adaptive-view.js';
export { DashboardDialogs } from './components/dashboard-dialogs.js';
export { DashboardGrid } from './components/dashboard-grid.js';
export { DashboardToolbar } from './components/dashboard-toolbar.js';
export { WidgetCatalogDialog } from './components/widget-catalog-dialog.js';
export { WidgetDrilldownDrawer } from './components/widget-drilldown-drawer.js';
export { WidgetInspectorPanel } from './components/widget-inspector-panel.js';

export {
  findActiveFilterValue,
  getBuilderGroupFilterDimension,
  getMetricFilterDimension,
  removeCrossFilter,
  resolveWidgetFilters,
  toggleCrossFilters,
  type ActiveCrossFilter,
} from './model/cross-filter.js';
export {
  buildWidgetQuery,
  canonicalWidgetQueryKey,
  DashboardRuntimeProvider,
  useDashboardRuntime,
  useDashboardWidgetQuery,
  type DashboardRuntimeContextValue,
  type DrilldownRequest,
} from './model/dashboard-runtime.js';
export {
  createWidgetTemplate,
  mergeGridLayouts,
  nextFreeY,
  SIZE_PRESET_WIDTHS,
  type WidgetSizePreset,
} from './model/dashboard-editor-templates.js';
export {
  computeDragLayoutFromOrigin,
  moveItemWithSwap,
  snapCellWithHysteresis,
} from './model/grid-drag-step.js';
export {
  compactVertical,
  computeGridRows,
  getWidgetMinSize,
  GRID_COLS,
  layoutsEqual,
  rectsOverlap,
  resizeItem,
  type GridRect,
} from './model/grid-layout-engine.js';
export {
  buildCompactWidgets,
  DASHBOARD_COMPACT_MAX_PX,
  DASHBOARD_STACK_MAX_PX,
  DASHBOARD_WIDE_OVERRIDE_MIN_PX,
  groupWidgetsIntoBands,
  resolveDashboardContainerMaxWidth,
  resolveDashboardLayoutMode,
  resolveEffectiveWidthMode,
  sortWidgetsReadingOrder,
  type DashboardLayoutMode,
} from './model/responsive-layout.js';
export { clearAllDashboardDrafts, clearDashboardDraft } from './model/dashboard-editor-draft.js';
export { useDashboardEditor } from './model/use-dashboard-editor.js';
export { openDashboardEntityCard, useSignedMediaUrls } from './model/use-signed-media-urls.js';
export { useWidthPreference } from './model/use-width-preference.js';
export {
  isBiWidget,
  metricSubtitle,
  metricTitle,
  normalizeDashboardTexts,
  subtitleAfterMetricChange,
  titleAfterMetricChange,
} from './model/widget-metric-text.js';
export { buildChartOption, type BuildChartOptionParams } from './widgets/chart-options.js';
export { buildDailyDateStamp, MediaWidget, resolveMediaItemSrc } from './widgets/media-widget.js';
export { WIDGET_ICON_MAP, chartToneVar } from './widgets/widget-icons.js';
