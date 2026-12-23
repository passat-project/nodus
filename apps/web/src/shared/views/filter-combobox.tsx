import { Check, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverAnchor, PopoverContent } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { entityPickerRowClass } from '../ui/entity-picker-popover.js';

import { AbsenceBadge, AbsenceStatusCompact } from '../absences/absence-badge.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { MobileOptionPicker } from '../ui/mobile-option-picker.js';
import { FilterCascadeMenu, groupFilterOptions } from './filter-cascade-menu.js';
import type { FilterOption } from './list-filters.js';

/**
 * Поле фильтра-справочника — TEXTBOX с подсказками (модель Битрикс24, вердикт
 * владельца: «не тупо выпадающий список»): ввод фильтрует варианты по
 * подстроке, подсказки — списком под полем (person — с аватарами), выбранное
 * значение — текстом в поле с × сброса; открытие по клику (gotcha Radix
 * Popover-из-фокуса — тот же указательный гард, что у поисковой строки).
 */
export function FilterCombobox({
  options,
  value,
  onChange,
  ariaLabel,
  placeholder,
  menuClassName,
}: {
  options: FilterOption[];
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  ariaLabel: string;
  /** Пустое значение (дефолт — «Все» фильтров). */
  placeholder?: string;
  /** Доп. классы контейнера меню (высота списка у конкретного фильтра). */
  menuClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const fromPointer = useRef(false);
  // onInteractOutside-гард для якоря — как у поисковой строки (gotcha Radix
  // DismissableLayer: иначе повторный клик по полю при открытом списке
  // дисмиссит его с инверсией после нашего onClick).
  const anchorRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value);
  const mobile = useIsMobile();
  const q = text.trim();
  const filtered = q
    ? filterWithLayoutFallback(options, q, (o, needle) => o.label.toLowerCase().includes(needle))
    : options;
  const groups = groupFilterOptions(options);
  /** Именованные группы; наличие опций без `group` (архивные/скрытые стадии) не отключает каскад. */
  const namedGroups = groups.filter((g) => g.name.length > 0);
  const useCascade = !q && namedGroups.length >= 2;

  function choose(v: string | undefined) {
    onChange(v);
    setText('');
    setOpen(false);
  }

  if (mobile)
    return (
      <MobileOptionPicker
        label={ariaLabel}
        value={value}
        choose={onChange}
        placeholder={placeholder ?? ui.filters.any}
        options={options.map((o) => ({
          id: o.value,
          label: o.label,
          icon:
            o.avatarUrl !== undefined ? (
              <PersonAvatar
                name={o.label}
                avatarUrl={o.avatarUrl}
                decorative
                className="size-9 shrink-0"
              />
            ) : undefined,
          detail:
            o.avatarUrl !== undefined ? (
              <>
                <AbsenceBadge userId={o.value} />
                <AbsenceStatusCompact userId={o.value} />
              </>
            ) : undefined,
        }))}
      />
    );
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setText('');
      }}
    >
      <PopoverAnchor asChild>
        <div ref={anchorRef} className="relative min-w-0 flex-1">
          <Input
            value={open ? text : (selected?.label ?? '')}
            onChange={(e) => {
              setText(e.target.value);
              setOpen(true);
            }}
            onPointerDown={() => {
              fromPointer.current = true;
            }}
            onFocus={() => {
              if (!fromPointer.current) setOpen(true);
            }}
            onClick={() => {
              fromPointer.current = false;
              setOpen(true);
            }}
            placeholder={placeholder ?? ui.filters.any}
            aria-label={ariaLabel}
            className={cn('h-8 w-full text-sm', selected && !open ? 'pr-7' : '')}
          />
          {/* Выбранного человека нет на месте — значок остаётся в поле (#1097). */}
          {selected && !open && selected.avatarUrl !== undefined ? (
            <AbsenceBadge
              userId={selected.value}
              className="absolute top-1/2 right-7 -translate-y-1/2"
            />
          ) : null}
          {selected && !open ? (
            <button
              type="button"
              onClick={() => choose(undefined)}
              aria-label={`${ui.filters.reset}: ${ariaLabel}`}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        collisionPadding={8}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
        className={cn(
          'w-(--radix-popover-trigger-width)',
          useCascade
            ? 'overflow-visible p-0'
            : 'max-h-[min(16rem,var(--radix-popover-content-available-height))] overflow-y-auto p-1',
          menuClassName,
        )}
      >
        {useCascade ? (
          <FilterCascadeMenu groups={groups} value={value} onSelect={choose} />
        ) : filtered.length === 0 ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
            {ui.filters.notFound}
          </p>
        ) : (
          filtered.map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => choose(o.value)}
              className={cn(entityPickerRowClass(o.value === value))}
            >
              {o.avatarUrl !== undefined ? (
                <PersonAvatar name={o.label} avatarUrl={o.avatarUrl} className="size-5 shrink-0" />
              ) : null}
              <span className="min-w-0 truncate">{o.label}</span>
              {/* Человека сегодня нет на месте — значок причины у имени (#1097):
                  тому, кто выбирает исполнителя, это важно до выбора. */}
              {o.avatarUrl !== undefined ? <AbsenceBadge userId={o.value} /> : null}
              <span className="flex-1" />
              {/* Срок отсутствия рядом со значком: «по 2 дек» — когда вернётся (#1097). */}
              {o.avatarUrl !== undefined ? <AbsenceStatusCompact userId={o.value} /> : null}
              {o.value === value ? (
                <Check className="size-3.5 shrink-0" strokeWidth={1.75} />
              ) : null}
            </button>
          ))
        )}
      </PopoverContent>
    </Popover>
  );
}
