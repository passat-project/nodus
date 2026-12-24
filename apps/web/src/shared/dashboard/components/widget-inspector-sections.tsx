import {
  ui,
  widgetPeriodSchema,
  type BiBuilderSchemaResponse,
  type DashboardSourcesResponse,
  type DashboardWidget,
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

import { WidgetInspectorBuilder } from './widget-inspector-builder.js';
import { TonePickerField } from './widget-inspector-fields.js';

const AUTO_CHANNEL_VALUE = '__auto__';

/** Секции настроек инспектора для `pivot`, `table`, `markdown`, `news_feed`, `absences_today`, `birthdays`, `banner`. */
export function WidgetInspectorKindSections({
  widget,
  builderSchema,
  openChannels,
  onChange,
}: {
  widget: DashboardWidget;
  builderSchema?: BiBuilderSchemaResponse;
  openChannels: DashboardSourcesResponse['openChannels'];
  onChange: (next: DashboardWidget) => void;
}) {
  if (widget.kind === 'pivot') {
    return (
      <>
        <WidgetInspectorBuilder
          query={widget.builderQuery}
          schema={builderSchema}
          showSeriesBy
          onChange={(builderQuery) => onChange({ ...widget, builderQuery })}
        />
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldPeriod}
          </label>
          <Select
            value={widget.period}
            onValueChange={(v) => onChange({ ...widget, period: v as WidgetPeriod })}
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
        <TonePickerField value={widget.tone} onPick={(tone) => onChange({ ...widget, tone })} />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {ui.reports.labels.showTotals}
          </span>
          <Switch
            checked={widget.showTotals}
            onCheckedChange={(checked) => onChange({ ...widget, showTotals: checked })}
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {ui.reports.labels.heatmapCells}
          </span>
          <Switch
            checked={widget.heatmapCells}
            onCheckedChange={(checked) => onChange({ ...widget, heatmapCells: checked })}
          />
        </div>
      </>
    );
  }

  if (widget.kind === 'table') {
    return (
      <>
        <WidgetInspectorBuilder
          query={widget.builderQuery}
          schema={builderSchema}
          showSeriesBy={false}
          showColumns
          onChange={(builderQuery) => onChange({ ...widget, builderQuery })}
        />
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldPeriod}
          </label>
          <Select
            value={widget.period}
            onValueChange={(v) => onChange({ ...widget, period: v as WidgetPeriod })}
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
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldLimit}
          </label>
          <Input
            type="number"
            min={5}
            max={50}
            value={widget.limit}
            onChange={(e) =>
              onChange({
                ...widget,
                limit: Math.max(5, Math.min(50, Number(e.target.value) || 10)),
              })
            }
          />
        </div>
      </>
    );
  }

  if (widget.kind === 'markdown') {
    return (
      <>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.reports.labels.markdownStyle}
          </label>
          <Select
            value={widget.variant}
            onValueChange={(v) => onChange({ ...widget, variant: v as 'note' | 'section_header' })}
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
            value={widget.body}
            onChange={(e) => onChange({ ...widget, body: e.target.value })}
            className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/30"
          />
        </div>
      </>
    );
  }

  if (widget.kind === 'news_feed') {
    return (
      <>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldChannel}
          </label>
          <Select
            value={widget.channelId ?? AUTO_CHANNEL_VALUE}
            onValueChange={(value) =>
              onChange({
                ...widget,
                channelId: value === AUTO_CHANNEL_VALUE ? null : value,
              })
            }
          >
            <SelectTrigger className="w-full" aria-label={ui.home.dashboard.inspector.fieldChannel}>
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
            value={widget.limit}
            onChange={(e) =>
              onChange({
                ...widget,
                limit: Math.max(3, Math.min(15, Number(e.target.value) || 5)),
              })
            }
          />
        </div>
      </>
    );
  }

  if (widget.kind === 'banner') {
    return (
      <>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldBannerBody}
          </label>
          <textarea
            rows={4}
            maxLength={1000}
            value={widget.body}
            onChange={(e) => onChange({ ...widget, body: e.target.value })}
            className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/30"
          />
        </div>
        <TonePickerField value={widget.tone} onPick={(tone) => onChange({ ...widget, tone })} />
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldActionLabel}
          </label>
          <Input
            value={widget.actionLabel ?? ''}
            maxLength={48}
            onChange={(e) => onChange({ ...widget, actionLabel: e.target.value || undefined })}
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.home.dashboard.inspector.fieldActionUrl}
          </label>
          <Input
            value={widget.actionUrl ?? ''}
            placeholder="/projects"
            onChange={(e) => onChange({ ...widget, actionUrl: e.target.value || undefined })}
          />
        </div>
      </>
    );
  }

  return null;
}
