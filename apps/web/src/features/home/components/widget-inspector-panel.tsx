import { ArrowDown, ArrowUp, X } from 'lucide-react';
import {
  DASHBOARD_METRIC_CATALOG,
  ui,
  type DashboardSourcesResponse,
  type DashboardWidget,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import type { WidgetSizePreset } from '../model/use-dashboard-editor.js';
import {
  BiMetricInspectorFields,
  INSPECTOR_SELECT_CLASS,
  QuickLinksInspectorFields,
  TonePickerField,
} from './widget-inspector-fields.js';

const SIZE_PRESETS: readonly { preset: WidgetSizePreset; short: string; title: string }[] = [
  { preset: 'sm', short: 'S (3)', title: ui.home.dashboard.widgetSizeSmall },
  { preset: 'md', short: 'M (4)', title: ui.home.dashboard.widgetSizeMedium },
  { preset: 'lg', short: 'L (6)', title: ui.home.dashboard.widgetSizeLarge },
  { preset: 'full', short: '12', title: ui.home.dashboard.widgetSizeFull },
];

interface WidgetInspectorPanelProps {
  widget: DashboardWidget | null;
  sources: DashboardSourcesResponse | undefined;
  onChange: (next: DashboardWidget) => void;
  onResizePreset?: (id: string, preset: WidgetSizePreset) => void;
  onMoveStep?: (id: string, dir: 'up' | 'down') => void;
  onClose: () => void;
}

/**
 * Выдвижная правая панель-инспектор настройки выбранного виджета (#1201).
 * Обёртка смонтирована постоянно (`w-0` ↔ `w-[340px]`), чтобы открытие было
 * плавным с первого кадра после перезагрузки (канон `nodus-ui-style`).
 */
export function WidgetInspectorPanel({
  widget,
  sources,
  onChange,
  onResizePreset,
  onMoveStep,
  onClose,
}: WidgetInspectorPanelProps) {
  const open = widget !== null;
  const metricsCatalog = sources?.metrics ?? DASHBOARD_METRIC_CATALOG;
  const openChannels = sources?.openChannels ?? [];

  return (
    <aside
      aria-label={ui.home.dashboard.inspector.title}
      className={cn(
        'sticky top-2 z-20 shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-out',
        open ? 'w-[340px] opacity-100' : 'pointer-events-none w-0 opacity-0',
      )}
    >
      {widget ? (
        <div className="node-panel flex max-h-[calc(100vh-140px)] w-[340px] flex-col overflow-hidden bg-card">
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
                value={widget.title}
                maxLength={80}
                onChange={(e) => onChange({ ...widget, title: e.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {ui.home.dashboard.inspector.fieldSubtitle}
              </label>
              <Input
                value={widget.subtitle ?? ''}
                maxLength={160}
                onChange={(e) => onChange({ ...widget, subtitle: e.target.value || undefined })}
              />
            </div>

            {widget.kind === 'kpi' || widget.kind === 'chart' || widget.kind === 'leaderboard' ? (
              <BiMetricInspectorFields
                widget={widget}
                metricsCatalog={metricsCatalog}
                onChange={onChange}
              />
            ) : null}

            {widget.kind === 'news_feed' ? (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldChannel}
                  </label>
                  <select
                    className={INSPECTOR_SELECT_CLASS}
                    value={widget.channelId ?? ''}
                    onChange={(e) =>
                      onChange({ ...widget, channelId: e.target.value ? e.target.value : null })
                    }
                  >
                    <option value="">{ui.home.dashboard.inspector.fieldChannelAuto}</option>
                    {openChannels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.title}
                      </option>
                    ))}
                  </select>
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
            ) : null}

            {widget.kind === 'absences_today' ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {ui.home.dashboard.inspector.fieldShowUpcoming}
                </span>
                <Switch
                  checked={widget.showUpcoming}
                  onCheckedChange={(checked) => onChange({ ...widget, showUpcoming: checked })}
                />
              </div>
            ) : null}

            {widget.kind === 'birthdays' ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  {ui.home.dashboard.inspector.fieldDaysAhead}
                </label>
                <Input
                  type="number"
                  min={7}
                  max={31}
                  value={widget.daysAhead}
                  onChange={(e) =>
                    onChange({
                      ...widget,
                      daysAhead: Math.max(7, Math.min(31, Number(e.target.value) || 14)),
                    })
                  }
                />
              </div>
            ) : null}

            {widget.kind === 'banner' ? (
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
                <TonePickerField
                  value={widget.tone}
                  onPick={(tone) => onChange({ ...widget, tone })}
                />
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldActionLabel}
                  </label>
                  <Input
                    value={widget.actionLabel ?? ''}
                    maxLength={48}
                    onChange={(e) =>
                      onChange({ ...widget, actionLabel: e.target.value || undefined })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">
                    {ui.home.dashboard.inspector.fieldActionUrl}
                  </label>
                  <Input
                    value={widget.actionUrl ?? ''}
                    placeholder="/projects"
                    onChange={(e) =>
                      onChange({ ...widget, actionUrl: e.target.value || undefined })
                    }
                  />
                </div>
              </>
            ) : null}

            {widget.kind === 'quick_links' ? (
              <QuickLinksInspectorFields widget={widget} onChange={onChange} />
            ) : null}

            <div className="space-y-2.5 pt-2">
              <div className="text-label font-semibold tracking-[0.08em] uppercase text-muted-foreground">
                {ui.home.dashboard.inspector.sizeSection}
              </div>
              {onResizePreset ? (
                <div className="grid grid-cols-4 gap-1.5">
                  {SIZE_PRESETS.map((item) => (
                    <Button
                      key={item.preset}
                      type="button"
                      variant="outline"
                      size="sm"
                      title={item.title}
                      onClick={() => onResizePreset(widget.id, item.preset)}
                      className="h-7 px-1.5 font-mono text-xs"
                    >
                      {item.short}
                    </Button>
                  ))}
                </div>
              ) : null}
              {onMoveStep ? (
                <div className="grid grid-cols-2 gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onMoveStep(widget.id, 'up')}
                  >
                    <ArrowUp className="mr-1.5 size-3.5" />
                    {ui.home.dashboard.widgetMoveUp}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onMoveStep(widget.id, 'down')}
                  >
                    <ArrowDown className="mr-1.5 size-3.5" />
                    {ui.home.dashboard.widgetMoveDown}
                  </Button>
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">
                    {ui.home.dashboard.inspector.widthCols}
                  </label>
                  <Input
                    type="number"
                    min={2}
                    max={12}
                    value={widget.layout.w}
                    onChange={(e) => {
                      const w = Math.max(2, Math.min(12, Number(e.target.value) || 4));
                      onChange({
                        ...widget,
                        layout: { ...widget.layout, w, x: Math.min(widget.layout.x, 12 - w) },
                      });
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">
                    {ui.home.dashboard.inspector.heightRows}
                  </label>
                  <Input
                    type="number"
                    min={2}
                    max={20}
                    value={widget.layout.h}
                    onChange={(e) => {
                      const h = Math.max(2, Math.min(20, Number(e.target.value) || 4));
                      onChange({ ...widget, layout: { ...widget.layout, h } });
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
