import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';
import type { DashboardWidget, WidgetQueryPayload } from '@nodus/contracts';

import { CHART_PALETTE_VARS, chartToneVar } from './widget-icons.js';

const numberFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

type ChartWidgetConfig = Extract<DashboardWidget, { kind: 'chart' }>;
type ChartPayload = Extract<WidgetQueryPayload, { kind: 'chart' }>;

interface ChartWidgetProps {
  widget: ChartWidgetConfig;
  data: ChartPayload;
}

/** Тултип графика Recharts в токенах темы «Инструмент» (обе темы без хардкода). */
function NodusChartTooltip({
  active,
  payload,
  label,
  unit,
}: TooltipContentProps & { unit?: string }) {
  if (!active || !payload || payload.length === 0) return null;
  const first = payload[0];
  if (!first) return null;
  const title = label ?? first.name ?? '';
  const raw = first.value;
  const value =
    typeof raw === 'number'
      ? numberFormatter.format(raw)
      : Array.isArray(raw)
        ? raw.join(', ')
        : String(raw ?? '');
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground">
      <div className="font-medium text-foreground">{String(title)}</div>
      <div className="mt-0.5 font-mono font-semibold text-foreground tabular-nums">
        {value}
        {unit ? ` ${unit}` : ''}
      </div>
    </div>
  );
}

/**
 * Интерактивный BI-график на `recharts@3.11.3` (#1201): 5 визуализаций
 * (`bar`, `horizontal_bar`, `line`, `area`, `donut`) строго в colorblind-safe
 * палитре `--chart-1..6` и дизайн-токенах темы «Инструмент».
 */
export function ChartWidget({ widget, data }: ChartWidgetProps) {
  const color = chartToneVar(widget.tone);
  const unit = data.unit;
  const points = data.points;

  const axisStyle = {
    fontSize: 11,
    fontFamily: 'var(--font-mono)',
    fill: 'var(--muted-foreground)',
  };

  return (
    <div className="h-full w-full min-h-[140px]">
      <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={140} debounce={100}>
        {widget.chartType === 'donut' ? (
          <PieChart>
            <Tooltip content={(props) => <NodusChartTooltip {...props} unit={unit} />} />
            <Pie
              data={points}
              dataKey="value"
              nameKey="label"
              cx="50%"
              cy="50%"
              innerRadius="52%"
              outerRadius="78%"
              paddingAngle={2}
              stroke="none"
            >
              {points.map((entry, idx) => (
                <Cell
                  key={entry.key}
                  fill={
                    entry.tone
                      ? chartToneVar(entry.tone)
                      : CHART_PALETTE_VARS[idx % CHART_PALETTE_VARS.length]
                  }
                />
              ))}
            </Pie>
            {widget.showLegend !== false ? (
              <Legend
                iconType="circle"
                iconSize={8}
                wrapperStyle={{ fontSize: 12, color: 'var(--muted-foreground)' }}
              />
            ) : null}
          </PieChart>
        ) : widget.chartType === 'line' ? (
          <LineChart data={points} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={axisStyle} axisLine={false} tickLine={false} />
            <YAxis tick={axisStyle} axisLine={false} tickLine={false} />
            <Tooltip content={(props) => <NodusChartTooltip {...props} unit={unit} />} />
            <Line
              type="monotone"
              dataKey="value"
              stroke={color}
              strokeWidth={2}
              dot={{ r: 3, fill: color, strokeWidth: 0 }}
              activeDot={{ r: 5, fill: color }}
            />
          </LineChart>
        ) : widget.chartType === 'area' ? (
          <AreaChart data={points} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={axisStyle} axisLine={false} tickLine={false} />
            <YAxis tick={axisStyle} axisLine={false} tickLine={false} />
            <Tooltip content={(props) => <NodusChartTooltip {...props} unit={unit} />} />
            <Area
              type="monotone"
              dataKey="value"
              stroke={color}
              fill={color}
              fillOpacity={0.18}
              strokeWidth={2}
            />
          </AreaChart>
        ) : widget.chartType === 'horizontal_bar' ? (
          <BarChart
            data={points}
            layout="vertical"
            margin={{ top: 4, right: 16, left: 4, bottom: 0 }}
          >
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" horizontal={false} />
            <XAxis type="number" tick={axisStyle} axisLine={false} tickLine={false} />
            <YAxis
              type="category"
              dataKey="label"
              width={110}
              tick={{ fontSize: 12, fill: 'var(--foreground)' }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip content={(props) => <NodusChartTooltip {...props} unit={unit} />} />
            <Bar dataKey="value" fill={color} radius={[0, 4, 4, 0]} maxBarSize={22} />
          </BarChart>
        ) : (
          <BarChart data={points} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={axisStyle} axisLine={false} tickLine={false} />
            <YAxis tick={axisStyle} axisLine={false} tickLine={false} />
            <Tooltip content={(props) => <NodusChartTooltip {...props} unit={unit} />} />
            <Bar dataKey="value" fill={color} radius={[4, 4, 0, 0]} maxBarSize={36} />
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}
