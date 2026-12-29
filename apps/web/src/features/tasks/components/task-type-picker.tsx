import { useState } from 'react';
import { Check, ChevronDown, Layers } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useAliveProcessTypes } from '../../../shared/api/process-types-api.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { ProcessTypeGlyph } from '../../../shared/workflow/process-type-icon.js';

/** Постоянный слот галочки, чтобы счётчики справа всегда шли по одной вертикали. */
function CheckSlot({ active }: { active: boolean }) {
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      {active ? <Check className="size-3.5 text-primary" aria-hidden /> : null}
    </span>
  );
}

/**
 * Селект типа задач в строке инструментов (сразу после «Создать», слева от
 * поиска — канон кнопки «Портфели» из модуля «Проекты», #438):
 * - «Все типы» (по умолчанию): на канбане показываются системные колонки
 *   (В ожидании / В работе / На паузе / На утверждении / Завершены) без DnD;
 * - конкретный тип: реальные статусы маршрута + полноценный DnD + быстрое `+`;
 * - справа в каждой строке поповера — выровненный по вертикали счётчик задач
 *   данного типа в текущем охвате («Все мои» / выбранная роль / «Все доступные»);
 * - при загруженных счётчиках типы с нулём задач скрываются (кроме текущего
 *   выбранного, чтобы список не дёргался при закрытии последней задачи, #1689).
 */
export function TaskTypePicker({
  value,
  onChange,
  totalCount,
  countsByType,
}: {
  /** Выбранный id типа задачи; undefined = «Все типы». */
  value?: string;
  onChange: (typeId: string | undefined) => void;
  /** Общее количество задач во всех типах (для строки «Все типы»). */
  totalCount?: number;
  /** Количество задач по id типа в текущем режиме. */
  countsByType?: Readonly<Record<string, number>>;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const { data: types } = useAliveProcessTypes();
  const list = types ?? [];
  /** При известных счётчиках скрываем пустые типы, сохраняя текущий выбранный (#1689). */
  const visibleList = countsByType
    ? list.filter((t) => (countsByType[t.id] ?? 0) > 0 || t.id === value)
    : list;
  const selected = value ? list.find((t) => t.id === value) : undefined;
  const triggerLabel = selected ? selected.name : ui.tasks.allTypes;

  const select = (nextId: string | undefined) => {
    onChange(nextId);
    setOpen(false);
  };

  const triggerButton = (
    <button
      type="button"
      data-task-type-picker=""
      aria-label={`${ui.tasks.type}: ${triggerLabel}`}
      aria-expanded={open}
      title={triggerLabel}
      onClick={isMobile ? () => setOpen(true) : undefined}
      className={cn(
        'flex min-w-0 shrink-0 items-center rounded-lg border whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30',
        isMobile
          ? cn(
              'h-9 gap-1.5 rounded-xl px-3 text-sm font-medium',
              selected
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-input bg-card text-foreground active:bg-accent',
            )
          : 'h-8 gap-1.5 border-input px-2.5 text-sm text-muted-foreground hover:bg-accent/40 hover:text-foreground @max-[640px]/header:px-2',
      )}
    >
      {selected ? (
        <ProcessTypeGlyph
          icon={selected.icon}
          className={cn(
            'size-3.5 shrink-0',
            isMobile ? 'text-primary' : stageTone[selected.color].glyph,
          )}
        />
      ) : (
        <Layers className="size-3.5 shrink-0" aria-hidden />
      )}
      <span
        className={cn(
          'truncate leading-none pt-px',
          isMobile ? 'max-w-44' : 'max-w-44 @max-[640px]/header:hidden',
        )}
      >
        {triggerLabel}
      </span>
      <ChevronDown
        className={cn('size-3.5 shrink-0 transition-transform duration-150', open && 'rotate-180')}
        aria-hidden
      />
    </button>
  );

  const rowCls = isMobile
    ? 'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent'
    : 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60';

  const optionsList = (
    <div
      className={cn(
        'overflow-y-auto',
        isMobile
          ? 'flex flex-col gap-0.5 p-2'
          : 'max-h-[min(18rem,var(--radix-popover-content-available-height))] p-1',
      )}
    >
      <button
        type="button"
        role="option"
        aria-selected={!value}
        onClick={() => select(undefined)}
        className={cn(
          rowCls,
          !value ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
        )}
      >
        <Layers
          className={cn('shrink-0 text-muted-foreground', isMobile ? 'size-4' : 'size-3.5')}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate leading-none pt-px">{ui.tasks.allTypes}</span>
        <CheckSlot active={!value} />
        {totalCount !== undefined ? (
          <span
            data-type-count="all"
            className="min-w-7 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums leading-none pt-px"
          >
            {totalCount}
          </span>
        ) : null}
      </button>

      {visibleList.length > 0 ? <div className="my-1 h-px bg-border/60" /> : null}

      {visibleList.map((type) => {
        const active = value === type.id;
        const count = countsByType ? (countsByType[type.id] ?? 0) : undefined;
        return (
          <button
            key={type.id}
            type="button"
            role="option"
            aria-selected={active}
            onClick={() => select(type.id)}
            className={cn(
              rowCls,
              active ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
            )}
          >
            <ProcessTypeGlyph
              icon={type.icon}
              className={cn(
                'shrink-0',
                isMobile ? 'size-4' : 'size-3.5',
                stageTone[type.color].glyph,
              )}
            />
            <span className="min-w-0 flex-1 truncate leading-none pt-px">{type.name}</span>
            <CheckSlot active={active} />
            {count !== undefined ? (
              <span
                data-type-count={type.id}
                className={cn(
                  'min-w-7 shrink-0 text-right font-mono text-xs tabular-nums leading-none pt-px',
                  count > 0 ? 'text-muted-foreground' : 'text-muted-foreground/45',
                )}
              >
                {count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        <AdaptiveSheet open={open} onOpenChange={setOpen} title={ui.mobile.sheet.taskTypeTitle}>
          {optionsList}
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={8}
        className="w-[22rem] p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex h-9 items-center border-b border-border/60 px-2.5">
          <NodeLabel label={ui.tasks.typesTitle} />
        </div>
        {optionsList}
      </PopoverContent>
    </Popover>
  );
}
