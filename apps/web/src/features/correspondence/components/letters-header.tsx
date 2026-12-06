import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';

/** Переключатель очереди «Новые» / «Закрытые без регистрации» для канцелярии (#465). */
export function NewBoxModeToggle({
  closedUnregistered,
  onChange,
}: {
  closedUnregistered: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={ui.letters.tabs.new}
      className="inline-flex h-8 max-w-full items-center rounded-md border border-border bg-muted/40 p-0.5"
    >
      <button
        type="button"
        role="tab"
        aria-selected={!closedUnregistered}
        onClick={() => onChange(false)}
        className={cn(
          'whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors',
          !closedUnregistered
            ? 'bg-background text-foreground shadow-xs'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {ui.letters.journals.filterActiveNew}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={closedUnregistered}
        onClick={() => onChange(true)}
        className={cn(
          'whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors',
          closedUnregistered
            ? 'bg-background text-foreground shadow-xs'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {ui.letters.journals.filterClosedUnregistered}
      </button>
    </div>
  );
}

/** Шапка раздела (h-14, без нижней линии — канон журналов): «Корреспонденция»
 *  со счётчиком голым числом («50+» — есть недогруженные страницы) и
 *  инструменты вкладки справа от заголовка. Место счётчика зарезервировано:
 *  строка инструментов не прыгает, когда число приходит. */
export function LettersHeader({
  count,
  children,
}: {
  count?: number | string;
  children?: ReactNode;
}) {
  const isMobile = useIsMobile();
  return (
    <div className="flex min-h-14 shrink-0 items-center gap-2 px-3 py-2 md:h-14 md:gap-3 md:px-6 md:py-0">
      {!isMobile ? (
        <h1 className="flex shrink-0 items-baseline gap-2 text-xl font-semibold text-balance text-foreground">
          {ui.letters.title}
          <span className="inline-block min-w-8 font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
            {count}
          </span>
        </h1>
      ) : null}
      {children}
    </div>
  );
}
