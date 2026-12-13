import { useEffect, useState } from 'react';
import {
  Copy,
  Download,
  FileSpreadsheet,
  GripVertical,
  ListFilter,
  MoreHorizontal,
  RefreshCw,
  Settings2,
  Trash2,
} from 'lucide-react';
import { ui, type DashboardWidget, type WidgetQueryResult } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

const STATUS_FALLBACK_TEXT: Record<string, string> = {
  module_disabled: ui.home.dashboard.moduleDisabled,
  channel_unavailable: ui.home.dashboard.channelUnavailable,
  no_access: ui.home.dashboard.noAccess,
};

/** Плавающий тулбар действий виджета в режиме редактирования (настройка, дублирование, удаление). */
export function WidgetFrameEditToolbar({
  widgetId,
  isSelected,
  onSelect,
  onDuplicate,
  onRemove,
}: {
  widgetId: string;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <div
      className={cn(
        'absolute top-1.5 right-1.5 z-20 flex items-center gap-0.5 rounded-lg border border-border bg-card/95 p-0.5 backdrop-blur-xs transition-opacity',
        isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
      )}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        title={ui.home.dashboard.widgetConfigure}
        aria-label={ui.home.dashboard.widgetConfigure}
        onClick={() => onSelect(widgetId)}
        className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Settings2 className="size-4" />
      </button>
      <button
        type="button"
        title={ui.home.dashboard.widgetDuplicate}
        aria-label={ui.home.dashboard.widgetDuplicate}
        onClick={() => onDuplicate(widgetId)}
        className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Copy className="size-4" />
      </button>
      <button
        type="button"
        title={ui.home.dashboard.widgetDelete}
        aria-label={ui.home.dashboard.widgetDelete}
        onClick={() => onRemove(widgetId)}
        className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-danger-soft hover:text-danger"
      >
        <Trash2 className="size-4" />
      </button>
    </div>
  );
}

/** Шапка виджета с заголовком, подзаголовком, чипами статуса и меню действий в режиме просмотра. */
export function WidgetFrameHeader({
  widget,
  isEditing,
  isCompactKpi,
  isMediaWidget,
  queryData,
  hasOverridePeriod,
  hasViewMenu,
  supportsDrilldown,
  hasExportXlsx,
  onDrilldown,
  onExportPng,
  onExportXlsx,
}: {
  widget: DashboardWidget;
  isEditing: boolean;
  isCompactKpi: boolean;
  isMediaWidget: boolean;
  queryData: WidgetQueryResult | undefined;
  hasOverridePeriod: boolean;
  hasViewMenu: boolean;
  supportsDrilldown: boolean;
  hasExportXlsx: boolean;
  onDrilldown: () => void;
  onExportPng: () => void;
  onExportXlsx: () => void;
}) {
  return (
    <header
      title={isEditing ? ui.home.dashboard.widgetDragHint : undefined}
      className={cn(
        'flex shrink-0 items-start justify-between gap-2',
        isCompactKpi ? 'mb-1' : widget.kind === 'kpi' ? 'mb-1.5' : isMediaWidget ? 'mb-2' : 'mb-3',
        isEditing && 'dashboard-drag-handle cursor-grab active:cursor-grabbing',
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-1.5">
        {isEditing ? (
          <GripVertical
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
          />
        ) : null}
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
      </div>

      {!isEditing ? (
        <div className="flex shrink-0 items-center gap-1 print:hidden">
          {widget.kind === 'calendar_today' &&
          queryData?.data?.kind === 'calendar_today' &&
          queryData.data.pendingInvitesCount > 0 ? (
            <CountBadge
              count={queryData.data.pendingInvitesCount}
              size="md"
              title={ui.calendar.meetings.widget.pending}
              aria-label={ui.calendar.meetings.widget.pending}
            />
          ) : null}
          {widget.kind === 'absences_today' && queryData?.data?.kind === 'absences_today' ? (
            <NodeChip tone={queryData.data.todayCount > 0 ? 'warning' : 'success'}>
              {ui.home.dashboard.todayLabel}: {queryData.data.todayCount}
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
              <DropdownMenuContent align="end" className="w-auto min-w-48">
                {supportsDrilldown ? (
                  <DropdownMenuItem onSelect={onDrilldown}>
                    <ListFilter className="mr-2 size-4" />
                    {ui.reports.drilldown.showRecords}
                  </DropdownMenuItem>
                ) : null}
                {widget.kind === 'chart' && widget.chartType !== 'horizontal_bar' ? (
                  <DropdownMenuItem onSelect={onExportPng}>
                    <Download className="mr-2 size-4" />
                    {ui.reports.header.exportPng}
                  </DropdownMenuItem>
                ) : null}
                {hasExportXlsx ? (
                  <DropdownMenuItem onSelect={onExportXlsx}>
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
  );
}

/** Отложенный скелетон виджета: не мигает на быстрых (<250 мс) ответах, но появляется при долгом запросе. */
function DelayedWidgetSkeleton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 250);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return <div className="h-full" />;
  return (
    <div className="flex h-full flex-col justify-center gap-2.5">
      <div className="h-5 w-24 animate-pulse rounded bg-muted/70" />
      <div className="h-12 w-full animate-pulse rounded bg-muted/50" />
    </div>
  );
}

/** Отрисовывает fallback-состояния загрузки, ошибки, таймаута, прав и пустого результата виджета. */
export function renderWidgetStatusFallback({
  widgetKind,
  isPending,
  isError,
  result,
  onRetry,
}: {
  widgetKind: DashboardWidget['kind'];
  isPending: boolean;
  isError: boolean;
  result: WidgetQueryResult | undefined;
  onRetry: () => void;
}) {
  if (isPending) {
    return <DelayedWidgetSkeleton />;
  }
  if (isError || result?.status === 'timeout') {
    const label = isError ? ui.home.dashboard.loadingError : ui.reports.builder.timeoutError;
    return (
      <div className="flex h-full flex-col items-start justify-center gap-2 text-xs text-muted-foreground">
        <span>{label}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            onRetry();
          }}
        >
          <RefreshCw className="mr-1.5 size-4" />
          {ui.home.dashboard.retry}
        </Button>
      </div>
    );
  }
  if (!result) {
    return (
      <p className="flex h-full items-center text-body-xs text-muted-foreground">
        {ui.home.dashboard.moduleDisabled}
      </p>
    );
  }
  const statusText = STATUS_FALLBACK_TEXT[result.status];
  if (statusText) {
    return (
      <p className="flex h-full items-center text-body-xs text-muted-foreground">{statusText}</p>
    );
  }
  if (result.status === 'empty' || !result.data) {
    const emptyText =
      widgetKind === 'absences_today'
        ? ui.home.dashboard.noAbsences
        : widgetKind === 'birthdays'
          ? ui.home.dashboard.noBirthdays
          : ui.home.dashboard.noData;
    return (
      <p className="flex h-full items-center text-body-xs text-muted-foreground">{emptyText}</p>
    );
  }
  return null;
}
