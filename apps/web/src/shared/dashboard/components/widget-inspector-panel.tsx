import { X } from 'lucide-react';
import {
  DASHBOARD_METRIC_CATALOG,
  ui,
  type BiBuilderQuery,
  type BiBuilderSchemaResponse,
  type DashboardSourcesResponse,
  type DashboardWidget,
  type WidgetDataMode,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { DRAWER_WIDTH_OPACITY_TRANSITION, usePresenceValue } from '../../ui/panel/drawer-motion.js';
import { SwitchRow } from '../../ui/panel/panel-kit.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../ui/segmented-control.js';
import type { WidgetSizePreset } from '../model/use-dashboard-editor.js';
import { WidgetInspectorBuilder } from './widget-inspector-builder.js';
import { BiMetricInspectorFields } from './widget-inspector-fields.js';
import { WidgetInspectorMedia } from './widget-inspector-media.js';
import { WidgetInspectorKindSections } from './widget-inspector-sections.js';
import { WidgetInspectorSize } from './widget-inspector-size.js';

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

            {shownWidget.kind === 'media' ? (
              <WidgetInspectorMedia widget={shownWidget} onChange={onChange} />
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

            {shownWidget.kind === 'calendar_today' ? (
              <SwitchRow
                title={ui.calendar.meetings.widget.showBookings}
                checked={shownWidget.showResourceBookings ?? true}
                onChange={(checked) => onChange({ ...shownWidget, showResourceBookings: checked })}
              />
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

            <WidgetInspectorKindSections
              widget={shownWidget}
              builderSchema={builderSchema}
              openChannels={openChannels}
              onChange={onChange}
            />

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
