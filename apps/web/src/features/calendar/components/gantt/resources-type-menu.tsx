import { Check, ChevronDown, Layers } from 'lucide-react';
import { useState } from 'react';
import { ui, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { resourceIconOf, resourceToneOf } from '../../lib/resource-visual.js';

const ROW =
  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-secondary-foreground hover:bg-accent/60';

/**
 * Выпадающий фильтр типа ресурса в шапке графика (#470) — полный визуальный аналог
 * `AbsencesDepartmentMenu`: кнопка `variant="outline"` сразу справа от основной кнопки создания,
 * со списком типов (иконка, цветная точка, счётчик ресурсов, галочка активного).
 */
export function ResourcesTypeMenu({
  types,
  value,
  onChange,
}: {
  types: readonly ResourceType[];
  value: string | null;
  onChange: (typeId: string | null) => void;
}) {
  const t = ui.calendar.resources;
  const [open, setOpen] = useState(false);
  const selected = value ? (types.find((item) => item.id === value) ?? null) : null;
  const label = selected?.name ?? t.allTypes;
  const SelectedIcon = selected ? resourceIconOf(selected.icon) : Layers;
  const selectedTone = selected ? resourceToneOf(selected.color) : null;

  /** Выбирает тип ресурса и закрывает выпадающее меню. */
  const pick = (id: string | null) => {
    onChange(id);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          aria-label={`${t.typeMenu}: ${label}`}
          title={label}
          className="max-w-52 shrink-0 justify-start"
        >
          {selectedTone ? (
            <span className={cn('size-2 shrink-0 rounded-full', selectedTone.dot)} aria-hidden />
          ) : null}
          <SelectedIcon data-icon="inline-start" />
          <span className="hidden min-w-0 truncate @min-[48rem]:inline">{label}</span>
          <ChevronDown className="size-3.5 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 min-w-0 max-w-[calc(100vw-1rem)] p-1">
        <button
          type="button"
          aria-current={selected === null ? 'true' : undefined}
          onClick={() => pick(null)}
          className={cn(ROW, 'font-medium text-foreground')}
        >
          <Layers className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">{t.allTypes}</span>
          {selected === null ? <Check className="size-3.5 shrink-0 text-port" /> : null}
        </button>
        <div className="max-h-80 overflow-y-auto">
          {types.map((type) => {
            const Icon = resourceIconOf(type.icon);
            const tone = resourceToneOf(type.color);
            const active = value === type.id;
            return (
              <button
                key={type.id}
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => pick(type.id)}
                className={cn(ROW, active && 'text-port')}
              >
                <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} aria-hidden />
                <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate">{type.name}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                  {type.resourcesCount}
                </span>
                {active ? <Check className="size-3.5 shrink-0 text-port" /> : null}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
