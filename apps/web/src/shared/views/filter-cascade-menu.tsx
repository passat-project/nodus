import { Check, ChevronRight } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  /** Именованные группы (типы задач/проектов/писем) для левого списка каскада. */
  const namedGroups = useMemo(() => groups.filter((g) => g.name.length > 0), [groups]);
  /** Внегрупповые опции (например, стадии архивных/скрытых типов из `extraStages`), не ломающие каскад. */
  const ungroupedItems = useMemo(
    () => groups.filter((g) => g.name.length === 0).flatMap((g) => g.items),
    [groups],
  );
  /** Имя группы, содержащей текущее выбранное значение, для первичного раскрытия подпопапа. */
  const selectedGroupName = useMemo(
    () => namedGroups.find((g) => g.items.some((item) => item.value === value))?.name ?? null,
    [namedGroups, value],
  );
  /** `undefined` — пользователь ещё не наводил на строку (держим `selectedGroupName`); `null` — явный уход с групп. */
  const [hoveredGroup, setHoveredGroup] = useState<string | null | undefined>(undefined);
  const [submenuTop, setSubmenuTop] = useState(0);
  /** Открывать ли подпопап влево (`right-full`), если справа у края экрана не хватает места. */
  const [flipLeft, setFlipLeft] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const activeGroupName = hoveredGroup === undefined ? selectedGroupName : hoveredGroup;
  const activeBucket = useMemo(
    () => (activeGroupName ? namedGroups.find((g) => g.name === activeGroupName) : undefined),
    [activeGroupName, namedGroups],
  );

  /** Пересчитывает сторону открытия подпопапа, чтобы он не уходил за край viewport. */
  const updateSide = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    // `w-56` при `1rem = 20px` (ui-scale) занимает ~280px + отступ 16px.
    const fitsRight = window.innerWidth - rect.right >= 296;
    const fitsLeft = rect.left >= 296;
    setFlipLeft(!fitsRight && fitsLeft);
  };

  useLayoutEffect(() => {
    if (activeBucket) updateSide();
  }, [activeBucket]);

  /** Активирует подпопап группы и позиционирует его ровно напротив строки типа. */
  const activateGroup = (name: string, el: HTMLElement | null) => {
    setHoveredGroup(name);
    updateSide();
    if (el && listRef.current) {
      // Ставим правый подпопап ровно напротив наведённой строки (с учётом прокрутки списка типов).
      const top = Math.max(0, el.offsetTop - listRef.current.scrollTop - 4);
      setSubmenuTop(top);
    }
  };

  return (
    <div ref={rootRef} className="relative">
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
        {namedGroups.map((bucket) => {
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
        {ungroupedItems.length > 0 ? (
          <div className="mt-1 border-t border-border/60 pt-1">
            {ungroupedItems.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onMouseEnter={() => setHoveredGroup(null)}
                onFocus={() => setHoveredGroup(null)}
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
        ) : null}
      </div>

      {/* Всплывающий подпопап ровно напротив стрелочки наведённого типа (pl-1/pr-1 — hover-мост) */}
      {activeBucket ? (
        <div
          className={cn('absolute z-50', flipLeft ? 'right-full pr-1' : 'left-full pl-1')}
          style={{ top: `${submenuTop}px` }}
        >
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
