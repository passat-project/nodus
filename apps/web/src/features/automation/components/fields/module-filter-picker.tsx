import { useState } from 'react';
import { Check, ChevronDown, Layers } from 'lucide-react';
import type { CustomFieldModule } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../../shared/ui/adaptive-sheet.js';
import { FIELD_MODULES } from './field-columns.js';

/** Постоянный слот галочки, чтобы счётчики справа всегда шли по одной вертикали. */
function CheckSlot({ active }: { active: boolean }) {
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      {active ? <Check className="size-3.5 text-primary" aria-hidden /> : null}
    </span>
  );
}

/**
 * Пикер фильтра модуля во вкладке «Атрибуты» — единый канон с «Портфелями»
 * (`PortfolioMenu`) и «Типами задач» (`TaskTypePicker`):
 * - кнопка-триггер `border-input` с иконкой, выбранным значением и шевроном;
 * - поповер `w-[22rem]` с шапкой `NodeLabel`, строкой «Все модули», разделителем
 *   и списком модулей с выровненной галочкой и счётчиком атрибутов;
 * - на мобильном открывается в `AdaptiveSheet`.
 */
export function ModuleFilterPicker({
  value,
  onChange,
  totalCount,
  countsByModule,
}: {
  /** Выбранный модуль или `'all'`. */
  value: CustomFieldModule | 'all';
  onChange: (next: CustomFieldModule | 'all') => void;
  /** Общее количество атрибутов (для строки «Все модули»). */
  totalCount: number;
  /** Количество атрибутов по каждому модулю. */
  countsByModule: Readonly<Record<CustomFieldModule, number>>;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const triggerLabel =
    value === 'all' ? ui.customFields.page.allModules : ui.customFields.modules[value];
  const hasSelection = value !== 'all';

  const select = (next: CustomFieldModule | 'all') => {
    onChange(next);
    setOpen(false);
  };

  const triggerButton = (
    <button
      type="button"
      data-module-filter-picker=""
      aria-label={`${ui.customFields.page.moduleFilter}: ${triggerLabel}`}
      aria-expanded={open}
      title={triggerLabel}
      onClick={isMobile ? () => setOpen(true) : undefined}
      className={cn(
        'flex min-w-0 shrink-0 items-center rounded-lg border whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30',
        isMobile
          ? cn(
              'h-9 gap-1.5 rounded-xl px-3 text-sm font-medium',
              hasSelection
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-input bg-card text-foreground active:bg-accent',
            )
          : 'h-8 gap-1.5 border-input px-2.5 text-sm text-muted-foreground hover:bg-accent/40 hover:text-foreground',
      )}
    >
      <Layers className="size-3.5 shrink-0" aria-hidden />
      <span className="max-w-44 truncate leading-none pt-px">{triggerLabel}</span>
      <ChevronDown
        className={cn('size-3.5 shrink-0 transition-transform duration-150', open && 'rotate-180')}
        aria-hidden
      />
    </button>
  );

  const rowCls = isMobile
    ? 'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm transition-colors active:bg-accent'
    : 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60';

  const modules = FIELD_MODULES.filter((m): m is CustomFieldModule => m !== 'all');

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
        aria-selected={value === 'all'}
        onClick={() => select('all')}
        className={cn(
          rowCls,
          value === 'all' ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
        )}
      >
        <Layers
          className={cn('shrink-0 text-muted-foreground', isMobile ? 'size-4' : 'size-3.5')}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate leading-none pt-px">
          {ui.customFields.page.allModules}
        </span>
        <CheckSlot active={value === 'all'} />
        <span
          data-module-count="all"
          className="min-w-7 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums leading-none pt-px"
        >
          {totalCount}
        </span>
      </button>

      <div className="my-1 h-px bg-border/60" />

      {modules.map((module) => {
        const active = value === module;
        const count = countsByModule[module] ?? 0;
        return (
          <button
            key={module}
            type="button"
            role="option"
            aria-selected={active}
            onClick={() => select(module)}
            className={cn(
              rowCls,
              active ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
            )}
          >
            <span className="min-w-0 flex-1 truncate leading-none pt-px">
              {ui.customFields.modules[module]}
            </span>
            <CheckSlot active={active} />
            <span
              data-module-count={module}
              className={cn(
                'min-w-7 shrink-0 text-right font-mono text-xs tabular-nums leading-none pt-px',
                count > 0 ? 'text-muted-foreground' : 'text-muted-foreground/45',
              )}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        <AdaptiveSheet open={open} onOpenChange={setOpen} title={ui.customFields.page.moduleFilter}>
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
          <NodeLabel label={ui.customFields.page.moduleFilter} />
        </div>
        {optionsList}
      </PopoverContent>
    </Popover>
  );
}
