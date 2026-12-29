import { Check, ChevronRight } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { MultiCheckBox } from '../custom-fields/editors/multi-picker-sections.js';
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
 * Единый предикат включения каскада «Группа → Опции» (#1661):
 * активен при наличии ≥ 2 именованных групп, единичные внегрупповые опции
 * (архивные/скрытые стадии `extraStages`) каскад не отключают.
 */
export function hasCascadeGroups(groups: readonly OptionGroupBucket[]): boolean {
  let namedCount = 0;
  for (const bucket of groups) {
    if (bucket.name.length > 0) namedCount += 1;
    if (namedCount >= 2) return true;
  }
  return false;
}

/** Пропсы каскадного меню: одиночный (`FilterCombobox`) или множественный (`FilterMultiSelect`) выбор. */
export type FilterCascadeMenuProps =
  | {
      groups: readonly OptionGroupBucket[];
      multiple?: false;
      value: string | undefined;
      onSelect: (next: string | undefined) => void;
    }
  | {
      groups: readonly OptionGroupBucket[];
      multiple: true;
      values: readonly string[];
      onToggle: (value: string) => void;
    };

/**
 * Каскадное меню «Тип → Статусы» для `FilterCombobox` и `FilterMultiSelect` (#1319, #1661):
 * - левый список строго шириной с само поле ввода (список типов/групп);
 * - при наведении или клике по типу справа всплывает компактный подпопап со статусами только этого типа;
 * - поддерживает одиночный выбор (галочка) и мультивыбор (чекбоксы и счётчик выбранных на типе слева).
 */
export function FilterCascadeMenu(props: FilterCascadeMenuProps) {
  const { groups } = props;
  const isMultiple = props.multiple === true;
  const singleValue = props.multiple === true ? undefined : props.value;
  const multiValues = props.multiple === true ? props.values : undefined;
  /** Множество выбранных значений для быстрого расчёта состояния строк и счётчиков групп. */
  const selectedSet = useMemo(() => {
    if (isMultiple) return new Set(multiValues ?? []);
    return singleValue ? new Set([singleValue]) : new Set<string>();
  }, [isMultiple, multiValues, singleValue]);

  /** Именованные группы (типы задач/проектов/писем) для левого списка каскада. */
  const namedGroups = useMemo(() => groups.filter((g) => g.name.length > 0), [groups]);
  /** Внегрупповые опции (например, стадии архивных/скрытых типов из `extraStages`), не ломающие каскад. */
  const ungroupedItems = useMemo(
    () => groups.filter((g) => g.name.length === 0).flatMap((g) => g.items),
    [groups],
  );
  /** Имя первой группы, содержащей выбранное значение, для первичного раскрытия подпопапа. */
  const selectedGroupName = useMemo(
    () =>
      namedGroups.find((g) => g.items.some((item) => selectedSet.has(item.value)))?.name ?? null,
    [namedGroups, selectedSet],
  );
  /** `undefined` — пользователь ещё не наводил на строку (держим `selectedGroupName`); `null` — явный уход с групп. */
  const [hoveredGroup, setHoveredGroup] = useState<string | null | undefined>(undefined);
  const [submenuTop, setSubmenuTop] = useState(0);
  /** Открывать ли подпопап влево (`right-full`), если справа у края экрана не хватает места. */
  const [flipLeft, setFlipLeft] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const activeGroupName = hoveredGroup === undefined ? selectedGroupName : hoveredGroup;
  const activeBucket = useMemo(
    () => (activeGroupName ? namedGroups.find((g) => g.name === activeGroupName) : undefined),
    [activeGroupName, namedGroups],
  );

  /** Пересчитывает сторону открытия подпопапа под `max-w-[20rem]` (и фактическую ширину), чтобы он не уходил за край viewport. */
  const updateSide = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const rootFontSize =
      typeof window !== 'undefined'
        ? parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16
        : 16;
    const maxSubmenuPx = Math.round(rootFontSize * 20);
    const needed = Math.max(submenuRef.current?.offsetWidth ?? 0, maxSubmenuPx) + 16;
    const fitsRight = window.innerWidth - rect.right >= needed;
    const fitsLeft = rect.left >= needed;
    setFlipLeft(!fitsRight && fitsLeft);
  };

  /** Вычисляет вертикальную позицию подпопапа относительно строки группы в списке типов. */
  const alignSubmenuToElement = (el: HTMLElement | null) => {
    if (!el || !listRef.current) return;
    // Ставим правый подпопап ровно напротив активной строки (с учётом прокрутки списка типов).
    const top = Math.max(0, el.offsetTop - listRef.current.scrollTop - 4);
    setSubmenuTop(top);
  };

  useLayoutEffect(() => {
    if (!activeBucket) return;
    updateSide();
    if (hoveredGroup === undefined && listRef.current) {
      const buttons = listRef.current.querySelectorAll<HTMLElement>('[data-cascade-group]');
      const matched = Array.from(buttons).find(
        (el) => el.dataset.cascadeGroup === activeBucket.name,
      );
      alignSubmenuToElement(matched ?? null);
    }
    // Radix Popover применяет финальный Floating UI transform на первом animation frame после монтирования:
    // повторный замер на rAF гарантирует верный `flipLeft` при первичном автораскрытии подпопапа.
    const raf =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(updateSide)
        : 0;
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [activeBucket, hoveredGroup]);

  /** Активирует подпопап группы и позиционирует его ровно напротив строки типа. */
  const activateGroup = (name: string, el: HTMLElement | null) => {
    setHoveredGroup(name);
    updateSide();
    alignSubmenuToElement(el);
  };

  /** Закрепляет автоматически раскрытую группу, чтобы снятие последнего чекбокса не схлопывало подпопап. */
  const pinActiveGroup = () => {
    if (hoveredGroup === undefined && activeGroupName) {
      setHoveredGroup(activeGroupName);
    }
  };

  /** Обрабатывает клик по опции статуса в одиночном или множественном режиме. */
  const handlePickItem = (optionValue: string) => {
    if (props.multiple === true) {
      pinActiveGroup();
      props.onToggle(optionValue);
    } else {
      props.onSelect(optionValue);
    }
  };

  return (
    <div ref={rootRef} className="relative flex min-h-0 flex-col">
      <div
        ref={listRef}
        className="max-h-[min(16rem,var(--radix-popover-content-available-height))] min-h-0 overflow-y-auto p-1"
      >
        {!isMultiple && singleValue ? (
          <button
            type="button"
            onMouseEnter={() => setHoveredGroup(null)}
            onClick={() => props.onSelect(undefined)}
            className={cn(entityPickerRowClass(false), 'text-muted-foreground')}
          >
            <span className="min-w-0 flex-1 truncate">{ui.filters.any}</span>
          </button>
        ) : null}
        {namedGroups.map((bucket) => {
          const isOpen = activeGroupName === bucket.name;
          const groupSelectedCount = bucket.items.reduce(
            (count, item) => count + (selectedSet.has(item.value) ? 1 : 0),
            0,
          );
          return (
            <button
              key={bucket.name}
              type="button"
              data-cascade-group={bucket.name}
              onMouseEnter={(e) => activateGroup(bucket.name, e.currentTarget)}
              onFocus={(e) => activateGroup(bucket.name, e.currentTarget)}
              onClick={(e) => activateGroup(bucket.name, e.currentTarget)}
              aria-expanded={isOpen}
              className={cn(entityPickerRowClass(isOpen), 'justify-between')}
            >
              <span className="min-w-0 flex-1 truncate">{bucket.name}</span>
              <span className="flex shrink-0 items-center gap-1">
                {groupSelectedCount > 0 ? (
                  isMultiple ? (
                    <CountBadge count={groupSelectedCount} tone="primary" size="xs" />
                  ) : (
                    <span className="size-1.5 rounded-full bg-primary" />
                  )
                ) : null}
                <ChevronRight
                  className="size-[0.8rem] text-muted-foreground"
                  strokeWidth={1.75}
                  aria-hidden
                />
              </span>
            </button>
          );
        })}
        {ungroupedItems.length > 0 ? (
          <div
            role="listbox"
            aria-label={ui.filters.any}
            aria-multiselectable={isMultiple || undefined}
            className="mt-1 border-t border-border/60 pt-1"
          >
            {ungroupedItems.map((opt) => {
              const checked = selectedSet.has(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  onMouseEnter={() => setHoveredGroup(null)}
                  onFocus={() => setHoveredGroup(null)}
                  onClick={() => handlePickItem(opt.value)}
                  className={cn(entityPickerRowClass(checked))}
                >
                  {isMultiple ? <MultiCheckBox checked={checked} /> : null}
                  <span className="min-w-0 flex-1 truncate">{opt.shortLabel ?? opt.label}</span>
                  {!isMultiple && checked ? (
                    <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Всплывающий подпопап ровно напротив стрелочки наведённого типа (pl-1/pr-1 — hover-мост) */}
      {activeBucket ? (
        <div
          className={cn('absolute z-50', flipLeft ? 'right-full pr-1' : 'left-full pl-1')}
          style={{ top: `${submenuTop}px` }}
          onMouseEnter={pinActiveGroup}
        >
          <div
            ref={submenuRef}
            data-cascade-submenu=""
            role="listbox"
            aria-label={activeBucket.name}
            aria-multiselectable={isMultiple || undefined}
            className="max-h-[min(16rem,var(--radix-popover-content-available-height))] w-max max-w-[20rem] min-w-56 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md"
          >
            {activeBucket.items.map((opt) => {
              const checked = selectedSet.has(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  onClick={() => handlePickItem(opt.value)}
                  className={cn(entityPickerRowClass(checked))}
                >
                  {isMultiple ? <MultiCheckBox checked={checked} /> : null}
                  <span className="min-w-0 flex-1 truncate">{opt.shortLabel ?? opt.label}</span>
                  {!isMultiple && checked ? (
                    <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
