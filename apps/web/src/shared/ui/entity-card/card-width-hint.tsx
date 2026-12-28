import { Info } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/** Подсказка derived-состояния ширины (#746): панель скрыта/область
 *  свёрнута — это НЕ настройка пользователя, вернётся при расширении.
 *  Живёт в правом слоте полосы вкладок (хром), не поверх контента; кегль —
 *  ступень меток 12px, поверхность — ступень `muted` с hairline.
 *  На узкой полосе вкладок (< 520px, например 1024×768 с «О задаче») текст
 *  сворачивается в компактный значок с тултипом `title`, чтобы не вытеснять
 *  вкладки «Чат» / «Связанные записи» с экрана (#1968). */
export function CardWidthHint({ text, className }: { text: string; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 max-w-64 shrink-0 items-center gap-1.5 rounded-md border border-border bg-muted px-1.5 text-label-sm text-muted-foreground @min-[520px]:px-2',
        className,
      )}
      title={text}
    >
      <Info className="size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden />
      <span className="sr-only @min-[520px]:not-sr-only @min-[520px]:truncate">{text}</span>
    </span>
  );
}

export const PANEL_HIDDEN_HINT = ui.cardTabs.panelHidden;
export const BRANCH_HIDDEN_HINT = ui.tasks.branchHidden;
