import { memo, useCallback, useRef } from 'react';
import { ui, type DashboardPeriod, type DashboardWidget } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { SectionErrorBoundary } from '../../ui/section-error-boundary.js';
import {
  getBuilderGroupFilterDimension,
  getMetricFilterDimension,
  resolveWidgetFilters,
  type ActiveCrossFilter,
} from '../model/cross-filter.js';
import { useDashboardRuntime, useDashboardWidgetQuery } from '../model/dashboard-runtime.js';
import { ChartWidget } from './chart-widget.js';
import { CalendarTodayWidget } from './calendar-today-widget.js';
import {
  AbsencesTodayWidget,
  BannerWidget,
  BirthdaysWidget,
  NewsFeedWidget,
} from './corporate-widgets.js';
import { KpiWidget } from './kpi-widget.js';
import { LeaderboardWidget } from './leaderboard-widget.js';
import { MarkdownWidget } from './markdown-widget.js';
import { MediaWidget } from './media-widget.js';
import { PivotWidget } from './pivot-widget.js';
import { TableWidget } from './table-widget.js';
import { WidgetFrameHeader, renderWidgetStatusFallback } from './widget-frame-controls.js';
import { WidgetFrameEditToolbar } from './widget-frame-edit-toolbar.js';

interface WidgetFrameProps {
  widget: DashboardWidget;
  globalPeriod: DashboardPeriod;
  isEditing: boolean;
  isSelected: boolean;
  crossFilters?: readonly ActiveCrossFilter[];
  onToggleCrossFilter?: (next: ActiveCrossFilter, multiSelect: boolean) => void;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
  /** Стабильный обработчик старта перетаскивания (сохраняет `React.memo(WidgetFrame)` при 60 FPS drag). */
  onDragStart?: (widgetId: string, event: React.PointerEvent<HTMLElement>) => void;
}

/**
 * Универсальная рамка виджета полотна (#1201, #1466):
 * - работает через `DashboardRuntimeContext` (Главная, Отчёты, Проекты);
 * - изолирует состояния загрузки, пустоты, `no_access`, `timeout` и ошибок;
 * - в View-режиме предоставляет меню «Показать записи (Drill-down)», PNG и Excel.
 */
