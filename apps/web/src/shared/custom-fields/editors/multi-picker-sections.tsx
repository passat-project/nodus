import { Check } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Общие примитивы множественных поповеров (#1748):
 * чекбокс строки и стабильный футер с переключателем «Все / Выбрано (N)»,
 * кнопкой «Очистить» и «Готово» — выбранные НЕ дублируются и не перелетают
 * вверх списка, чтобы не съедать высоту доступных для выбора строк.
 */

/** Режим отображения списка внутри множественного поповера. */
export type MultiPickerTab = 'all' | 'selected';

/** Квадратный индикатор выбора внутри `EntityPickerOption` для множественного режима. */
export function MultiCheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-[0.8rem] shrink-0 items-center justify-center rounded-[4px] border transition-colors',
        checked
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-input bg-transparent',
      )}
    >
      {checked ? <Check className="size-[0.6rem]" strokeWidth={2.5} /> : null}
    </span>
  );
}

/** Нижняя полоса поповера в множественном режиме: переключатель «Все / Выбрано (N)»,
 *  «Очистить» и «Готово». Всегда одинаковой высоты, чтобы поповер не прыгал. */
export function MultiPickerFooter({
  count,
  tab,
  onTabChange,
  onClear,
  onDone,
}: {
  count: number;
  /** Текущая вкладка списка («Все» или «Выбрано»). */
  tab?: MultiPickerTab;
  onTabChange?: (next: MultiPickerTab) => void;
  onClear?: () => void;
  onDone: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      {tab && onTabChange ? (
        <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5">
          <button
            type="button"
            onClick={() => onTabChange('all')}
            className={cn(
              'inline-flex h-6 items-center rounded px-2 text-xs transition-colors',
              tab === 'all'
                ? 'bg-card font-medium text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span className="optical-center">{ui.filters.any}</span>
          </button>
          <button
            type="button"
            disabled={count === 0}
            onClick={() => onTabChange('selected')}
            className={cn(
              'inline-flex h-6 items-center rounded px-2 text-xs tabular-nums transition-colors disabled:opacity-45',
              tab === 'selected'
                ? 'bg-card font-medium text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span className="optical-center">
              {ui.customFields.multiPicker.selectedSection} ({count})
            </span>
          </button>
        </div>
      ) : (
        <span className="tabular-nums">
          {ui.customFields.multiPicker.selectedSection}:{' '}
          <strong className="font-medium text-foreground">{count}</strong>
        </span>
      )}
      <div className="flex shrink-0 items-center gap-3">
        {onClear && count > 0 ? (
          <button
            type="button"
            onClick={onClear}
            className="text-muted-foreground transition-colors hover:text-foreground hover:underline"
          >
            {ui.customFields.multiPicker.clearAll}
          </button>
        ) : null}
        <button type="button" onClick={onDone} className="font-medium text-primary hover:underline">
          {ui.customFields.multiPicker.done}
        </button>
      </div>
    </div>
  );
}

/** Нижняя полоса поповера в одиночном режиме: кнопка сброса выбранного значения (#1919). */
export function SinglePickerClearFooter({ onClear }: { onClear: () => void }) {
  return (
    <button
      type="button"
      onClick={onClear}
      className="w-full rounded px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      {ui.customFields.multiPicker.clearAll}
    </button>
  );
}

/** Извлекает список строковых ID из текущего значения поля (толерантно к скаляру и массиву). */
export function selectedIdsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string');
  if (typeof value === 'string' && value.length > 0) return [value];
  return [];
}
