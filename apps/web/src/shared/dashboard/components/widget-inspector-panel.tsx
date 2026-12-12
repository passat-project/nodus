import { X } from 'lucide-react';
import {
  DASHBOARD_METRIC_CATALOG,
  ui,
  widgetPeriodSchema,
  type BiBuilderQuery,
  type BiBuilderSchemaResponse,
  type DashboardSourcesResponse,
  type DashboardWidget,
  type WidgetDataMode,
  type WidgetPeriod,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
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

import { DRAWER_WIDTH_OPACITY_TRANSITION, usePresenceValue } from '../../ui/panel/drawer-motion.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../ui/segmented-control.js';
import type { WidgetSizePreset } from '../model/use-dashboard-editor.js';
import { WidgetInspectorBuilder } from './widget-inspector-builder.js';
import { BiMetricInspectorFields, TonePickerField } from './widget-inspector-fields.js';
import { WidgetInspectorMedia } from './widget-inspector-media.js';
import { WidgetInspectorSize } from './widget-inspector-size.js';

const AUTO_CHANNEL_VALUE = '__auto__';

const DATA_MODE_OPTIONS: readonly { value: WidgetDataMode; label: string }[] = [
  { value: 'preset', label: ui.reports.builder.modePreset },
  { value: 'builder', label: ui.reports.builder.modeBuilder },
];

const DEFAULT_BUILDER_QUERY: BiBuilderQuery = {
  entity: 'tasks',
  measures: [{ fn: 'count' }],
  groupBy: { field: 'status' },
  where: [],
  sortBy: 'value_desc',
  limit: 12,
};

interface WidgetInspectorPanelProps {
  widget: DashboardWidget | null;
  sources: DashboardSourcesResponse | undefined;
  builderSchema?: BiBuilderSchemaResponse;
  onChange: (next: DashboardWidget) => void;
  onResizePreset?: (id: string, preset: WidgetSizePreset) => void;
  onMoveStep?: (id: string, dir: 'up' | 'down') => void;
  onClose: () => void;
}

/**
 * Выдвижная правая панель-инспектор настройки выбранного виджета (#1201, #1466):
 * поддерживает все 11 видов виджетов, двухуровневый выбор (`Готовый показатель | Конструктор`),
 * медиа-галерею, Markdown и геометрию.
 */
export function WidgetInspectorPanel({
  widget,
  sources,
  builderSchema,
  onChange,
  onResizePreset,
  onMoveStep,
  onClose,
}: WidgetInspectorPanelProps) {
  const open = widget !== null;
  const shownWidget = usePresenceValue(widget);
  const metricsCatalog = sources?.metrics ?? DASHBOARD_METRIC_CATALOG;
  const openChannels = sources?.openChannels ?? [];

  return (
    <aside
      aria-label={ui.home.dashboard.inspector.title}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'sticky top-2 z-20 shrink-0 overflow-hidden print:hidden',
        DRAWER_WIDTH_OPACITY_TRANSITION,
        open ? 'w-[360px] opacity-100' : 'pointer-events-none w-0 opacity-0',
      )}
    >
      {shownWidget ? (
        <div className="node-panel flex max-h-[calc(100vh-140px)] w-[360px] flex-col overflow-hidden bg-card">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
            <span className="text-sm font-semibold text-foreground">
              {ui.home.dashboard.inspector.title}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.home.dashboard.inspector.close}
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {ui.home.dashboard.inspector.fieldTitle}
              </label>
              <Input
                value={shownWidget.title}
                maxLength={80}
                onChange={(e) => onChange({ ...shownWidget, title: e.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {ui.home.dashboard.inspector.fieldSubtitle}
              </label>
              <Input
                value={shownWidget.subtitle ?? ''}
                maxLength={160}
                onChange={(e) =>
                  onChange({ ...shownWidget, subtitle: e.target.value || undefined })
                }
              />
            </div>

            {shownWidget.kind === 'kpi' ||
            shownWidget.kind === 'chart' ||
            shownWidget.kind === 'leaderboard' ? (
              <>
                <SegmentedControl
                  value={shownWidget.dataMode ?? 'preset'}
                  options={DATA_MODE_OPTIONS}
                  onChange={(mode) =>
                    onChange({
                      ...shownWidget,
                      dataMode: mode,
                      ...(mode === 'builder' && !shownWidget.builderQuery
                        ? { builderQuery: DEFAULT_BUILDER_QUERY }
                        : {}),
                    })
                  }
                  ariaLabel={ui.reports.aria.dataModeGroup}
                  activeClassName={SEGMENTED_ACTIVE_TONAL}
                  layout="grid"
                  size="sm"
                />

                {shownWidget.dataMode === 'builder' ? (
                  <WidgetInspectorBuilder
                    query={shownWidget.builderQuery ?? DEFAULT_BUILDER_QUERY}
                    schema={builderSchema}
                    showSeriesBy={shownWidget.kind === 'chart'}
                    onChange={(builderQuery) => onChange({ ...shownWidget, builderQuery })}
                  />
                ) : null}

                <BiMetricInspectorFields
                  widget={shownWidget}
                  metricsCatalog={metricsCatalog}
                  showPresetSelectors={shownWidget.dataMode !== 'builder'}
                  onChange={onChange}
                />
              </>
            ) : null}

            {shownWidget.kind === 'pivot' ? (
              <>
                <WidgetInspectorBuilder
                  query={shownWidget.builderQuery}
                  schema={builderSchema}
                  showSeriesBy
                  onChange={(builderQuery) => onChange({ ...shownWidget, builderQuery })}
                />
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldPeriod}
                  </label>
                  <Select
                    value={shownWidget.period}
                    onValueChange={(v) => onChange({ ...shownWidget, period: v as WidgetPeriod })}
                  >
                    <SelectTrigger className="w-full">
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
                <TonePickerField
                  value={shownWidget.tone}
                  onPick={(tone) => onChange({ ...shownWidget, tone })}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {ui.reports.labels.showTotals}
                  </span>
                  <Switch
                    checked={shownWidget.showTotals}
                    onCheckedChange={(checked) => onChange({ ...shownWidget, showTotals: checked })}
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {ui.reports.labels.heatmapCells}
                  </span>
                  <Switch
                    checked={shownWidget.heatmapCells}
                    onCheckedChange={(checked) =>
                      onChange({ ...shownWidget, heatmapCells: checked })
                    }
                  />
                </div>
              </>
            ) : null}

            {shownWidget.kind === 'table' ? (
              <>
                <WidgetInspectorBuilder
                  query={shownWidget.builderQuery}
                  schema={builderSchema}
                  showSeriesBy={false}
                  showColumns
                  onChange={(builderQuery) => onChange({ ...shownWidget, builderQuery })}
                />
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldLimit}
                  </label>
                  <Input
                    type="number"
                    min={5}
                    max={50}
                    value={shownWidget.limit}
                    onChange={(e) =>
                      onChange({
                        ...shownWidget,
                        limit: Math.max(5, Math.min(50, Number(e.target.value) || 10)),
                      })
                    }
                  />
                </div>
              </>
            ) : null}

            {shownWidget.kind === 'markdown' ? (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.reports.labels.markdownStyle}
                  </label>
                  <Select
                    value={shownWidget.variant}
                    onValueChange={(v) =>
                      onChange({ ...shownWidget, variant: v as 'note' | 'section_header' })
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="note">{ui.reports.labels.markdownNote}</SelectItem>
                      <SelectItem value="section_header">
                        {ui.reports.labels.markdownSectionHeader}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.reports.labels.markdownBody}
                  </label>
                  <textarea
                    rows={6}
                    maxLength={4000}
                    value={shownWidget.body}
                    onChange={(e) => onChange({ ...shownWidget, body: e.target.value })}
                    className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/30"
                  />
                </div>
              </>
            ) : null}

            {shownWidget.kind === 'media' ? (
              <WidgetInspectorMedia widget={shownWidget} onChange={onChange} />
            ) : null}

            {shownWidget.kind === 'news_feed' ? (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldChannel}
                  </label>
                  <Select
                    value={shownWidget.channelId ?? AUTO_CHANNEL_VALUE}
                    onValueChange={(value) =>
                      onChange({
                        ...shownWidget,
                        channelId: value === AUTO_CHANNEL_VALUE ? null : value,
                      })
                    }
                  >
                    <SelectTrigger
                      className="w-full"
                      aria-label={ui.home.dashboard.inspector.fieldChannel}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value={AUTO_CHANNEL_VALUE}>
                        {ui.home.dashboard.inspector.fieldChannelAuto}
                      </SelectItem>
                      {openChannels.map((ch) => (
                        <SelectItem key={ch.id} value={ch.id}>
                          {ch.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldLimit}
                  </label>
                  <Input
                    type="number"
                    min={3}
                    max={15}
                    value={shownWidget.limit}
                    onChange={(e) =>
                      onChange({
                        ...shownWidget,
                        limit: Math.max(3, Math.min(15, Number(e.target.value) || 5)),
                      })
                    }
                  />
                </div>
              </>
            ) : null}

            {shownWidget.kind === 'absences_today' ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {ui.home.dashboard.inspector.fieldShowUpcoming}
                </span>
                <Switch
                  checked={shownWidget.showUpcoming}
                  onCheckedChange={(checked) => onChange({ ...shownWidget, showUpcoming: checked })}
                />
              </div>
            ) : null}

            {shownWidget.kind === 'birthdays' ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  {ui.home.dashboard.inspector.fieldDaysAhead}
                </label>
                <Input
                  type="number"
                  min={7}
                  max={31}
                  value={shownWidget.daysAhead}
                  onChange={(e) =>
                    onChange({
                      ...shownWidget,
                      daysAhead: Math.max(7, Math.min(31, Number(e.target.value) || 14)),
                    })
                  }
                />
              </div>
            ) : null}

            {shownWidget.kind === 'banner' ? (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldBannerBody}
                  </label>
                  <textarea
                    rows={4}
                    maxLength={1000}
                    value={shownWidget.body}
                    onChange={(e) => onChange({ ...shownWidget, body: e.target.value })}
                    className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/30"
                  />
                </div>
                <TonePickerField
                  value={shownWidget.tone}
                  onPick={(tone) => onChange({ ...shownWidget, tone })}
                />
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldActionLabel}
                  </label>
                  <Input
                    value={shownWidget.actionLabel ?? ''}
                    maxLength={48}
                    onChange={(e) =>
                      onChange({ ...shownWidget, actionLabel: e.target.value || undefined })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldActionUrl}
                  </label>
                  <Input
                    value={shownWidget.actionUrl ?? ''}
                    placeholder="/projects"
                    onChange={(e) =>
                      onChange({ ...shownWidget, actionUrl: e.target.value || undefined })
                    }
                  />
                </div>
              </>
            ) : null}

            <WidgetInspectorSize
              widget={shownWidget}
              onChange={onChange}
              onResizePreset={onResizePreset}
              onMoveStep={onMoveStep}
            />
          </div>
        </div>
      ) : null}
    </aside>
  );
}
