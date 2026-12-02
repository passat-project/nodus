import { useState } from 'react';
import { Check, ChevronDown, Layers } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useAliveProcessTypes } from '../../../shared/api/process-types-api.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { ProcessTypeGlyph } from '../../../shared/workflow/process-type-icon.js';

/**
 * Селект типа задач в строке инструментов (сразу после «Создать», слева от
 * поиска — канон кнопки «Портфели» из модуля «Проекты», #438):
 * - «Все типы» (по умолчанию): на канбане показываются системные колонки
 *   (Ожидание / В работе / Пауза / На утверждении / Итог) без DnD, а в списке —
 *   все доступные типы;
 * - конкретный тип (например, «Переработка», «Стандартный»): на канбане
 *   показываются реальные статусы этого маршрута и включается DnD, а в списке
 *   сервер отдаёт только задачи выбранного типа.
 *
 * Имя выбранного типа отображается прямо на кнопке, а чип фильтра `type` в
 * строке поиска скрыт (`hiddenChips={['type']}`).
 */
export function TaskTypePicker({
  value,
  onChange,
}: {
  /** Выбранный id типа задачи; undefined = «Все типы». */
  value?: string;
  onChange: (typeId: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const { data: types } = useAliveProcessTypes();
  const list = types ?? [];
  const selected = value ? list.find((t) => t.id === value) : undefined;
  const triggerLabel = selected ? selected.name : ui.tasks.allTypes;

  const select = (nextId: string | undefined) => {
    onChange(nextId);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-task-type-picker=""
          aria-label={`${ui.tasks.type}: ${triggerLabel}`}
          aria-expanded={open}
          title={triggerLabel}
          className="flex h-8 min-w-0 shrink-0 items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30"
        >
          {selected ? (
            <ProcessTypeGlyph
              icon={selected.icon}
              className={cn('size-3.5 shrink-0', stageTone[selected.color].glyph)}
            />
          ) : (
            <Layers className="size-3.5 shrink-0" aria-hidden />
          )}
          <span className="max-w-44 truncate leading-none pt-px">{triggerLabel}</span>
          <ChevronDown
            className={cn(
              'size-3.5 shrink-0 transition-transform duration-150',
              open && 'rotate-180',
            )}
            aria-hidden
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-64 p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex h-9 items-center border-b border-border/60 px-2.5">
          <NodeLabel label={ui.tasks.typesTitle} />
        </div>
        <div className="max-h-72 overflow-y-auto p-1">
          <button
            type="button"
            role="option"
            aria-selected={!value}
            onClick={() => select(undefined)}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60',
              !value ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
            )}
          >
            <Layers className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate leading-none pt-px">{ui.tasks.allTypes}</span>
            {!value ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
          </button>

          {list.length > 0 ? <div className="my-1 h-px bg-border/60" /> : null}

          {list.map((type) => {
            const active = value === type.id;
            return (
              <button
                key={type.id}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => select(type.id)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60',
                  active ? 'bg-accent/50 font-medium text-foreground' : 'text-foreground/90',
                )}
              >
                <ProcessTypeGlyph
                  icon={type.icon}
                  className={cn('size-3.5 shrink-0', stageTone[type.color].glyph)}
                />
                <span className="min-w-0 flex-1 truncate leading-none pt-px">{type.name}</span>
                {active ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
