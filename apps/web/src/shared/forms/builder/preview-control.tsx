import type { FormHeight } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { CalendarDays, ChevronDown, Hash, Paperclip, Users } from 'lucide-react';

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
 * Контрол поля в превью редактора (#496): тот же облик, что у окна
 * сотрудника, но без ввода — редактор раскладывает, а не заполняет. Высота
 * многострочного — как выбрана (строка / несколько строк / большое).
 * Для `toggle` рисуется настоящий переключатель (Switch), для `file` —
 * пунктирная кнопка загрузки, а не пустой текстбокс.
 * `span`, а не `div`: превью живёт внутри кнопки «Настроить поле».
 */
export function PreviewControl({ kind, height }: { kind: PreviewKind; height?: FormHeight }) {
  if (kind === 'toggle') {
    return (
      <span aria-hidden className="flex h-6 w-full min-w-0 items-center justify-end">
        <span className="inline-flex h-5 w-9 items-center rounded-full border border-input bg-muted/80 p-0.5">
          <span className="size-3.5 rounded-full bg-background shadow-xs" />
        </span>
      </span>
    );
  }
  if (kind === 'file') {
    return (
      <span
        aria-hidden
        className="inline-flex h-8 w-fit items-center gap-1.5 rounded-md border border-dashed border-input px-3 text-muted-foreground"
      >
        <Paperclip className="size-3.5" strokeWidth={1.75} />
        <span className="h-1.5 w-16 rounded-full bg-muted-foreground/30" />
      </span>
    );
  }
  const Icon = kind === 'input' || kind === 'text' ? null : ICONS[kind];
  return (
    <span
      aria-hidden
      className={cn(
        'flex w-full min-w-0 justify-end rounded-lg border border-input px-2.5 dark:bg-transparent',
        kind === 'text'
          ? cn(HEIGHT_CLASS[height ?? 'lines'], 'items-start pt-2')
          : 'h-8 items-center',
      )}
    >
      {Icon ? <Icon className="size-3.5 text-muted-foreground" strokeWidth={1.75} /> : null}
    </span>
  );
}
