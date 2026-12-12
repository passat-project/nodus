import {
  chartToneSchema,
  chartTypeSchema,
  ui,
  widgetIconSchema,
  widgetPeriodSchema,
  type ChartTone,
  type ChartType,
  type DashboardMetric,
  type DashboardMetricMeta,
  type DashboardSourceKind,
  type DashboardWidget,
  type WidgetIcon,
  type WidgetPeriod,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { subtitleAfterMetricChange, titleAfterMetricChange } from '../model/widget-metric-text.js';
import { WIDGET_ICON_MAP, chartToneVar } from '../widgets/widget-icons.js';

/** Выбор одного из 6 семантических тонов палитры `--chart-1..6`. */
export function TonePickerField({
  value,
  onPick,
}: {
  value: ChartTone;
  onPick: (tone: ChartTone) => void;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-muted-foreground">
        {ui.home.dashboard.inspector.fieldTone}
      </label>
      <div className="flex items-center gap-2">
        {chartToneSchema.options.map((tone) => (
          <button
            key={tone}
            type="button"
            title={ui.home.dashboard.tones[tone]}
            aria-label={ui.home.dashboard.tones[tone]}
            onClick={() => onPick(tone)}
            className={cn(
              'size-6 rounded-lg border transition-colors',
              value === tone ? 'border-foreground ring-2 ring-ring/40' : 'border-border',
            )}
            style={{ backgroundColor: chartToneVar(tone) }}
          />
        ))}
      </div>
    </div>
  );
}

/** Выбор иконки KPI-виджета (F1 #1466). */
export function IconPickerField({
  value,
  onPick,
}: {
  value: WidgetIcon;
  onPick: (icon: WidgetIcon) => void;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-muted-foreground">
        {ui.reports.kpi2.iconLabel}
      </label>
      <div className="grid grid-cols-7 gap-1.5">
        {widgetIconSchema.options.map((iconKey) => {
          const Icon = WIDGET_ICON_MAP[iconKey];
          return (
            <button
              key={iconKey}
              type="button"
              aria-label={iconKey}
              onClick={() => onPick(iconKey)}
              className={cn(
                'flex size-8 items-center justify-center rounded-lg border transition-colors',
                value === iconKey
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border bg-muted/40 text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="size-4" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Настройки BI-виджета (`kpi`, `chart`, `leaderboard`): готовые метрики, KPI 2.0, тип графика. */
export function BiMetricInspectorFields({
  widget,
  metricsCatalog,
  showPresetSelectors = true,
  onChange,
}: {
  widget: Extract<DashboardWidget, { kind: 'kpi' | 'chart' | 'leaderboard' }>;
  metricsCatalog: readonly DashboardMetricMeta[];
  showPresetSelectors?: boolean;
  onChange: (next: DashboardWidget) => void;
}) {
  const kindMetrics = metricsCatalog.filter((m) => m.supportedKinds.includes(widget.kind));
  const availableSources = [...new Set(kindMetrics.map((m) => m.source))];
  const sourceMetrics = kindMetrics.filter((m) => m.source === widget.source);

  return (
    <>
      {showPresetSelectors ? (
        <>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {ui.home.dashboard.inspector.fieldSource}
            </label>
            <Select
              value={widget.source}
              onValueChange={(value) => {
                const nextSource = value as DashboardSourceKind;
                const firstMetric = kindMetrics.find((m) => m.source === nextSource);
                if (!firstMetric) return;
                onChange({
                  ...widget,
                  source: nextSource,
                  metric: firstMetric.metric,
                  title: titleAfterMetricChange(widget, firstMetric.metric),
                  subtitle: subtitleAfterMetricChange(widget, firstMetric.metric),
                  ...(widget.kind === 'chart' && firstMetric.defaultChartType
                    ? { chartType: firstMetric.defaultChartType }
                    : {}),
                });
              }}
            >
              <SelectTrigger
                className="w-full"
                aria-label={ui.home.dashboard.inspector.fieldSource}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {availableSources.map((src) => (
                  <SelectItem key={src} value={src}>
                    {ui.home.dashboard.sources[src]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {ui.home.dashboard.inspector.fieldMetric}
            </label>
            <Select
              value={widget.metric}
              onValueChange={(value) => {
                const nextMetric = value as DashboardMetric;
                const meta = sourceMetrics.find((m) => m.metric === nextMetric);
                onChange({
                  ...widget,
                  metric: nextMetric,
                  title: titleAfterMetricChange(widget, nextMetric),
                  subtitle: subtitleAfterMetricChange(widget, nextMetric),
                  ...(widget.kind === 'chart' && meta?.defaultChartType
                    ? { chartType: meta.defaultChartType }
                    : {}),
                });
              }}
            >
              <SelectTrigger
                className="w-full"
                aria-label={ui.home.dashboard.inspector.fieldMetric}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {sourceMetrics.map((m) => (
                  <SelectItem key={m.metric} value={m.metric}>
                    {ui.home.dashboard.metrics[m.metric]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      ) : null}

      {widget.kind === 'chart' ? (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldChartType}
          </label>
          <Select
            value={widget.chartType}
            onValueChange={(value) => onChange({ ...widget, chartType: value as ChartType })}
          >
            <SelectTrigger
              className="w-full"
              aria-label={ui.home.dashboard.inspector.fieldChartType}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {chartTypeSchema.options.map((ct) => (
                <SelectItem key={ct} value={ct}>
                  {ui.home.dashboard.chartTypes[ct]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.home.dashboard.inspector.fieldPeriod}
        </label>
        <Select
          value={widget.period}
          onValueChange={(value) => onChange({ ...widget, period: value as WidgetPeriod })}
        >
          <SelectTrigger className="w-full" aria-label={ui.home.dashboard.inspector.fieldPeriod}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {widgetPeriodSchema.options.map((p) => (
              <SelectItem key={p} value={p}>
                {ui.home.dashboard.periods[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <TonePickerField value={widget.tone} onPick={(tone) => onChange({ ...widget, tone })} />

      {widget.kind === 'chart' ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {ui.home.dashboard.inspector.fieldShowLegend}
            </span>
            <Switch
              checked={
                widget.showLegend ?? (widget.chartType === 'donut' || widget.chartType === 'pie')
              }
              onCheckedChange={(checked) => onChange({ ...widget, showLegend: checked })}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {ui.reports.labels.showValues}
            </span>
            <Switch
              checked={widget.showValues === true}
              onCheckedChange={(checked) => onChange({ ...widget, showValues: checked })}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {ui.reports.kpi2.targetLabel}
            </label>
            <Input
              type="number"
              value={widget.targetValue ?? ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                onChange({
                  ...widget,
                  targetValue: raw === '' ? undefined : Number(raw),
                });
              }}
            />
          </div>
        </>
      ) : null}

      {widget.kind === 'leaderboard' ? (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldLimit}
          </label>
          <Input
            type="number"
            min={3}
            max={15}
            value={widget.limit}
            onChange={(e) =>
              onChange({ ...widget, limit: Math.max(3, Math.min(15, Number(e.target.value) || 6)) })
            }
          />
        </div>
      ) : null}

      {widget.kind === 'kpi' ? (
        <>
          <IconPickerField value={widget.icon} onPick={(icon) => onChange({ ...widget, icon })} />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {ui.reports.kpi2.showSparkline}
            </span>
            <Switch
              checked={widget.showSparkline === true}
              onCheckedChange={(checked) => onChange({ ...widget, showSparkline: checked })}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {ui.reports.kpi2.targetLabel}
            </label>
            <Input
              type="number"
              value={widget.targetValue ?? ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                onChange({ ...widget, targetValue: raw === '' ? undefined : Number(raw) });
              }}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              {ui.home.dashboard.inspector.fieldLinkTo}
            </label>
            <Input
              value={widget.linkTo ?? ''}
              placeholder="/tasks"
              onChange={(e) => onChange({ ...widget, linkTo: e.target.value || undefined })}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