export const WidgetFrame = memo(function WidgetFrame({
  widget,
  globalPeriod,
  isEditing,
  isSelected,
  crossFilters = [],
  onToggleCrossFilter,
  onSelect,
  onDuplicate,
  onRemove,
  onDragStart,
}: WidgetFrameProps) {
  const runtime = useDashboardRuntime();
  const exportPngRef = useRef<(() => void) | null>(null);
  const handleRegisterExportPng = useCallback((fn: (() => void) | null) => {
    exportPngRef.current = fn;
  }, []);
  const handleDragPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      onDragStart?.(widget.id, event);
    },
    [onDragStart, widget.id],
  );
  const effectiveFilters = isEditing
    ? undefined
    : resolveWidgetFilters(widget, crossFilters, runtime.globalFilterValues);
  const { query, body } = useDashboardWidgetQuery(widget, globalPeriod, effectiveFilters);

  const hasOverridePeriod = 'period' in widget && widget.period !== 'inherit';

  const supportsDrilldown =
    !isEditing &&
    Boolean(runtime.onOpenDrilldown && body) &&
    (widget.kind === 'kpi' ||
      widget.kind === 'chart' ||
      widget.kind === 'leaderboard' ||
      widget.kind === 'pivot');

  const triggerDrilldown = useCallback(
    (bucketKey?: string, bucketLabel?: string, seriesKey?: string) => {
      if (!runtime.onOpenDrilldown || !body) return;
      const dimension =
        widget.kind === 'chart' || widget.kind === 'leaderboard'
          ? widget.dataMode === 'builder'
            ? getBuilderGroupFilterDimension(
                widget.builderQuery?.groupBy?.field,
                widget.builderQuery?.entity,
              )
            : getMetricFilterDimension(widget.metric)
          : undefined;
      runtime.onOpenDrilldown({
        widget,
        query: body,
        title: bucketLabel ? `${widget.title} · ${bucketLabel}` : widget.title,
        bucketKey,
        seriesKey,
        dimension,
      });
    },
    [body, runtime, widget],
  );

  const hasViewMenu =
    !isEditing &&
    (supportsDrilldown ||
      (widget.kind === 'chart' && widget.chartType !== 'horizontal_bar') ||
      Boolean(runtime.exportXlsx && body));

  const renderContent = () => {
    if (widget.kind === 'banner') {
      return <BannerWidget widget={widget} isEditing={isEditing} />;
    }
    if (widget.kind === 'markdown') {
      return <MarkdownWidget widget={widget} />;
    }
    if (widget.kind === 'media') {
      return <MediaWidget widget={widget} isEditing={isEditing} />;
    }
    if (widget.kind === 'calendar_today' && query.data?.data?.kind === 'calendar_today') {
      return <CalendarTodayWidget data={query.data.data} isEditing={isEditing} />;
    }

    const fallback = renderWidgetStatusFallback({
      widgetKind: widget.kind,
      isPending: query.isPending,
      isError: query.isError,
      result: query.data,
      onRetry: () => void query.refetch(),
    });
    if (fallback) {
      return fallback;
    }

    const payload = query.data?.data;
    if (!payload) {
      return <p className="text-body-xs text-muted-foreground">{ui.home.dashboard.noData}</p>;
    }
    if (widget.kind === 'kpi' && payload.kind === 'kpi') {
      return <KpiWidget widget={widget} data={payload} isEditing={isEditing} />;
    }
    if (widget.kind === 'chart' && payload.kind === 'chart') {
      return (
        <ChartWidget
          widget={widget}
          data={payload}
          isEditing={isEditing}
          crossFilters={crossFilters}
          onToggleCrossFilter={onToggleCrossFilter}
          onDrilldownPoint={supportsDrilldown ? triggerDrilldown : undefined}
          onRegisterExportPng={handleRegisterExportPng}
        />
      );
    }
    if (widget.kind === 'leaderboard' && payload.kind === 'leaderboard') {
      return (
        <LeaderboardWidget
          widget={widget}
          data={payload}
          isEditing={isEditing}
          crossFilters={crossFilters}
          onToggleCrossFilter={onToggleCrossFilter}
        />
      );
    }
    if (widget.kind === 'pivot' && payload.kind === 'pivot') {
      return (
        <PivotWidget
          widget={widget}
          data={payload}
          isEditing={isEditing}
          onCellClick={
            supportsDrilldown
              ? (rowLabel, colLabel) =>
                  triggerDrilldown(rowLabel, `${rowLabel} / ${colLabel}`, colLabel)
              : undefined
          }
        />
      );
    }
    if (widget.kind === 'table' && payload.kind === 'table') {
      return <TableWidget data={payload} isEditing={isEditing} />;
    }
    if (widget.kind === 'news_feed' && payload.kind === 'news_feed') {
      return <NewsFeedWidget data={payload} isEditing={isEditing} />;
    }
    if (widget.kind === 'absences_today' && payload.kind === 'absences_today') {
      return <AbsencesTodayWidget data={payload} isEditing={isEditing} />;
    }
    if (widget.kind === 'birthdays' && payload.kind === 'birthdays') {
      return <BirthdaysWidget data={payload} />;
    }
    return <p className="text-body-xs text-muted-foreground">{ui.home.dashboard.noData}</p>;
  };

  const isCompactKpi = widget.kind === 'kpi' && widget.layout.h <= 2;
  const isMediaWidget = widget.kind === 'media';

  return (
    <article
      data-widget-id={widget.id}
      onPointerDown={isEditing && onDragStart ? handleDragPointerDown : undefined}
      onClick={() => {
        if (isEditing) onSelect(widget.id);
      }}
      className={cn(
        '@container group node-card relative flex h-full flex-col overflow-hidden transition-colors',
        isCompactKpi
          ? 'px-3 py-2'
          : widget.kind === 'kpi'
            ? 'px-3 py-2.5 @min-[230px]:px-4 @min-[230px]:py-3'
            : isMediaWidget
              ? 'p-3'
              : 'p-4',
        isEditing &&
          'dashboard-drag-handle cursor-grab border-dashed hover:border-primary/60 active:cursor-grabbing',
        isEditing && isSelected && 'border-solid border-primary ring-1 ring-primary/30',
        query.isFetching && !query.isPending && 'opacity-90',
      )}
    >
      <WidgetFrameHeader
        widget={widget}
        isEditing={isEditing}
        isCompactKpi={isCompactKpi}
        isMediaWidget={isMediaWidget}
        queryData={query.data}
        hasOverridePeriod={hasOverridePeriod}
        hasViewMenu={hasViewMenu}
        supportsDrilldown={supportsDrilldown}
        hasExportXlsx={Boolean(runtime.exportXlsx && body)}
        editToolbar={
          isEditing ? (
            <WidgetFrameEditToolbar
              widgetId={widget.id}
              isSelected={isSelected}
              onSelect={onSelect}
              onDuplicate={onDuplicate}
              onRemove={onRemove}
            />
          ) : null
        }
        onDrilldown={() => triggerDrilldown()}
        onExportPng={() => exportPngRef.current?.()}
        onExportXlsx={() =>
          void runtime.exportXlsx?.({
            widgetId: widget.id,
            period: globalPeriod,
            customRange: runtime.customRange,
            filters: effectiveFilters,
          })
        }
      />

      <div className="min-h-0 flex-1 overflow-hidden">
        <SectionErrorBoundary resetKey={widget.id}>{renderContent()}</SectionErrorBoundary>
      </div>
    </article>
  );
});
