import { ArrowDownRight, ArrowUpRight, ExternalLink } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { ui, type DashboardWidget, type WidgetQueryPayload } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  WIDGET_ICON_MAP,
  chartToneVar,
  isInternalPortalPath,
  isSafeExternalHttpUrl,
} from './widget-icons.js';

const numberFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

type KpiWidgetConfig = Extract<DashboardWidget, { kind: 'kpi' }>;
type KpiPayload = Extract<WidgetQueryPayload, { kind: 'kpi' }>;

interface KpiWidgetProps {
  widget: KpiWidgetConfig;
  data: KpiPayload;
  isEditing: boolean;
}

/**
 * KPI-плитка BI-дашборда (#1201): крупное моноширинное значение (`tabular-nums`),
 * цветная метка `--chart-1..6`, сравнение с прошлым периодом и переход в раздел.
 */
export function KpiWidget({ widget, data, isEditing }: KpiWidgetProps) {
  const navigate = useNavigate();
  const Icon = WIDGET_ICON_MAP[widget.icon];
  const clickable = !isEditing && Boolean(widget.linkTo);

  const handleOpen = () => {
    if (!clickable || !widget.linkTo) return;
    if (isInternalPortalPath(widget.linkTo)) {
      void navigate({ href: widget.linkTo });
    } else if (isSafeExternalHttpUrl(widget.linkTo)) {
      window.open(widget.linkTo, '_blank', 'noopener,noreferrer');
    }
  };

  const delta = data.deltaPercent;
  const deltaPositive = delta !== null && delta > 0;
  const deltaNegative = delta !== null && delta < 0;
  /** При минимальной высоте `h <= 2` (108 px) переключаем KPI в компактную однострочную подачу без обрезки иконки. */
  const isCompact = widget.layout.h <= 2;

  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={handleOpen}
      onKeyDown={(e) => {
        if (clickable && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          handleOpen();
        }
      }}
      className={cn(
        'flex h-full flex-col',
        isCompact ? 'justify-center' : 'justify-between gap-2',
        clickable && 'cursor-pointer focus:outline-none',
      )}
    >
      <div className={cn('flex justify-between gap-2', isCompact ? 'items-center' : 'items-start')}>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <div className="flex items-baseline gap-1.5">
            <span className="font-mono text-stat leading-none font-semibold text-foreground tabular-nums">
              {numberFormatter.format(data.value)}
            </span>
            {data.unit ? (
              <span className="font-mono text-sm font-medium text-muted-foreground">
                {data.unit}
              </span>
            ) : null}
          </div>
          {isCompact && delta !== null ? (
            <span
              title={`${deltaPositive ? `+${delta}%` : `${delta}%`} ${ui.home.dashboard.vsPreviousPeriod}`}
              className={cn(
                'inline-flex items-center gap-0.5 font-mono text-xs leading-none font-medium whitespace-nowrap tabular-nums',
                deltaPositive && 'text-success',
                deltaNegative && 'text-danger',
                !deltaPositive && !deltaNegative && 'text-muted-foreground',
              )}
            >
              {deltaPositive ? (
                <ArrowUpRight className="size-3 shrink-0" />
              ) : deltaNegative ? (
                <ArrowDownRight className="size-3 shrink-0" />
              ) : null}
              <span>{deltaPositive ? `+${delta}%` : `${delta}%`}</span>
            </span>
          ) : null}
        </div>
        <span
          className={cn(
            'flex shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60',
            isCompact ? 'size-7' : 'size-8',
          )}
          style={{ color: chartToneVar(widget.tone) }}
          aria-hidden="true"
        >
          <Icon className={isCompact ? 'size-3.5' : 'size-4'} strokeWidth={1.75} />
        </span>
      </div>

      {!isCompact ? (
        <div className="flex min-w-0 items-center justify-between gap-2 text-xs">
          {delta !== null ? (
            <span
              className={cn(
                'inline-flex min-w-0 items-center gap-0.5 font-mono font-medium whitespace-nowrap tabular-nums',
                deltaPositive && 'text-success',
                deltaNegative && 'text-danger',
                !deltaPositive && !deltaNegative && 'text-muted-foreground',
              )}
            >
              {deltaPositive ? (
                <ArrowUpRight className="size-3.5 shrink-0" />
              ) : deltaNegative ? (
                <ArrowDownRight className="size-3.5 shrink-0" />
              ) : null}
              <span className="shrink-0">{deltaPositive ? `+${delta}%` : `${delta}%`}</span>
              <span className="ml-1 truncate font-sans font-normal text-muted-foreground">
                {ui.home.dashboard.vsPreviousPeriod}
              </span>
            </span>
          ) : (
            <span className="truncate text-muted-foreground">{data.hint ?? ''}</span>
          )}
          {clickable ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground transition-colors group-hover:text-foreground">
              <ExternalLink className="size-3" />
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
