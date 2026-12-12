import { memo, useCallback, useRef } from 'react';
import {
  Copy,
  Download,
  FileSpreadsheet,
  ListFilter,
  MoreHorizontal,
  RefreshCw,
  Settings2,
  Trash2,
} from 'lucide-react';
import { ui, type DashboardPeriod, type DashboardWidget } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { NodeChip } from '@nodus/ui/components/node-chip';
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
  onDragHandlePointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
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
  onDragHandlePointerDown,
}: WidgetFrameProps) {
  const runtime = useDashboardRuntime();
  const exportPngRef = useRef<(() => void) | null>(null);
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
            ? getBuilderGroupFilterDimension(widget.builderQuery?.groupBy?.field)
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
    if (query.isPending) {
      return (
        <div className="flex h-full flex-col justify-center gap-2.5">
          <div className="h-6 w-28 animate-pulse rounded bg-muted" />
          <div className="h-16 w-full animate-pulse rounded bg-muted/70" />
        </div>
      );
    }
    if (query.isError) {
      return (
        <div className="flex h-full flex-col items-start justify-center gap-2 text-xs text-muted-foreground">
          <span>{ui.home.dashboard.loadingError}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              void query.refetch();
            }}
          >
            <RefreshCw className="mr-1.5 size-4" />
            {ui.home.dashboard.retry}
          </Button>
        </div>
      );
    }
    const result = query.data;
    if (!result || result.status === 'module_disabled') {
      return (
        <p className="flex h-full items-center text-body-xs text-muted-foreground">
          {ui.home.dashboard.moduleDisabled}
        </p>
      );
    }
    if (result.status === 'channel_unavailable') {
      return (
        <p className="flex h-full items-center text-body-xs text-muted-foreground">
          {ui.home.dashboard.channelUnavailable}
        </p>
      );
    }
    if (result.status === 'no_access') {
      return (
        <p className="flex h-full items-center text-body-xs text-muted-foreground">
          {ui.home.dashboard.noAccess}
        </p>
      );
    }
    if (result.status === 'timeout') {
      return (
        <div className="flex h-full flex-col items-start justify-center gap-2 text-xs text-muted-foreground">
          <span>{ui.reports.builder.timeoutError}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              void query.refetch();
            }}
          >
            <RefreshCw className="mr-1.5 size-4" />
            {ui.home.dashboard.retry}
          </Button>
        </div>
      );
    }
    if (result.status === 'empty' || !result.data) {
      const emptyText =
        widget.kind === 'absences_today'
          ? ui.home.dashboard.noAbsences
          : widget.kind === 'birthdays'
            ? ui.home.dashboard.noBirthdays
            : ui.home.dashboard.noData;
      return (
        <p className="flex h-full items-center text-body-xs text-muted-foreground">{emptyText}</p>
      );
    }

    const payload = result.data;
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
          onRegisterExportPng={(fn) => {
            exportPngRef.current = fn;
          }}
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
      onClick={() => {
        if (isEditing) onSelect(widget.id);
      }}
      className={cn(
        '@container group node-panel relative flex h-full flex-col overflow-hidden transition-colors',
        isCompactKpi
          ? 'px-3 py-2'
          : widget.kind === 'kpi'
            ? 'px-3 py-2.5 @min-[230px]:px-4 @min-[230px]:py-3'
            : isMediaWidget
              ? 'p-3'
              : 'p-4',
        isEditing && 'cursor-pointer border-dashed hover:border-primary/60',
        isEditing && isSelected && 'border-solid border-primary ring-1 ring-primary/30',
        query.isFetching && !query.isPending && 'opacity-90',
      )}
    >
      {isEditing ? (
        <div
          className={cn(
            'absolute top-1.5 right-1.5 z-20 flex items-center gap-0.5 rounded-lg border border-border bg-card/95 p-0.5 backdrop-blur-xs transition-opacity',
            isSelected
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
          )}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            title={ui.home.dashboard.widgetConfigure}
            aria-label={ui.home.dashboard.widgetConfigure}
            onClick={() => onSelect(widget.id)}
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Settings2 className="size-4" />
          </button>
          <button
            type="button"
            title={ui.home.dashboard.widgetDuplicate}
            aria-label={ui.home.dashboard.widgetDuplicate}
            onClick={() => onDuplicate(widget.id)}
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Copy className="size-4" />
          </button>
          <button
            type="button"
            title={ui.home.dashboard.widgetDelete}
            aria-label={ui.home.dashboard.widgetDelete}
            onClick={() => onRemove(widget.id)}
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 className="size-4" />
          </button>
        </div>
      ) : null}

      <header
        onPointerDown={onDragHandlePointerDown}
        title={isEditing ? ui.home.dashboard.widgetDragHint : undefined}
        className={cn(
          'flex shrink-0 items-start justify-between gap-2',
          isCompactKpi
            ? 'mb-1'
            : widget.kind === 'kpi'
              ? 'mb-1.5'
              : isMediaWidget
                ? 'mb-2'
                : 'mb-3',
          isEditing && 'dashboard-drag-handle cursor-grab active:cursor-grabbing',
        )}
      >
        <div className="min-w-0 flex-1">
          <h2
            title={widget.title}
            className={cn(
              'leading-snug font-semibold tracking-[0.04em] uppercase text-foreground',
              widget.kind === 'kpi'
                ? 'line-clamp-1 text-[11px] @min-[230px]:text-label'
                : 'line-clamp-2 text-label',
            )}
          >
            {widget.title}
          </h2>
          {widget.subtitle && !isCompactKpi ? (
            <p
              title={widget.subtitle}
              className={cn(
                'mt-0.5 leading-snug text-muted-foreground',
                widget.kind === 'kpi'
                  ? 'line-clamp-1 text-[11px] @min-[230px]:text-xs'
                  : 'line-clamp-2 text-xs',
              )}
            >
              {widget.subtitle}
            </p>
          ) : null}
        </div>

        {!isEditing ? (
          <div className="flex shrink-0 items-center gap-1 print:hidden">
            {widget.kind === 'absences_today' && query.data?.data?.kind === 'absences_today' ? (
              <NodeChip tone={query.data.data.todayCount > 0 ? 'warning' : 'success'}>
                {ui.home.dashboard.todayLabel}: {query.data.data.todayCount}
              </NodeChip>
            ) : null}
            {hasOverridePeriod && 'period' in widget && widget.kind !== 'kpi' ? (
              <NodeChip tone="muted">{ui.home.dashboard.periods[widget.period]}</NodeChip>
            ) : null}
            {hasViewMenu ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={ui.reports.aria.widgetActions}
                    onClick={(e) => e.stopPropagation()}
                    className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100"
                  >
                    <MoreHorizontal className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {supportsDrilldown ? (
                    <DropdownMenuItem onSelect={() => triggerDrilldown()}>
                      <ListFilter className="mr-2 size-4" />
                      {ui.reports.drilldown.showRecords}
                    </DropdownMenuItem>
                  ) : null}
                  {widget.kind === 'chart' && widget.chartType !== 'horizontal_bar' ? (
                    <DropdownMenuItem onSelect={() => exportPngRef.current?.()}>
                      <Download className="mr-2 size-4" />
                      {ui.reports.header.exportPng}
                    </DropdownMenuItem>
                  ) : null}
                  {runtime.exportXlsx && body ? (
                    <DropdownMenuItem onSelect={() => void runtime.exportXlsx?.(widget.id)}>
                      <FileSpreadsheet className="mr-2 size-4" />
                      {ui.reports.header.exportExcel}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-hidden">
        <SectionErrorBoundary resetKey={widget.id}>{renderContent()}</SectionErrorBoundary>
      </div>
    </article>
  );
});
