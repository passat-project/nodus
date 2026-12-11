import type { ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTime, formatTime, shortPersonName } from '../lib/format.js';
import { personTone } from '../ui/person-tone.js';
import { MessageAuthorAvatar } from './message-avatar.js';

/**
 * Каркас «служебной строки» ленты чата (#1446): запись журнала (переход,
 * действие, отметка сбора), а не реплика. Тонкая рамка без вертикального
 * воздуха: заголовок события и подпись «кто · во сколько» лежат в ОДНОЙ
 * строке (подпись прижата вправо, при нехватке ширины переносится целиком,
 * не обрезаясь), отдельных строк имени над блоком и подписи под ним нет —
 * активная переписка не теряет высоту. Дата в подписи не нужна: день уже
 * назван разделителем ленты, полная дата — в подсказке времени.
 */
export function JournalBlockFrame({
  message,
  mine,
  avatarSlot,
  header,
  children,
}: {
  message: ChatMessage;
  mine: boolean;
  /** Аватар автора рисует серия сообщений: на последнем сообщении серии он
   *  стоит у блока, на остальных слот пуст. */
  avatarSlot: 'avatar' | 'none';
  /** Содержимое заголовочной строки: иконка, название события, детали. */
  header: ReactNode;
  /** Дополнительные строки под заголовком (текст причины и т. п.). */
  children?: ReactNode;
}) {
  return (
    <div className={cn('flex w-full min-w-0 gap-2 py-0.5', mine && 'flex-row-reverse')}>
      {avatarSlot === 'avatar' ? (
        <MessageAuthorAvatar
          author={message.author}
          mine={mine}
          className="mt-auto shrink-0"
          avatarClassName="size-8"
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col rounded-md border border-border bg-muted/30 px-2.5 py-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          {header}
          <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-[11px]">
            <span className={cn('font-medium', personTone(message.author.id))}>
              {shortPersonName(message.author.displayName)}
            </span>
            <span aria-hidden>·</span>
            <time
              dateTime={message.createdAt}
              title={formatDateTime(message.createdAt)}
              className="tabular-nums"
            >
              {formatTime(message.createdAt)}
            </time>
          </span>
        </p>
        {children}
      </div>
    </div>
  );
}
