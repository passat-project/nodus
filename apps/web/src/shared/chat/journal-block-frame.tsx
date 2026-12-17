import type { ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';

import {
  formatDateTime,
  formatDateTimeCompact,
  formatTime,
  shortPersonName,
} from '../lib/format.js';

/**
 * Каркас «служебной строки» ленты чата (#1446, #733): запись журнала (переход,
 * действие, отметка сбора, сообщение шага, системное событие), а не реплика.
 *
 * Рисуется без аватара на всю ширину ленты (аватарки принадлежат только живым
 * пузырям людей): для событий от человека имя пишется инлайн в начале той же
 * строки (`Имя Фамилия · событие`), чтобы не добавлять лишних строк и сразу
 * показывать автора; для системных акторов (`task_overdue`, авто-веха, история
 * Bitrix24) имя не добавляется. Заголовок течёт единым inline-потоком, а время
 * через `float-right` прижимается к правому краю последней строки — в узкой
 * ленте (шторка задачи) нет сиротливого обрыва после имени и пустой строки под
 * время. В многодневных пачках (`showDate`) справа выводится «ДД.ММ, ЧЧ:ММ».
 */
export function JournalBlockFrame({
  message,
  icon,
  systemActor = false,
  showDate = false,
  header,
  children,
}: {
  message: ChatMessage;
  /** Иконка типа события в левой колонке строки (14px, оптический центр первой строки). */
  icon: ReactNode;
  /** Чисто системное событие без человека-автора (просрочка, авто-веха,
   *  исторический Bitrix24): не добавляет имя автора в строку и в `title` даты. */
  systemActor?: boolean;
  /** Показывать короткую дату рядом со временем («09.12, 12:10») — для строк
   *  внутри многодневной пачки системных логов, чтобы не дробить её чипами дней. */
  showDate?: boolean;
  /** Inline-содержимое заголовочной строки (без иконки и имени автора). */
  header: ReactNode;
  /** Дополнительные строки под заголовком (текст причины, итог и т. п.). */
  children?: ReactNode;
}) {
  const authorName = systemActor ? null : shortPersonName(message.author.displayName);
  const timeTitle = authorName
    ? `${authorName} · ${formatDateTime(message.createdAt)}`
    : formatDateTime(message.createdAt);
  const timeText = showDate
    ? formatDateTimeCompact(message.createdAt)
    : formatTime(message.createdAt);

  return (
    <div className="flex w-full min-w-0 py-0.5">
      <div
        data-journal-row=""
        className="flex min-w-0 flex-1 flex-col gap-1 rounded-md border border-border bg-muted/30 px-2.5 py-1"
      >
        <div className="flex min-w-0 items-start gap-1.5">
          <span className="mt-[2px] inline-flex shrink-0 text-muted-foreground">{icon}</span>
          <p className="flow-root min-w-0 flex-1 text-xs leading-[1.45] wrap-anywhere text-muted-foreground">
            {authorName ? (
              <>
                <span className="font-medium text-foreground/85">{authorName}</span>
                <span aria-hidden> · </span>
              </>
            ) : null}
            {header}
            {!children ? (
              <time
                dateTime={message.createdAt}
                title={timeTitle}
                className="float-right mt-[3px] ml-2 font-mono text-[11px] leading-none text-muted-foreground tabular-nums"
              >
                {timeText}
              </time>
            ) : null}
          </p>
        </div>
        {children ? (
          <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-2 gap-y-1">
            <div className="min-w-0 flex-1 basis-auto">{children}</div>
            <time
              dateTime={message.createdAt}
              title={timeTitle}
              className="ml-auto shrink-0 font-mono text-[11px] leading-none text-muted-foreground tabular-nums"
            >
              {timeText}
            </time>
          </div>
        ) : null}
      </div>
    </div>
  );
}
