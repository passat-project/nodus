import { memo } from 'react';
import { ArrowDown, ArrowUp, Copy, GripVertical, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { ui, type DashboardPeriod, type DashboardWidget } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { useWidgetQuery } from '../api/home-dashboard-api.js';
import type { WidgetSizePreset } from '../model/use-dashboard-editor.js';
import { ChartWidget } from './chart-widget.js';
import {
  AbsencesTodayWidget,
  BannerWidget,
  BirthdaysWidget,
  NewsFeedWidget,
  QuickLinksWidget,
} from './corporate-widgets.js';
import { KpiWidget } from './kpi-widget.js';
import { LeaderboardWidget } from './leaderboard-widget.js';

interface WidgetFrameProps {
  widget: DashboardWidget;
  globalPeriod: DashboardPeriod;
  isEditing: boolean;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
  onMoveStep: (id: string, dir: 'up' | 'down') => void;
  onResizePreset: (id: string, preset: WidgetSizePreset) => void;
}

const SIZE_LABELS: readonly { preset: WidgetSizePreset; short: string; title: string }[] = [
  { preset: 'sm', short: 'S', title: ui.home.dashboard.widgetSizeSmall },
  { preset: 'md', short: 'M', title: ui.home.dashboard.widgetSizeMedium },
  { preset: 'lg', short: 'L', title: ui.home.dashboard.widgetSizeLarge },
  { preset: 'full', short: '12', title: ui.home.dashboard.widgetSizeFull },
];

/**
 * Универсальная рамка виджета полотна (#1201, обёрнута в `React.memo` для
 * производительности `react-grid-layout@2.3.0` #2240):
 * - в View-режиме — чистая карточка `node-panel` без элементов редактирования;
 * - в Edit-режиме — ручка drag, быстрые пресеты ширины и шаги вверх/вниз (WCAG 2.5.7),
 *   кнопка настройки (открывает инспектор), дублирования и удаления;
 * - изолирует состояния загрузки, пустоты, отключённого модуля и ошибки на уровне виджета.
 */
export const WidgetFrame = memo(function WidgetFrame({
  widget,
  globalPeriod,
  isEditing,
  isSelected,
  onSelect,
  onDuplicate,
  onRemove,
  onMoveStep,
  onResizePreset,
}: WidgetFrameProps) {
  const query = useWidgetQuery(widget, globalPeriod);
  const hasOverridePeriod =
    (widget.kind === 'kpi' || widget.kind === 'chart' || widget.kind === 'leaderboard') &&
    widget.period !== 'inherit';

  const renderContent = () => {
    if (widget.kind === 'quick_links') {
      return <QuickLinksWidget widget={widget} isEditing={isEditing} />;
    }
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
      return <ChartWidget widget={widget} data={payload} />;
    }
    if (widget.kind === 'leaderboard' && payload.kind === 'leaderboard') {
      return <LeaderboardWidget widget={widget} data={payload} isEditing={isEditing} />;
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
        'group node-panel flex h-full flex-col overflow-hidden p-4 transition-colors',
        isEditing && 'cursor-pointer border-dashed hover:border-primary/60',
        isEditing && isSelected && 'border-solid border-primary ring-1 ring-primary/30',
        query.isFetching && !query.isPending && 'opacity-90',
      )}
    >
      {/* Шапка виджета */}
      <header className="mb-3 flex shrink-0 items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-1.5">
          {isEditing ? (
            <span
              className="dashboard-drag-handle mt-0.5 flex size-6 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground active:cursor-grabbing"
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
          {!isEditing && hasOverridePeriod ? (
            <NodeChip tone="muted">{ui.home.dashboard.periods[widget.period]}</NodeChip>
          ) : null}

          {isEditing ? (
            <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
              {/* Быстрые пресеты ширины и шаги вверх/вниз (WCAG 2.5.7) */}
              <div className="mr-1 hidden items-center rounded-md border border-border bg-muted/60 p-0.5 sm:flex">
                {SIZE_LABELS.map((item) => (
                  <button
                    key={item.preset}
                    type="button"
                    title={item.title}
                    onClick={() => onResizePreset(widget.id, item.preset)}
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {item.short}
                  </button>
                ))}
              </div>
              <button
                type="button"
                title={ui.home.dashboard.widgetMoveUp}
                aria-label={ui.home.dashboard.widgetMoveUp}
                onClick={() => onMoveStep(widget.id, 'up')}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ArrowUp className="size-3.5" />
              </button>
              <button
                type="button"
                title={ui.home.dashboard.widgetMoveDown}
                aria-label={ui.home.dashboard.widgetMoveDown}
                onClick={() => onMoveStep(widget.id, 'down')}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ArrowDown className="size-3.5" />
              </button>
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
