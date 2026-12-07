import { useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { listsStrings, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge, AbsenceStatusCompact } from '../absences/absence-badge.js';
import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import type { FilterPanelExt } from './filter-panel.js';
import {
  isActiveFilter,
  sameFilterState,
  type FilterFieldDef,
  type FilterState,
  type FilterValue,
} from './list-filters.js';
import { MobileFilterField } from './mobile-filter-field.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';

/** Порог количества вариантов, начиная с которого в drill-down списке показывается поиск. */
const SEARCH_THRESHOLD = 6;

export interface MobileFilterSheetProps<T> {
  /** Открыта ли шторка фильтров. */
  open: boolean;
  /** Изменение видимости шторки. */
  onOpenChange: (open: boolean) => void;
  /** Состояние строки инструментов и фильтров. */
  toolbar: ListToolbarState;
  /** Реестр полей фильтра. */
  defs: FilterFieldDef<T>[];
  /** Встроенные пресеты. */
  builtinPresets: FilterPreset[];
  /** Опциональное расширение (сброс / удалённые атрибуты). */
  ext?: FilterPanelExt;
}

/**
 * Полноширинная мобильная шторка фильтров (`< 768px`, #1283) по best practices
 * Pencil & Paper / Material 3 / iOS HIG:
 * - строго одноколоночная раскладка (без 2-колоночного десктопного сплита);
 * - быстрые пресеты сверху горизонтальной лентой чипов без обрезки текста;
 * - подпись НАД каждым полем, контролы 100% ширины и высоты ≥ 44px;
 * - выбор из списков и сотрудников через встроенный drill-down экран с поиском
 *   (никаких вложенных поповеров поверх шторки);
 * - липкий футер «Сбросить» + «Готово» в зоне большого пальца.
 */
export function MobileFilterSheet<T>(props: MobileFilterSheetProps<T>) {
  return props.open ? <MobileFilterContents {...props} /> : null;
}

function MobileFilterContents<T>({
  open,
  onOpenChange,
  toolbar: applied,
  defs,
  builtinPresets,
  ext,
}: MobileFilterSheetProps<T>) {
  const [drillDefId, setDrillDefId] = useState<string | null>(null);
  const [optionQuery, setOptionQuery] = useState('');
  const [filters, setFilters] = useState<FilterState>(() => ({ ...applied.filters }));
  const [resetExt, setResetExt] = useState(false);
  const toolbar = {
    filters,
    presets: applied.presets,
    setFilters,
    setFilter: (id: string, value: FilterValue) =>
      setFilters((current) => {
        const next = { ...current };
        if (isActiveFilter(value)) next[id] = value;
        else delete next[id];
        return next;
      }),
  };

  const visibleDefs = defs.filter((d) => !d.hidden);
  const allPresets = [...builtinPresets, ...toolbar.presets];
  const drillDef = drillDefId ? (visibleDefs.find((d) => d.id === drillDefId) ?? null) : null;
  const hasAnyActive =
    defs.some((d) => isActiveFilter(toolbar.filters[d.id])) ||
    (ext?.removedFieldIds?.length ?? 0) > 0;

  /** Закрытие шторки со сбросом вложенного drill-down экрана. */
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setDrillDefId(null);
      setOptionQuery('');
    }
    onOpenChange(nextOpen);
  };

  /** Выход из drill-down экрана обратно к параметрам фильтра. */
  const exitDrill = () => {
    setDrillDefId(null);
    setOptionQuery('');
  };

  const renderDrillDown = (def: FilterFieldDef<T>) => {
    const options = def.options ?? [];
    const showSearch = def.type === 'person' || options.length > SEARCH_THRESHOLD;
    const q = optionQuery.trim().toLowerCase();
    const filtered = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
    const currentValue = typeof toolbar.filters[def.id] === 'string' ? toolbar.filters[def.id] : '';

    return (
      <div className="flex flex-col">
        <div className="sticky top-0 z-10 flex flex-col gap-2 bg-card px-4 py-2.5 empty:hidden">
          {showSearch ? (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={optionQuery}
                onChange={(e) => setOptionQuery(e.target.value)}
                placeholder={ui.common.search}
                aria-label={ui.common.search}
                className="h-10 rounded-xl pr-9 pl-9 text-sm"
              />
              {optionQuery ? (
                <button
                  type="button"
                  onClick={() => setOptionQuery('')}
                  aria-label={ui.filters.reset}
                  className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded text-muted-foreground"
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-0.5 p-2">
          {!q ? (
            <button
              type="button"
              role="option"
              aria-selected={!currentValue}
              onClick={() => {
                toolbar.setFilter(def.id, undefined);
                exitDrill();
              }}
              className={cn(
                'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
                !currentValue ? 'bg-accent/55 font-medium text-foreground' : 'text-foreground',
              )}
            >
              <span className="min-w-0 flex-1">{ui.filters.any}</span>
              {!currentValue ? <Check className="size-4 shrink-0 text-primary" /> : null}
            </button>
          ) : null}

          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              {ui.filters.notFound}
            </p>
          ) : (
            filtered.map((option) => {
              const selected = currentValue === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    toolbar.setFilter(def.id, option.value);
                    exitDrill();
                  }}
                  className={cn(
                    'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent',
                    selected ? 'bg-accent/55 font-medium text-foreground' : 'text-foreground',
                  )}
                >
                  {option.avatarUrl !== undefined ? (
                    <PersonAvatar
                      name={option.label}
                      avatarUrl={option.avatarUrl}
                      decorative
                      className="size-7 shrink-0"
                    />
                  ) : null}
                  <span className="min-w-0 flex-1 break-words">{option.label}</span>
                  {option.avatarUrl !== undefined ? <AbsenceBadge userId={option.value} /> : null}
                  {option.avatarUrl !== undefined ? (
                    <AbsenceStatusCompact userId={option.value} />
                  ) : null}
                  {selected ? <Check className="size-4 shrink-0 text-primary" /> : null}
                </button>
              );
            })
          )}
        </div>
      </div>
    );
  };

  const footer = (
    <div className="flex items-center gap-2.5">
      <Button
        type="button"
        variant="outline"
        disabled={!hasAnyActive}
        className="h-11 px-4"
        onClick={() => {
          setFilters({});
          setResetExt(true);
        }}
      >
        {ui.filters.reset}
      </Button>
      <Button
        type="button"
        className="h-11 flex-1"
        onClick={() => {
          if (resetExt) ext?.onReset?.();
          applied.setFilters(filters);
          handleOpenChange(false);
        }}
      >
        {ui.mobile.sheet.filtersDone}
      </Button>
    </div>
  );

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={handleOpenChange}
      title={ui.mobile.sheet.filtersTitle}
      footer={footer}
    >
      {/* Выбор значения — отдельный лист поверх фильтров: закрытие снимает только его. */}
      <AdaptiveSheet
        open={drillDef !== null}
        onOpenChange={(next) => (next ? undefined : exitDrill())}
        title={drillDef?.label ?? ''}
      >
        {drillDef ? renderDrillDown(drillDef) : null}
      </AdaptiveSheet>
      {
        <div className="flex flex-col">
          {/* Быстрые фильтры (пресеты): горизонтальная лента чипов без обрезки */}
          {allPresets.length > 0 ? (
            <div className="flex flex-col gap-2 border-b border-border/70 py-3">
              <div className="px-4">
                <NodeLabel label={ui.mobile.sheet.filtersPresetsTitle} />
              </div>
              <div
                data-no-scrollbar
                className="flex flex-nowrap items-center gap-2 overflow-x-auto px-4 pb-0.5"
              >
                {allPresets.map((preset) => {
                  const active = sameFilterState(toolbar.filters, preset.state);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toolbar.setFilters(preset.state)}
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
          ) : null}

          {/* Одноколоночная форма параметров фильтра */}
          <div className="flex flex-col gap-1 px-4 py-2">
            {visibleDefs.map((def, index) => {
              const newGroup =
                def.group !== undefined && def.group !== visibleDefs[index - 1]?.group;
              return (
                <div key={def.id} className="flex flex-col gap-3">
                  {newGroup ? (
                    <div className={cn(index > 0 && 'pt-3')}>
                      <NodeLabel label={def.group!} />
                    </div>
                  ) : null}
                  <MobileFilterField
                    def={def}
                    value={toolbar.filters[def.id]}
                    onChange={(v) => toolbar.setFilter(def.id, v)}
                    onOpenSelect={() => {
                      setOptionQuery('');
                      setDrillDefId(def.id);
                    }}
                  />
                </div>
              );
            })}

            {(ext?.removedFieldIds?.length ?? 0) > 0 ? (
              <div className="flex flex-col gap-2 pt-3">
                <NodeLabel label={ui.filters.groupFields} />
                {ext!.removedFieldIds!.map((fieldId) => (
                  <div
                    key={fieldId}
                    className="flex h-10 items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 text-xs text-muted-foreground"
                  >
                    <span className="truncate line-through">{listsStrings.removedFieldLabel}</span>
                    <button
                      type="button"
                      onClick={() => toolbar.setFilter(fieldId, undefined)}
                      aria-label={`${ui.filters.reset}: ${listsStrings.removedFieldLabel}`}
                      className="flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground active:text-foreground"
                    >
                      <X className="size-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      }
    </AdaptiveSheet>
  );
}
