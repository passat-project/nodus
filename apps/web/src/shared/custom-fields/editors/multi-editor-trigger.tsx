import { Plus } from 'lucide-react';
import type { Ref } from 'react';
import type { CustomFieldDefinition, CustomFieldRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { MultiRefChips } from '../multi-ref-chips.js';
import type { EditorVariant } from './editor-kit.js';

/**
 * Единый строго однострочный триггер множественного поля для всех 9 типов (#1748):
 * выглядит 1-в-1 как одиночное поле Nodus (`h-8` в форме, `h-7` в карточке) —
 * чистое значение без серой коробки + штатный `CountBadge` (`+N`) + кнопка `+`.
 */
export function MultiEditorTrigger({
  definition,
  ids,
  refs,
  variant,
  disabled,
  open,
  onOpen,
  onOpenSelected,
  ref,
}: {
  definition: CustomFieldDefinition;
  ids: readonly string[];
  refs: ReadonlyMap<string, CustomFieldRef>;
  variant: EditorVariant;
  disabled: boolean;
  open?: boolean;
  onOpen: () => void;
  /** Открыть поповер сразу на вкладке «Выбрано» при клике по `+N` (по умолчанию `onOpen`). */
  onOpenSelected?: () => void;
  /** Сохранено для совместимости вызовов; снятие значений — внутри поповера. */
  onRemove?: (id: string) => void;
  /** React 19: ref прокидывается Radix `PopoverTrigger asChild`. */
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      role="group"
      aria-label={definition.name}
      onClick={(event) => {
        if (disabled) return;
        event.stopPropagation();
        onOpen();
      }}
      className={cn(
        'flex w-full min-w-0 flex-nowrap items-center justify-between gap-2 overflow-hidden text-left text-sm transition-colors',
        variant === 'inline'
          ? '-mx-1 h-7 rounded-md px-1 hover:bg-accent/40'
          : 'h-8 rounded-lg border border-input bg-transparent px-2.5 hover:bg-accent/40 dark:bg-transparent',
        !disabled && 'cursor-pointer',
        open && 'bg-accent/40',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center overflow-hidden">
        <MultiRefChips
          type={definition.type}
          label={definition.name}
          ids={ids}
          refs={refs}
          interactive={false}
          onOpenPicker={disabled ? undefined : (onOpenSelected ?? onOpen)}
        />
      </div>
      {!disabled ? (
        <button
          type="button"
          aria-label={`${ui.customFields.multiPicker.addMore}: ${definition.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
          className="flex size-[1.2rem] shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Plus className="size-[0.8rem]" strokeWidth={2} />
        </button>
      ) : null}
    </div>
  );
}
