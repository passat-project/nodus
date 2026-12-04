import { memo } from 'react';
import { Copy, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { ui, type DashboardPeriod, type DashboardWidget } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { SectionErrorBoundary } from '../../../shared/ui/section-error-boundary.js';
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
    // Изоляция прав на уровне виджета (ADR-0058, S1A-10): дашборд открывается,
    // а недоступный источник мягко сообщает об отсутствии прав без утечки данных.
    if (result.status === 'no_access') {
      return (
        <p className="flex h-full items-center text-body-xs text-muted-foreground">
          {ui.home.dashboard.noAccess}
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

  const isCompactKpi = widget.kind === 'kpi' && widget.layout.h <= 2;

  return (
    <article
      data-widget-id={widget.id}
      onClick={() => {
        if (isEditing) onSelect(widget.id);
      }}
      className={cn(
        'group node-panel relative flex h-full flex-col overflow-hidden transition-colors',
        isCompactKpi ? 'px-4 py-2.5' : widget.kind === 'kpi' ? 'px-4 py-3' : 'p-4',
        isEditing && 'cursor-pointer border-dashed hover:border-primary/60',
        isEditing && isSelected && 'border-solid border-primary ring-1 ring-primary/30',
        query.isFetching && !query.isPending && 'opacity-90',
      )}
    >
      {/* Плавающая панель действий Edit-режима: не крадёт 115px ширины у заголовка карточки */}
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

      {/* Шапка виджета: в Edit-режиме вся шапка работает как ручка перетаскивания */}
      <header
        onPointerDown={onDragHandlePointerDown}
        title={isEditing ? ui.home.dashboard.widgetDragHint : undefined}
        className={cn(
          'flex shrink-0 items-start justify-between gap-2',
          isCompactKpi ? 'mb-1' : widget.kind === 'kpi' ? 'mb-1.5' : 'mb-3',
          isEditing && 'dashboard-drag-handle cursor-grab active:cursor-grabbing',
        )}
      >
        <div className="min-w-0 flex-1">
          <h2
            title={widget.title}
            className="truncate text-label font-semibold tracking-[0.06em] uppercase text-foreground"
          >
            {widget.title}
          </h2>
          {widget.subtitle && !isCompactKpi ? (
            <p
              title={widget.subtitle}
              className={cn(
                'mt-0.5 text-xs text-muted-foreground',
                widget.kind === 'kpi' ? 'line-clamp-2 leading-snug' : 'truncate',
              )}
            >
              {widget.subtitle}
            </p>
          ) : null}
        </div>

        {!isEditing &&
        ((widget.kind === 'absences_today' && query.data?.data?.kind === 'absences_today') ||
          hasOverridePeriod) ? (
          <div className="flex shrink-0 items-center gap-1">
            {widget.kind === 'absences_today' && query.data?.data?.kind === 'absences_today' ? (
              <NodeChip tone={query.data.data.todayCount > 0 ? 'warning' : 'success'}>
                {ui.home.dashboard.todayLabel}: {query.data.data.todayCount}
              </NodeChip>
            ) : null}
            {hasOverridePeriod ? (
              <NodeChip tone="muted">{ui.home.dashboard.periods[widget.period]}</NodeChip>
            ) : null}
          </div>
        ) : null}
      </header>

      {/* Тело виджета изолировано границей ошибок (OPS-06) */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <SectionErrorBoundary resetKey={widget.id}>{renderContent()}</SectionErrorBoundary>
      </div>
    </article>
  );
});
