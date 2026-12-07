import { useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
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
  type FilterFieldDef,
  type FilterState,
  type FilterValue,
} from './list-filters.js';
import { MobileFilterField } from './mobile-filter-field.js';
import { MobileFilterPresetsStrip, MobileFilterRemovedFields } from './mobile-filter-parts.js';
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
export function MobileFilterSheet<T>({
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
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setFilters({ ...applied.filters });
      setResetExt(false);
      setDrillDefId(null);
      setOptionQuery('');
    }
  }
  const toolbar = {
    filters,
    presets: applied.presets,
    setFilters: (next: FilterState) => {
      setResetExt(false);
      setFilters(next);
    },
    setFilter: (id: string, value: FilterValue) => {
      setResetExt(false);
      setFilters((current) => {
        const next = { ...current };
        if (isActiveFilter(value)) next[id] = value;
        else delete next[id];
        return next;
      });
    },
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
        <div className="sticky top-0 z-10 flex flex-col gap-2 bg-popover px-4 py-2.5 empty:hidden">
          {showSearch ? (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={optionQuery}
                onChange={(e) => setOptionQuery(e.target.value)}
                placeholder={ui.common.search}
                aria-label={ui.common.search}
                className="h-10 rounded-xl pr-10 pl-9 text-base"
              />
              {optionQuery ? (
                <button
                  type="button"
                  data-compact-btn=""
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

        <div role="listbox" aria-label={def.label} className="flex flex-col gap-0.5 p-2">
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
      {/* Выбор значения — вложенный лист поверх фильтров без двойного затемнения. */}
      <AdaptiveSheet
        open={drillDef !== null}
        onOpenChange={(next) => (next ? undefined : exitDrill())}
        title={drillDef?.label ?? ''}
        overlay={false}
      >
        {drillDef ? renderDrillDown(drillDef) : null}
      </AdaptiveSheet>
      {
        <div className="flex flex-col">
          <MobileFilterPresetsStrip
            presets={allPresets}
            filters={toolbar.filters}
            onSelect={toolbar.setFilters}
          />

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

            <MobileFilterRemovedFields
              fieldIds={ext?.removedFieldIds ?? []}
              onClear={(fieldId) => toolbar.setFilter(fieldId, undefined)}
            />
          </div>
        </div>
      }
    </AdaptiveSheet>
  );
}
