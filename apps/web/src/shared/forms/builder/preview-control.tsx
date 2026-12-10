import type { FormHeight } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { CalendarDays, ChevronDown, Hash, Upload, Users } from 'lucide-react';

import type { PreviewKind } from './builder-host.js';

const HEIGHT_CLASS: Record<FormHeight, string> = {
  line: 'h-8',
  lines: 'h-20',
  large: 'h-40',
};

const ICONS = {
  select: ChevronDown,
  people: Users,
  date: CalendarDays,
  number: Hash,
} as const;

/**
 * Переключатель Switch в превью редактора форм — 1-в-1 канон `packages/ui/src/components/switch.tsx`
 * (трек 28×16, кружок 12, контрастные токены `bg-input` + `bg-background`/`dark:bg-foreground`
 * для обеих тем; `span`, чтобы можно было использовать внутри кнопок превью).
 */
export function PreviewSwitchPill() {
  return (
    <span
      aria-hidden
      className="inline-flex h-[0.8rem] w-[1.4rem] shrink-0 items-center rounded-full bg-input p-[0.1rem] dark:bg-input/80"
    >
      <span className="block size-[0.6rem] rounded-full bg-background dark:bg-foreground" />
    </span>
  );
}

/**
 * Контрол поля в превью редактора (#496): тот же облик, что у окна
 * сотрудника, но без ввода — редактор раскладывает, а не заполняет. Высота
 * многострочного — как выбрана (строка / несколько строк / большое).
 * Для `toggle` рисуется стандартная рамка `h-8` со значением «Нет» и
 * переключателем Switch (подпись поля — единый `NodeLabel` в `FormFieldShell`,
 * как у всех остальных полей окна), для `file` — кнопка прикрепления файла.
 * `span`, а не `div`: превью живёт внутри кнопки «Настроить поле».
 */
export function PreviewControl({
  kind,
  height,
  hidden = false,
  valueText,
  emptyText,
}: {
  kind: PreviewKind;
  height?: FormHeight;
  /** Скрытое поле с предустановленным значением: пунктирная рамка и мягкий фон (#1390). */
  hidden?: boolean;
  /** Текст скрытого значения для показа прямо в превью на листе. */
  valueText?: string | null;
  /** Заглушка, когда скрытое значение ещё не выбрано. */
  emptyText?: string | null;
}) {
  const hiddenClass = hidden ? 'border-dashed bg-muted/30' : undefined;
  const shownText = valueText ?? emptyText ?? null;
  const hasValue = Boolean(valueText);

  if (kind === 'toggle') {
    return (
      <span
        aria-hidden
        className={cn(
          'flex h-8 w-full min-w-0 items-center justify-between rounded-lg border border-input px-2.5 text-sm text-muted-foreground dark:bg-transparent',
          hiddenClass,
        )}
      >
        <span className={cn('truncate', hasValue && 'text-foreground')}>
          {shownText ?? ui.customFields.value.no}
        </span>
        <PreviewSwitchPill />
      </span>
    );
  }
  if (kind === 'file') {
    return (
      <span
        aria-hidden
        className={cn(
          'inline-flex h-8 w-fit items-center gap-2 rounded-lg border border-input px-3 text-xs font-medium text-muted-foreground',
          hiddenClass,
        )}
      >
        <Upload className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span>{ui.chat.attachFile}</span>
      </span>
    );
  }
  const Icon = kind === 'input' || kind === 'text' ? null : ICONS[kind];
  return (
    <span
      aria-hidden
      className={cn(
        'flex w-full min-w-0 gap-2 rounded-lg border border-input px-2.5 dark:bg-transparent',
        shownText ? 'justify-between' : 'justify-end',
        kind === 'text'
          ? cn(HEIGHT_CLASS[height ?? 'lines'], 'items-start pt-2')
          : 'h-8 items-center',
        hiddenClass,
      )}
    >
      {shownText ? (
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-sm',
            hasValue ? 'text-foreground' : 'text-muted-foreground',
          )}
          title={shownText}
        >
          {shownText}
        </span>
      ) : null}
      {Icon ? (
        <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      ) : null}
    </span>
  );
}
