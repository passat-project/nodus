import { Inbox, MailCheck, Send } from 'lucide-react';
import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';

/** Заголовки, иконки и тексты пустых состояний ящиков корреспонденции (#55). */
export const LETTER_JOURNAL_COPY = {
  new: {
    label: ui.letters.tabs.new,
    icon: MailCheck,
    empty: ui.letters.list.newEmpty,
    hint: ui.letters.list.newEmptyHint,
  },
  incoming: {
    label: ui.letters.tabs.incoming,
    icon: Inbox,
    empty: ui.letters.list.incomingEmpty,
    hint: ui.letters.list.incomingEmptyHint,
  },
  outgoing: {
    label: ui.letters.tabs.outgoing,
    icon: Send,
    empty: ui.letters.list.outgoingEmpty,
    hint: ui.letters.list.outgoingEmptyHint,
  },
} as const;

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
  if (isMobile) {
    return <div className="shrink-0">{children}</div>;
  }
  return (
    <div className="flex h-14 shrink-0 items-center gap-3 px-6">
      <h1 className="flex shrink-0 items-baseline gap-2 text-xl font-semibold text-balance text-foreground">
        {ui.letters.title}
        <span className="inline-block min-w-8 font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
          {count}
        </span>
      </h1>
      {children}
    </div>
  );
}
