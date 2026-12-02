import { memo } from 'react';
import { Copy, GripVertical, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { ui, type DashboardPeriod, type DashboardWidget } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { useWidgetQuery } from '../api/home-dashboard-api.js';
import { resolveWidgetFilters, type ActiveCrossFilter } from '../model/cross-filter.js';
import { ChartWidget } from './chart-widget.js';
import {
  AbsencesTodayWidget,
  BannerWidget,
  BirthdaysWidget,
  NewsFeedWidget,
} from './corporate-widgets.js';
import { KpiWidget } from './kpi-widget.js';
import { LeaderboardWidget } from './leaderboard-widget.js';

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
  /** Обработчик захвата всей шапки виджета для плавного перетаскивания по сетке. */
  onDragHandlePointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
}

/**
 * Универсальная рамка виджета полотна (#1201, обёрнута в `React.memo`):
 * - в View-режиме — чистая карточка `node-panel` без элементов редактирования,
 *   поддерживает Power BI кросс-фильтрацию кликами (в т.ч. Ctrl + клик);
 * - в Edit-режиме — вся шапка выступает удобной ручкой перетаскивания (drag),
 *   справа — настройка/дублирование/удаление;
 * - изолирует состояния загрузки, пустоты, отключённого модуля и ошибки на уровне виджета.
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
  const effectiveFilters = isEditing ? undefined : resolveWidgetFilters(widget, crossFilters);
  const query = useWidgetQuery(widget, globalPeriod, effectiveFilters);
  const hasOverridePeriod =
    (widget.kind === 'kpi' || widget.kind === 'chart' || widget.kind === 'leaderboard') &&
    widget.period !== 'inherit';

  const renderContent = () => {
    if (widget.kind === 'banner') {
      return <BannerWidget widget={widget} isEditing={isEditing} />;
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
            <RefreshCw className="mr-1.5 size-3.5" />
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

  return (
    <article
      data-widget-id={widget.id}
      onClick={() => {
        if (isEditing) onSelect(widget.id);
      }}
      className={cn(
        'group node-panel flex h-full flex-col overflow-hidden transition-colors',
        widget.kind === 'kpi' ? 'px-4 py-3' : 'p-4',
        isEditing && 'cursor-pointer border-dashed hover:border-primary/60',
        isEditing && isSelected && 'border-solid border-primary ring-1 ring-primary/30',
        query.isFetching && !query.isPending && 'opacity-90',
      )}
    >
      {/* Шапка виджета: в Edit-режиме вся шапка работает как ручка перетаскивания */}
      <header
        onPointerDown={onDragHandlePointerDown}
        className={cn(
          'flex shrink-0 items-start justify-between gap-2',
          widget.kind === 'kpi' ? 'mb-1.5' : 'mb-3',
          isEditing && 'dashboard-drag-handle cursor-grab active:cursor-grabbing',
        )}
      >
        <div className="flex min-w-0 items-start gap-1.5">
          {isEditing ? (
            <span
              className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground group-hover:text-foreground"
              title={ui.home.dashboard.widgetDragHint}
              aria-label={ui.home.dashboard.widgetDragHint}
            >
              <GripVertical className="size-4" />
            </span>
          ) : null}
          <div className="min-w-0">
            <h2 className="truncate text-label font-semibold tracking-[0.06em] uppercase text-foreground">
              {widget.title}
            </h2>
            {widget.subtitle ? (
              <p className="mt-0.5 truncate text-xs text-muted-foreground">{widget.subtitle}</p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!isEditing &&
          widget.kind === 'absences_today' &&
          query.data?.data?.kind === 'absences_today' ? (
            <NodeChip tone={query.data.data.todayCount > 0 ? 'warning' : 'success'}>
              {ui.home.dashboard.todayLabel}: {query.data.data.todayCount}
            </NodeChip>
          ) : null}
          {!isEditing && hasOverridePeriod ? (
            <NodeChip tone="muted">{ui.home.dashboard.periods[widget.period]}</NodeChip>
          ) : null}

          {isEditing ? (
            <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                title={ui.home.dashboard.widgetConfigure}
                aria-label={ui.home.dashboard.widgetConfigure}
                onClick={() => onSelect(widget.id)}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Settings2 className="size-3.5" />
              </button>
              <button
                type="button"
                title={ui.home.dashboard.widgetDuplicate}
                aria-label={ui.home.dashboard.widgetDuplicate}
                onClick={() => onDuplicate(widget.id)}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Copy className="size-3.5" />
              </button>
              <button
                type="button"
                title={ui.home.dashboard.widgetDelete}
                aria-label={ui.home.dashboard.widgetDelete}
                onClick={() => onRemove(widget.id)}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-danger-soft hover:text-danger"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ) : null}
        </div>
      </header>

      {/* Тело виджета */}
      <div className="min-h-0 flex-1 overflow-hidden">{renderContent()}</div>
    </article>
  );
});
