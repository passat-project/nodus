import { Check, X } from 'lucide-react';
import { listsStrings, ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { sameFilterState, type FilterState } from './list-filters.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** Горизонтальная лента быстрых пресетов в верхней части шторки мобильных фильтров (#1283). */
export function MobileFilterPresetsStrip({
  presets,
  filters,
  onSelect,
}: {
  presets: readonly FilterPreset[];
  filters: FilterState;
  onSelect: (state: FilterState) => void;
}) {
  if (presets.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 border-b border-border/70 py-3">
      <div className="px-4">
        <NodeLabel label={ui.mobile.sheet.filtersPresetsTitle} />
      </div>
      <div
        data-no-scrollbar
        className="flex flex-nowrap items-center gap-2 overflow-x-auto px-4 pb-0.5"
      >
        {presets.map((preset) => {
          const active = sameFilterState(filters, preset.state);
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(preset.state)}
              className={cn(
                'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium whitespace-nowrap transition-colors',
                active
                  ? 'border-primary/40 bg-primary/12 text-primary'
                  : 'border-border bg-muted/40 text-foreground active:bg-accent',
              )}
            >
              {active ? <Check className="size-3.5 shrink-0" strokeWidth={2} /> : null}
              <span>{preset.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Секция удалённых атрибутов в шторке мобильных фильтров (позволяет сбросить устаревший фильтр). */
export function MobileFilterRemovedFields({
  fieldIds,
  onClear,
}: {
  fieldIds: readonly string[];
  onClear: (fieldId: string) => void;
}) {
  if (fieldIds.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 pt-3">
      <NodeLabel label={ui.filters.groupFields} />
      {fieldIds.map((fieldId) => (
        <div
          key={fieldId}
          className="flex h-10 items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 text-xs text-muted-foreground"
        >
          <span className="truncate line-through">{listsStrings.removedFieldLabel}</span>
          <button
            type="button"
            data-compact-btn=""
            onClick={() => onClear(fieldId)}
            aria-label={`${ui.filters.reset}: ${listsStrings.removedFieldLabel}`}
            className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground active:text-foreground"
          >
            <X className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      ))}
    </div>
  );
}
