import type { ReactNode } from 'react';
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
 * Однострочная карточка переключателя в редакторе форм (название слева + Switch справа).
 * Когда поле стоит в двухколоночной строке рядом с обычными полями (`alignWithSibling`),
 * сверху добавляется полоса шапки высоты `h-6` (ровно высота строки `NodeLabel` + кнопок
 * `size="icon-xs"` в `FormFieldShell`) с теми же кнопками управления (`notice`), чтобы
 * рамка чекбокса `h-8` лежала пиксель-в-пиксель на одной горизонтальной линии с рамкой
 * соседнего поля ввода (`Δy = 0px`).
 */
export function PreviewToggleRow({
  label,
  required,
  hint,
  unknown,
  alignWithSibling = false,
  notice,
  onOpen,
}: {
  label: string;
  required: boolean;
  hint?: string | null;
  unknown?: boolean;
  alignWithSibling?: boolean;
  notice: ReactNode;
  onOpen: () => void;
}) {
  return (
    <div className={cn('flex flex-col', alignWithSibling ? 'gap-1.5' : 'gap-1')}>
      {alignWithSibling ? (
        <div className="flex h-6 items-center justify-end gap-1">{notice}</div>
      ) : null}
      <div className="flex h-8 items-center justify-between gap-3 rounded-lg border border-input/70 px-3">
        <button
          type="button"
          tabIndex={-1}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm font-medium text-foreground',
            unknown && 'opacity-50',
          )}
          onClick={onOpen}
        >
          <span className="truncate">{label}</span>
          {required ? <span className="text-primary">*</span> : null}
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {alignWithSibling ? null : notice}
          <button type="button" tabIndex={-1} aria-hidden onClick={onOpen}>
            <PreviewSwitchPill />
          </button>
        </div>
      </div>
      {hint ? <p className="px-1 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/**
 * Контрол поля в превью редактора (#496): тот же облик, что у окна
 * сотрудника, но без ввода — редактор раскладывает, а не заполняет. Высота
 * многострочного — как выбрана (строка / несколько строк / большое).
 * Для `toggle` рисуется переключатель Switch, для `file` — аккуратная кнопка
 * прикрепления файла с реальной подписью (без «скелетных» полосок).
 * `span`, а не `div`: превью живёт внутри кнопки «Настроить поле».
 */
export function PreviewControl({ kind, height }: { kind: PreviewKind; height?: FormHeight }) {
  if (kind === 'toggle') {
    return (
      <span aria-hidden className="flex h-6 w-full min-w-0 items-center justify-end">
        <PreviewSwitchPill />
      </span>
    );
  }
  if (kind === 'file') {
    return (
      <span
        aria-hidden
        className="inline-flex h-8 w-fit items-center gap-2 rounded-lg border border-input px-3 text-xs font-medium text-muted-foreground"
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
