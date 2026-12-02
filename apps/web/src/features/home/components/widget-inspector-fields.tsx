import { Plus, Trash2 } from 'lucide-react';
import {
  chartToneSchema,
  chartTypeSchema,
  ui,
  widgetPeriodSchema,
  type ChartTone,
  type ChartType,
  type DashboardMetric,
  type DashboardMetricMeta,
  type DashboardSourceKind,
  type DashboardWidget,
  type WidgetPeriod,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { chartToneVar } from '../widgets/widget-icons.js';

/** Базовый класс нативных select-полей инспектора строго на токенах темы. */
export const INSPECTOR_SELECT_CLASS =
  'h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/30';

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
              'size-7 rounded-lg border transition-colors',
              value === tone ? 'border-foreground ring-2 ring-ring/40' : 'border-border',
            )}
            style={{ backgroundColor: chartToneVar(tone) }}
          />
        ))}
      </div>
    </div>
  );
}

/** BI-настройки источника, метрики, типа графика, периода и тона виджета. */
export function BiMetricInspectorFields({
  widget,
  metricsCatalog,
  onChange,
}: {
  widget: Extract<DashboardWidget, { kind: 'kpi' | 'chart' | 'leaderboard' }>;
  metricsCatalog: readonly DashboardMetricMeta[];
  onChange: (next: DashboardWidget) => void;
}) {
  const kindMetrics = metricsCatalog.filter((m) => m.supportedKinds.includes(widget.kind));
  const availableSources = [...new Set(kindMetrics.map((m) => m.source))];
  const sourceMetrics = kindMetrics.filter((m) => m.source === widget.source);

  return (
    <>
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.home.dashboard.inspector.fieldSource}
        </label>
        <select
          className={INSPECTOR_SELECT_CLASS}
          value={widget.source}
          onChange={(e) => {
            const nextSource = e.target.value as DashboardSourceKind;
            const firstMetric = kindMetrics.find((m) => m.source === nextSource);
            if (!firstMetric) return;
            onChange({
              ...widget,
              source: nextSource,
              metric: firstMetric.metric,
              ...(widget.kind === 'chart' && firstMetric.defaultChartType
                ? { chartType: firstMetric.defaultChartType }
                : {}),
            });
          }}
        >
          {availableSources.map((src) => (
            <option key={src} value={src}>
              {ui.home.dashboard.sources[src]}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.home.dashboard.inspector.fieldMetric}
        </label>
        <select
          className={INSPECTOR_SELECT_CLASS}
          value={widget.metric}
          onChange={(e) => {
            const nextMetric = e.target.value as DashboardMetric;
            const meta = sourceMetrics.find((m) => m.metric === nextMetric);
            onChange({
              ...widget,
              metric: nextMetric,
              ...(widget.kind === 'chart' && meta?.defaultChartType
                ? { chartType: meta.defaultChartType }
                : {}),
            });
          }}
        >
          {sourceMetrics.map((m) => (
            <option key={m.metric} value={m.metric}>
              {ui.home.dashboard.metrics[m.metric]}
            </option>
          ))}
        </select>
      </div>

      {widget.kind === 'chart' ? (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldChartType}
          </label>
          <select
            className={INSPECTOR_SELECT_CLASS}
            value={widget.chartType}
            onChange={(e) => onChange({ ...widget, chartType: e.target.value as ChartType })}
          >
            {chartTypeSchema.options.map((ct) => (
              <option key={ct} value={ct}>
                {ui.home.dashboard.chartTypes[ct]}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.home.dashboard.inspector.fieldPeriod}
        </label>
        <select
          className={INSPECTOR_SELECT_CLASS}
          value={widget.period}
          onChange={(e) => onChange({ ...widget, period: e.target.value as WidgetPeriod })}
        >
          {widgetPeriodSchema.options.map((p) => (
            <option key={p} value={p}>
              {ui.home.dashboard.periods[p]}
            </option>
          ))}
        </select>
      </div>

      <TonePickerField value={widget.tone} onPick={(tone) => onChange({ ...widget, tone })} />

      {widget.kind === 'chart' && widget.chartType === 'donut' ? (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldShowLegend}
          </span>
          <Switch
            checked={widget.showLegend !== false}
            onCheckedChange={(checked) => onChange({ ...widget, showLegend: checked })}
          />
        </div>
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
      ) : null}
    </>
  );
}

/** Редактор набора быстрых ссылок и числа колонок для виджета `quick_links`. */
export function QuickLinksInspectorFields({
  widget,
  onChange,
}: {
  widget: Extract<DashboardWidget, { kind: 'quick_links' }>;
  onChange: (next: DashboardWidget) => void;
}) {
  return (
    <div className="space-y-2.5">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.home.dashboard.inspector.fieldColumns}
        </label>
        <Input
          type="number"
          min={1}
          max={4}
          value={widget.columns}
          onChange={(e) =>
            onChange({
              ...widget,
              columns: Math.max(1, Math.min(4, Number(e.target.value) || 2)),
            })
          }
        />
      </div>
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">
          {ui.home.dashboard.inspector.fieldQuickLinks}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={widget.items.length >= 16}
          onClick={() =>
            onChange({
              ...widget,
              items: [
                ...widget.items,
                {
                  id: `ql-${crypto.randomUUID().slice(0, 6)}`,
                  label: ui.home.dashboard.inspector.defaultLinkLabel,
                  url: '/tasks',
                  icon: 'link',
                },
              ],
            })
          }
        >
          <Plus className="mr-1 size-3.5" />
          {ui.home.dashboard.inspector.addLink}
        </Button>
      </div>
      <div className="space-y-2">
        {widget.items.map((item, idx) => (
          <div key={item.id} className="space-y-1.5 rounded-lg border border-border p-2">
            <div className="flex items-center gap-1.5">
              <Input
                value={item.label}
                placeholder={ui.home.dashboard.inspector.linkLabelPlaceholder}
                onChange={(e) => {
                  const next = [...widget.items];
                  next[idx] = { ...item, label: e.target.value };
                  onChange({ ...widget, items: next });
                }}
              />
              <button
                type="button"
                aria-label={ui.home.dashboard.widgetDelete}
                onClick={() =>
                  onChange({
                    ...widget,
                    items: widget.items.filter((i) => i.id !== item.id),
                  })
                }
                className="flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-danger-soft hover:text-danger"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
            <Input
              value={item.url}
              placeholder={ui.home.dashboard.inspector.linkUrlPlaceholder}
              onChange={(e) => {
                const next = [...widget.items];
                next[idx] = { ...item, url: e.target.value };
                onChange({ ...widget, items: next });
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
