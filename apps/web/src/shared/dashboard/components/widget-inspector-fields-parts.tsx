import {
  chartToneSchema,
  ui,
  widgetIconSchema,
  type ChartTone,
  type DashboardWidget,
  type WidgetIcon,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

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
              title={ui.reports.iconLabels[iconKey]}
              aria-label={ui.reports.iconLabels[iconKey]}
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

/** Дополнительные опции отображения для виджета-графика (легенда, значения, цель). */
export function ChartExtraInspectorFields({
  widget,
  onChange,
}: {
  widget: Extract<DashboardWidget, { kind: 'chart' }>;
  onChange: (next: DashboardWidget) => void;
}) {
  return (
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
  );
}

/** Дополнительные настройки KPI-виджета (иконка, спарклайн, цель, ссылка). */
export function KpiExtraInspectorFields({
  widget,
  onChange,
}: {
  widget: Extract<DashboardWidget, { kind: 'kpi' }>;
  onChange: (next: DashboardWidget) => void;
}) {
  return (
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
  );
}
