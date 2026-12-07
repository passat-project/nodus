import { Inbox, MailCheck, Send } from 'lucide-react';
import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';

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
