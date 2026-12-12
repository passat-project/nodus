import type { ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTime, formatTime, shortPersonName } from '../lib/format.js';
import { MessageAuthorAvatar } from './message-avatar.js';

/**
 * Каркас «служебной строки» ленты чата (#1446): запись журнала (переход,
 * действие, отметка сбора, сообщение шага), а не реплика. Имя автора текстом
 * не пишется (кто совершил действие, видно по аватару слева и в подсказке
 * времени), поэтому заголовок события свободно переносится в узком чате и не
 * обрезается. Время — как в пузырях, мелким моно-кеглем справа внизу (если
 * тела нет — в той же строке справа, если тело короткое — на уровне его
 * строки, если длинное — в правом нижнем углу).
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
  const timeNode = (
    <time
      dateTime={message.createdAt}
      title={`${shortPersonName(message.author.displayName)} · ${formatDateTime(message.createdAt)}`}
      className="ml-auto shrink-0 font-mono text-[11px] leading-none text-muted-foreground tabular-nums"
    >
      {formatTime(message.createdAt)}
    </time>
  );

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
      <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-md border border-border bg-muted/30 px-2.5 py-1">
        {children ? (
          <>
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
              {header}
            </p>
            <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-2 gap-y-1">
              <div className="min-w-0 flex-1 basis-auto">{children}</div>
              {timeNode}
            </div>
          </>
        ) : (
          <p className="flex min-w-0 flex-wrap items-end justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              {header}
            </span>
            {timeNode}
          </p>
        )}
      </div>
    </div>
  );
}
