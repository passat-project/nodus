import { AlertTriangle, ArrowDownRight, ArrowUpRight, ExternalLink } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import {
  splitDurationMinutes,
  ui,
  type DashboardWidget,
  type KpiThresholds,
  type WidgetQueryPayload,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import {
  dashboardNumberFormatter,
  formatDashboardValue,
  resolveTargetForFormat,
} from './dashboard-value-format.js';
import {
  WIDGET_ICON_MAP,
  chartToneVar,
  isInternalPortalPath,
  isSafeExternalHttpUrl,
} from './widget-icons.js';

type KpiWidgetConfig = Extract<DashboardWidget, { kind: 'kpi' }>;
type KpiPayload = Extract<WidgetQueryPayload, { kind: 'kpi' }>;

interface KpiWidgetProps {
  widget: KpiWidgetConfig;
  data: KpiPayload;
  isEditing: boolean;
}

/** Определяет семантический тон светофора KPI 2.0 по заданным порогам `thresholds`. */
function resolveThresholdTone(
  value: number,
  thresholds: KpiThresholds | undefined,
): 'success' | 'warning' | 'danger' | null {
  if (!thresholds) return null;
  if (thresholds.direction === 'lower_better') {
    if (value <= thresholds.good) return 'success';
    if (value <= thresholds.warn) return 'warning';
    return 'danger';
  }
  if (value >= thresholds.good) return 'success';
  if (value >= thresholds.warn) return 'warning';
  return 'danger';
}

/** Компактный inline SVG-спарклайн тренда внутри KPI-карточки (без нагрузки на ECharts). */
function KpiSparkline({ values, color }: { values: readonly number[]; color: string }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(max - min, 0.0001);
  const width = 96;
  const height = 24;
  const coords = values.map((v, idx) => {
    const x = (idx / (values.length - 1)) * width;
    const y = height - 2 - ((v - min) / span) * (height - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPath = `M 0,${height} L ${coords.join(' L ')} L ${width},${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-5 w-12 shrink-0 overflow-visible @min-[240px]:h-6 @min-[240px]:w-24"
      aria-hidden="true"
    >
      <path d={areaPath} fill={color} fillOpacity={0.14} />
      <polyline
        fill="none"
        stroke={color}
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords.join(' ')}
      />
    </svg>
  );
}

/**
 * KPI 2.0 (#1201, #1466): моноширинное значение (`tabular-nums`), сравнение с прошлым
 * периодом, цель с прогресс-баром (`targetValue`), светофор (`thresholds`), мини-спарклайн
 * тренда и переход в раздел.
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
  const isCompact = widget.layout.h <= 2;
  const mixedCurrencies = data.warning === 'mixed_currencies';
  const isDuration = data.valueFormat === 'duration_minutes';
  // Пороги светофора и цель для длительностей в настройках виджета хранятся в часах — приводим к минутам (#2070).
  const effectiveThresholds: KpiThresholds | undefined =
    widget.thresholds && isDuration
      ? {
          ...widget.thresholds,
          good: Math.round(widget.thresholds.good * 60),
          warn: Math.round(widget.thresholds.warn * 60),
        }
      : widget.thresholds;
  // При смешении разных валют не красим светофор и не считаем % цели по бессмысленной сумме (#2040).
  const thresholdTone = mixedCurrencies
    ? null
    : resolveThresholdTone(data.value, effectiveThresholds);
  const accentColor =
    thresholdTone === 'success'
      ? 'var(--success)'
      : thresholdTone === 'warning'
        ? 'var(--warning)'
        : thresholdTone === 'danger'
          ? 'var(--danger)'
          : chartToneVar(widget.tone);

  const effectiveTarget = resolveTargetForFormat(widget.targetValue, data.valueFormat);
  const targetPct =
    !mixedCurrencies && effectiveTarget !== undefined && effectiveTarget > 0
      ? Math.max(0, Math.min(100, Math.round((data.value / effectiveTarget) * 100)))
      : null;
  const durationParts = isDuration ? splitDurationMinutes(data.value) : null;
  const valueToneClass =
    thresholdTone === 'success'
      ? 'text-success'
      : thresholdTone === 'warning'
        ? 'text-warning'
        : thresholdTone === 'danger'
          ? 'text-danger'
          : 'text-foreground';
  const unitClass = 'font-mono text-xs font-medium text-muted-foreground @min-[215px]:text-sm';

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
        '@container flex h-full flex-col',
        isCompact
          ? mixedCurrencies
            ? 'justify-center gap-1'
            : 'justify-center'
          : 'justify-between gap-1.5 @min-[230px]:gap-2',
        clickable && 'cursor-pointer focus:outline-none',
      )}
    >
      <div
        className={cn('flex justify-between gap-1.5', isCompact ? 'items-center' : 'items-start')}
      >
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            {mixedCurrencies ? (
              <span className="font-mono text-[22px] leading-none font-semibold text-foreground tabular-nums @min-[215px]:text-2xl @min-[250px]:text-stat">
                —
              </span>
            ) : durationParts ? (
              <span
                className={cn(
                  'inline-flex items-baseline font-mono text-[20px] leading-none font-semibold tabular-nums @min-[215px]:text-2xl @min-[260px]:text-stat',
                  valueToneClass,
                )}
              >
                {durationParts.negative ? '−' : null}
                {durationParts.hours > 0 ? (
                  <>
                    <span>{durationParts.hours}</span>
                    <span className={cn('ml-0.5', unitClass)}> {ui.tasks.hoursShort}</span>
                  </>
                ) : null}
                {durationParts.hours === 0 || durationParts.minutes > 0 ? (
                  <>
                    <span className={durationParts.hours > 0 ? 'ml-2' : undefined}>
                      {durationParts.hours > 0 ? ' ' : null}
                      {durationParts.minutes}
                    </span>
                    <span className={cn('ml-0.5', unitClass)}> {ui.tasks.minutesShort}</span>
                  </>
                ) : null}
              </span>
            ) : (
              <>
                <span
                  className={cn(
                    'font-mono text-[22px] leading-none font-semibold tabular-nums @min-[215px]:text-2xl @min-[250px]:text-stat',
                    valueToneClass,
                  )}
                >
                  {dashboardNumberFormatter.format(data.value)}
                </span>
                {data.unit ? <span className={unitClass}>{data.unit}</span> : null}
              </>
            )}
          </div>
          {(isCompact || targetPct !== null) && delta !== null ? (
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
            isCompact ? 'size-7' : 'size-6 @min-[215px]:size-8',
          )}
          style={{ color: accentColor }}
          aria-hidden="true"
        >
          <Icon className="size-3.5 @min-[215px]:size-4" strokeWidth={1.75} />
        </span>
      </div>

      {!isCompact && targetPct !== null && effectiveTarget !== undefined ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>
              {ui.reports.kpi2.targetPrefix}{' '}
              {formatDashboardValue(effectiveTarget, data.valueFormat, data.unit)}
            </span>
            <span className="font-mono font-medium text-foreground tabular-nums">{targetPct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full transition-[width] duration-300"
              style={{ width: `${targetPct}%`, backgroundColor: accentColor }}
            />
          </div>
        </div>
      ) : null}

      {!isCompact && targetPct === null ? (
        <div className="flex min-w-0 items-center justify-between gap-2 text-xs">
          {delta !== null ? (
            <span
              title={`${deltaPositive ? `+${delta}%` : `${delta}%`} ${ui.home.dashboard.vsPreviousPeriod}`}
              className={cn(
                'inline-flex min-w-0 items-center gap-0.5 font-mono font-medium whitespace-nowrap tabular-nums',
                deltaPositive && 'text-success',
                deltaNegative && 'text-danger',
                !deltaPositive && !deltaNegative && 'text-muted-foreground',
              )}
            >
              {deltaPositive ? (
                <ArrowUpRight className="size-4 shrink-0" />
              ) : deltaNegative ? (
                <ArrowDownRight className="size-4 shrink-0" />
              ) : null}
              <span className="shrink-0">{deltaPositive ? `+${delta}%` : `${delta}%`}</span>
              {!(widget.showSparkline && data.sparkline && data.sparkline.length >= 2) ? (
                <span className="ml-1 hidden font-sans font-normal text-muted-foreground @min-[240px]:inline">
                  {ui.home.dashboard.vsPreviousPeriod}
                </span>
              ) : null}
            </span>
          ) : (
            <span className="truncate text-muted-foreground">
              {mixedCurrencies ? '' : (data.hint ?? '')}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-1.5">
            {widget.showSparkline && data.sparkline && data.sparkline.length >= 2 ? (
              <KpiSparkline values={data.sparkline} color={accentColor} />
            ) : null}
            {clickable ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground transition-colors group-hover:text-foreground">
                <ExternalLink className="size-3" />
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Предупреждение о смешении разных валют видно в любом режиме KPI — включая компактный и с целью (#2040). */}
      {mixedCurrencies ? (
        <div
          role="status"
          data-testid="kpi-mixed-currencies-warning"
          className="flex shrink-0 items-start gap-1 text-[11px] leading-tight text-warning"
        >
          <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 whitespace-normal">
            {ui.reports.builder.mixedCurrenciesWarning}
          </span>
        </div>
      ) : null}
    </div>
  );
}
