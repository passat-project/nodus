import {
  DASHBOARD_METRIC_CATALOG,
  type DashboardDocument,
  type DashboardWidget,
  type DashboardWidgetKind,
  type WidgetLayout,
} from '@nodus/contracts';

/** Пресеты ширины виджета на 12-колоночной сетке (быстрый ресайз и WCAG 2.5.7). */
export type WidgetSizePreset = 'sm' | 'md' | 'lg' | 'full';

/** Соответствие пресетов размера ширине в колонках 12-колоночной сетки. */
export const SIZE_PRESET_WIDTHS: Record<WidgetSizePreset, number> = {
  sm: 3,
  md: 4,
  lg: 6,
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

/** Создаёт новый виджет выбранного типа с осмысленными настройками по умолчанию. */
export function createWidgetTemplate(
  kind: DashboardWidgetKind,
  existing: readonly DashboardWidget[],
  explicitId?: string,
): DashboardWidget {
  const id = explicitId ?? `w-${kind}-${crypto.randomUUID().slice(0, 8)}`;
  const y = nextFreeY(existing);
  switch (kind) {
    case 'kpi':
      return {
        id,
        kind: 'kpi',
        title: 'Новый показатель',
        subtitle: 'Живые данные портала',
        layout: { x: 0, y, w: 3, h: 3 },
        source: 'tasks',
        metric: 'tasks_active',
        period: 'inherit',
        tone: 'chart-1',
        icon: 'tasks',
        linkTo: '/tasks',
      };
    case 'chart': {
      const def = DASHBOARD_METRIC_CATALOG.find((m) => m.metric === 'tasks_completed_trend');
      return {
        id,
        kind: 'chart',
        title: 'Динамика задач',
        subtitle: 'Завершённые задачи по неделям',
        layout: { x: 0, y, w: 6, h: 7 },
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
        title: 'Топ сотрудников по часам',
        subtitle: 'Списанные трудозатраты за период',
        layout: { x: 0, y, w: 6, h: 7 },
        source: 'tasks',
        metric: 'labor_by_user',
        period: 'inherit',
        limit: 6,
        tone: 'chart-3',
      };
    case 'news_feed':
      return {
        id,
        kind: 'news_feed',
        title: 'Новости компании',
        subtitle: 'Последние публикации открытого канала',
        layout: { x: 0, y, w: 6, h: 7 },
        channelId: null,
        limit: 5,
      };
    case 'absences_today':
      return {
        id,
        kind: 'absences_today',
        title: 'Кого нет сегодня',
        subtitle: 'Отпуска, больничные и командировки',
        layout: { x: 0, y, w: 4, h: 6 },
        showUpcoming: true,
        limit: 8,
      };
    case 'birthdays':
      return {
        id,
        kind: 'birthdays',
        title: 'Дни рождения',
        subtitle: 'Ближайшие именинники',
        layout: { x: 0, y, w: 4, h: 6 },
        daysAhead: 14,
        limit: 8,
      };
    case 'quick_links':
      return {
        id,
        kind: 'quick_links',
        title: 'Быстрые ссылки',
        subtitle: 'Регламенты и разделы портала',
        layout: { x: 0, y, w: 4, h: 6 },
        columns: 2,
        items: [
          {
            id: `ql-${crypto.randomUUID().slice(0, 6)}`,
            label: 'Задачи',
            url: '/tasks',
            icon: 'tasks',
          },
          {
            id: `ql-${crypto.randomUUID().slice(0, 6)}`,
            label: 'Проекты',
            url: '/projects',
            icon: 'folder',
          },
        ],
      };
    case 'banner':
      return {
        id,
        kind: 'banner',
        title: 'Важное объявление',
        subtitle: 'Информация для сотрудников',
        layout: { x: 0, y, w: 12, h: 4 },
        body: 'Добавьте текст корпоративного объявления, поздравления или важной новости компании.',
        tone: 'chart-1',
      };
  }
}

/** Применяет новые координаты из сетки `react-grid-layout` к документу. */
export function mergeGridLayouts(
  doc: DashboardDocument,
  items: readonly { i: string; x: number; y: number; w: number; h: number }[],
): DashboardDocument {
  const map = new Map(items.map((item) => [item.i, item]));
  let changed = false;
  const widgets = doc.widgets.map((widget) => {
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
  return changed ? { ...doc, widgets } : doc;
}
