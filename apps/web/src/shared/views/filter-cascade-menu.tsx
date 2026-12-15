import { Check, ChevronRight } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { entityPickerRowClass } from '../ui/entity-picker-popover.js';
import type { FilterOption } from './list-filters.js';

export interface OptionGroupBucket {
  name: string;
  items: FilterOption[];
}

/** Группирует опции по полю `group`, сохраняя порядок появления групп. */
export function groupFilterOptions(options: readonly FilterOption[]): OptionGroupBucket[] {
  const map = new Map<string, FilterOption[]>();
  for (const opt of options) {
    const key = opt.group ?? '';
    const list = map.get(key) ?? [];
    list.push(opt);
    map.set(key, list);
  }
  return [...map.entries()].map(([name, items]) => ({ name, items }));
}

/**
 * Каскадное меню «Тип → Статусы» для `FilterCombobox` (#1319):
 * - левый список строго шириной с само поле ввода (список типов/групп);
 * - при наведении или клике по типу справа всплывает компактный подпопап со статусами только этого типа.
 */
export function FilterCascadeMenu({
  groups,
  value,
  onSelect,
}: {
  groups: readonly OptionGroupBucket[];
  value: string | undefined;
  onSelect: (next: string | undefined) => void;
}) {
  const selectedGroupName = useMemo(
    () => groups.find((g) => g.items.some((item) => item.value === value))?.name ?? null,
    [groups, value],
  );
  const [hoveredGroup, setHoveredGroup] = useState<string | null>(selectedGroupName);
  const [submenuTop, setSubmenuTop] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const activeGroupName = hoveredGroup ?? selectedGroupName;
  const activeBucket = useMemo(
    () => (activeGroupName ? groups.find((g) => g.name === activeGroupName) : undefined),
    [activeGroupName, groups],
  );

  const activateGroup = (name: string, el: HTMLElement | null) => {
    setHoveredGroup(name);
    if (el && listRef.current) {
      // Ставим правый подпопап ровно напротив наведённой строки (с учётом прокрутки списка типов).
      const top = Math.max(0, el.offsetTop - listRef.current.scrollTop - 4);
      setSubmenuTop(top);
    }
  };

  return (
    <div className="relative">
      <div
        ref={listRef}
        className="max-h-[min(16rem,var(--radix-popover-content-available-height))] overflow-y-auto p-1"
      >
        {value ? (
          <button
            type="button"
            onMouseEnter={() => setHoveredGroup(null)}
            onClick={() => onSelect(undefined)}
            className={cn(entityPickerRowClass(false), 'text-muted-foreground')}
          >
            <span className="min-w-0 flex-1 truncate">{ui.filters.any}</span>
          </button>
        ) : null}
        {groups.map((bucket) => {
          const isOpen = activeGroupName === bucket.name;
          const hasSelected = bucket.items.some((item) => item.value === value);
          return (
            <button
              key={bucket.name}
              type="button"
              onMouseEnter={(e) => activateGroup(bucket.name, e.currentTarget)}
              onFocus={(e) => activateGroup(bucket.name, e.currentTarget)}
              onClick={(e) => activateGroup(bucket.name, e.currentTarget)}
              aria-expanded={isOpen}
              className={cn(entityPickerRowClass(isOpen), 'justify-between')}
            >
              <span className="min-w-0 flex-1 truncate">{bucket.name}</span>
              <span className="flex shrink-0 items-center gap-1">
                {hasSelected ? <span className="size-1.5 rounded-full bg-primary" /> : null}
                <ChevronRight className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
              </span>
            </button>
          );
        })}
      </div>

      {/* Всплывающий правый подпопап ровно напротив стрелочки наведённого типа (pl-1 — hover-мост) */}
      {activeBucket ? (
        <div className="absolute left-full z-50 pl-1" style={{ top: `${submenuTop}px` }}>
          <div
            role="listbox"
            aria-label={activeBucket.name}
            className="max-h-[min(16rem,var(--radix-popover-content-available-height))] w-56 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md"
          >
            {activeBucket.items.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onSelect(opt.value)}
                className={cn(entityPickerRowClass(opt.value === value))}
              >
                <span className="min-w-0 flex-1 truncate">{opt.shortLabel ?? opt.label}</span>
                {opt.value === value ? (
                  <Check className="size-3.5 shrink-0" strokeWidth={1.75} />
                ) : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
