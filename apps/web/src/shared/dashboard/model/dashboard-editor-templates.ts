import {
  DASHBOARD_METRIC_CATALOG,
  getDashboardWidgets,
  ui,
  withDashboardWidgets,
  type DashboardDocument,
  type DashboardDocumentV2,
  type DashboardWidget,
  type DashboardWidgetKind,
  type WidgetLayout,
} from '@nodus/contracts';

/** Пресеты ширины виджета на 12-колоночной сетке (быстрый ресайз и WCAG 2.5.7). */
export type WidgetSizePreset = 'sm' | 'md' | 'lg' | 'xl' | 'full';

/** Соответствие пресетов размера ширине в колонках 12-колоночной сетки. */
export const SIZE_PRESET_WIDTHS: Record<WidgetSizePreset, number> = {
  sm: 3,
  md: 4,
  lg: 6,
  xl: 8,
  full: 12,
};

/** Нижняя координата сетки для аккуратной вставки нового виджета без наложения. */
export function nextFreeY(widgets: readonly DashboardWidget[]): number {
  let maxBottom = 0;
  for (const w of widgets) {
    const bottom = w.layout.y + w.layout.h;
    if (bottom > maxBottom) maxBottom = bottom;
  }
  return maxBottom;
}

/** Создаёт новый виджет выбранного типа со строками из i18n (`ui.home.dashboard.templates`, I15). */
export function createWidgetTemplate(
  kind: DashboardWidgetKind,
  existing: readonly DashboardWidget[],
  explicitId?: string,
): DashboardWidget {
  const id = explicitId ?? `w-${kind}-${crypto.randomUUID().slice(0, 8)}`;
  const y = nextFreeY(existing);
  const t = ui.home.dashboard.templates;
  switch (kind) {
    case 'kpi':
      return {
        id,
        kind: 'kpi',
        title: t.kpi.title,
        subtitle: t.kpi.subtitle,
        layout: { x: 0, y, w: 3, h: 3 },
        dataMode: 'preset',
        source: 'tasks',
        metric: 'tasks_active',
        period: 'inherit',
        tone: 'chart-1',
        icon: 'tasks',
        linkTo: '/tasks',
        showSparkline: true,
      };
    case 'chart': {
      const def = DASHBOARD_METRIC_CATALOG.find((m) => m.metric === 'tasks_completed_trend');
      return {
        id,
        kind: 'chart',
        title: t.chart.title,
        subtitle: t.chart.subtitle,
        layout: { x: 0, y, w: 6, h: 7 },
        dataMode: 'preset',
        source: def?.source ?? 'tasks',
        metric: def?.metric ?? 'tasks_completed_trend',
        chartType: def?.defaultChartType ?? 'area',
        period: 'inherit',
        tone: 'chart-2',
        showLegend: false,
      };
    }
    case 'leaderboard':
      return {
        id,
        kind: 'leaderboard',
        title: t.leaderboard.title,
        subtitle: t.leaderboard.subtitle,
        layout: { x: 0, y, w: 6, h: 7 },
        dataMode: 'preset',
        source: 'tasks',
        metric: 'labor_by_user',
        period: 'inherit',
        limit: 6,
        tone: 'chart-3',
      };
    case 'pivot':
      return {
        id,
        kind: 'pivot',
        title: t.pivot.title,
        subtitle: t.pivot.subtitle,
        layout: { x: 0, y, w: 8, h: 7 },
        builderQuery: {
          entity: 'tasks',
          measures: [{ fn: 'count', label: ui.reports.labels.chartTasksLabel }],
          groupBy: { field: 'creatorDepartment' },
          seriesBy: { field: 'status' },
          where: [],
          sortBy: 'value_desc',
          limit: 12,
        },
        period: 'inherit',
        tone: 'chart-1',
        showTotals: true,
        heatmapCells: true,
      };
    case 'table':
      return {
        id,
        kind: 'table',
        title: t.table.title,
        subtitle: t.table.subtitle,
        layout: { x: 0, y, w: 6, h: 7 },
        builderQuery: {
          entity: 'tasks',
          measures: [{ fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
          columns: ['title', 'status', 'assignee', 'deadline'],
        },
        period: 'inherit',
        limit: 10,
      };
    case 'markdown':
      return {
        id,
        kind: 'markdown',
        title: t.markdown.title,
        subtitle: t.markdown.subtitle,
        layout: { x: 0, y, w: 12, h: 3 },
        body: t.markdown.body,
        variant: 'note',
      };
    case 'media':
      return {
        id,
        kind: 'media',
        title: t.media.title,
        subtitle: t.media.subtitle,
        layout: { x: 0, y, w: 6, h: 7 },
        displayMode: 'single',
        fit: 'cover',
        autoPlaySeconds: 0,
        items: [],
      };
    case 'news_feed':
      return {
        id,
        kind: 'news_feed',
        title: t.news_feed.title,
        subtitle: t.news_feed.subtitle,
        layout: { x: 0, y, w: 6, h: 7 },
        channelId: null,
        limit: 5,
      };
    case 'absences_today':
      return {
        id,
        kind: 'absences_today',
        title: t.absences_today.title,
        subtitle: t.absences_today.subtitle,
        layout: { x: 0, y, w: 4, h: 6 },
        showUpcoming: true,
        limit: 8,
      };
    case 'calendar_today':
      return {
        id,
        kind: 'calendar_today',
        title: t.calendar_today.title,
        layout: { x: 0, y, w: 4, h: 6 },
        showResourceBookings: true,
      };
    case 'birthdays':
      return {
        id,
        kind: 'birthdays',
        title: t.birthdays.title,
        subtitle: t.birthdays.subtitle,
        layout: { x: 0, y, w: 6, h: 6 },
        daysAhead: 14,
        limit: 8,
      };
    case 'banner':
      return {
        id,
        kind: 'banner',
        title: t.banner.title,
        subtitle: t.banner.subtitle,
        layout: { x: 0, y, w: 12, h: 4 },
        body: t.banner.body,
        tone: 'chart-1',
      };
  }
}

/** Применяет новые координаты из 12-колоночной сетки к активной странице документа v2. */
export function mergeGridLayouts(
  doc: DashboardDocument,
  items: readonly { i: string; x: number; y: number; w: number; h: number }[],
): DashboardDocumentV2 {
  const map = new Map(items.map((item) => [item.i, item]));
  let changed = false;
  const currentWidgets = getDashboardWidgets(doc);
  const widgets = currentWidgets.map((widget) => {
    const next = map.get(widget.id);
    if (!next) return widget;
    const clamped: WidgetLayout = {
      x: Math.max(0, Math.min(11, Math.round(next.x))),
      y: Math.max(0, Math.min(200, Math.round(next.y))),
      w: Math.max(2, Math.min(12, Math.round(next.w))),
      h: Math.max(2, Math.min(20, Math.round(next.h))),
    };
    if (
      clamped.x === widget.layout.x &&
      clamped.y === widget.layout.y &&
      clamped.w === widget.layout.w &&
      clamped.h === widget.layout.h
    ) {
      return widget;
    }
    changed = true;
    return { ...widget, layout: clamped };
  });
  return changed ? withDashboardWidgets(doc, widgets) : withDashboardWidgets(doc, currentWidgets);
}
