import { ArrowDown, ArrowUp } from 'lucide-react';
import { ui, type DashboardWidget } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

import { getWidgetMinSize } from '../model/grid-layout-engine.js';
import type { WidgetSizePreset } from '../model/use-dashboard-editor.js';

const SIZE_PRESETS: readonly { preset: WidgetSizePreset; short: string; title: string }[] = [
  { preset: 'sm', short: 'S (3)', title: ui.home.dashboard.widgetSizeSmall },
  { preset: 'md', short: 'M (4)', title: ui.home.dashboard.widgetSizeMedium },
  { preset: 'lg', short: 'L (6)', title: ui.home.dashboard.widgetSizeLarge },
  { preset: 'xl', short: 'XL (8)', title: ui.home.dashboard.widgetSizeXL },
  { preset: 'full', short: '12', title: ui.home.dashboard.widgetSizeFull },
];

const HEIGHT_PRESETS: readonly { h: number; label: string }[] = [
  { h: 3, label: ui.reports.filters.heightCompact },
  { h: 6, label: ui.reports.filters.heightMedium },
  { h: 9, label: ui.reports.filters.heightTall },
  { h: 12, label: ui.reports.filters.heightPoster },
];

interface WidgetInspectorSizeProps {
  widget: DashboardWidget;
  onChange: (next: DashboardWidget) => void;
  onResizePreset?: (id: string, preset: WidgetSizePreset) => void;
  onMoveStep?: (id: string, dir: 'up' | 'down') => void;
}

/** Секция геометрии виджета: пресеты ширины, WCAG-сдвиг и ручные колонки/строки (#1201, #1466). */
export function WidgetInspectorSize({
  widget,
  onChange,
  onResizePreset,
  onMoveStep,
}: WidgetInspectorSizeProps) {
  const { minW, minH } = getWidgetMinSize(widget.kind);
  return (
    <div className="space-y-2.5 border-t border-border pt-3">
      <div className="text-label font-semibold tracking-[0.08em] uppercase text-muted-foreground">
        {ui.home.dashboard.inspector.sizeSection}
      </div>
      {onResizePreset ? (
        <div className="grid grid-cols-5 gap-1.5">
          {SIZE_PRESETS.map((item) => (
            <Button
              key={item.preset}
              type="button"
              variant="ghost"
              size="sm"
              title={item.title}
              onClick={() => onResizePreset(widget.id, item.preset)}
              className="h-8 border border-border px-1.5 font-mono text-xs"
            >
              {item.short}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="space-y-1">
        <div className="text-xs text-muted-foreground">{ui.reports.filters.heightPresetsLabel}</div>
        <div className="grid grid-cols-4 gap-1.5">
          {HEIGHT_PRESETS.map((item) => (
            <Button
              key={item.h}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                onChange({
                  ...widget,
                  layout: { ...widget.layout, h: Math.max(minH, item.h) },
                })
              }
              className="h-7 border border-border px-1 text-[11px]"
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>
      {onMoveStep ? (
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="border border-border"
            onClick={() => onMoveStep(widget.id, 'up')}
          >
            <ArrowUp className="mr-1.5 size-4" />
            {ui.home.dashboard.widgetMoveUp}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="border border-border"
            onClick={() => onMoveStep(widget.id, 'down')}
          >
            <ArrowDown className="mr-1.5 size-4" />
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
            min={minW}
            max={12}
            value={widget.layout.w}
            onChange={(e) => {
              const w = Math.max(minW, Math.min(12, Number(e.target.value) || 4));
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
            min={minH}
            max={20}
            value={widget.layout.h}
            onChange={(e) => {
              const h = Math.max(minH, Math.min(20, Number(e.target.value) || 4));
              onChange({ ...widget, layout: { ...widget.layout, h } });
            }}
          />
        </div>
      </div>
    </div>
  );
}
