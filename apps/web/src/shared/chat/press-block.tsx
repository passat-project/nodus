import { CornerDownRight, Undo2 } from 'lucide-react';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { JournalBlockFrame } from './journal-block-frame.js';
import { LinkifiedText } from './message-text.js';

/** Склонение по числу (файл/файла/файлов, сотрудник/…). */
function plural(n: number, forms: readonly [string, string, string]): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

/**
 * Блок отметки сбора в ленте чата (#434, #733): «↪ Имя Фамилия · Завершить ·
 * сдал результат» с текстом результата или «↩ Имя Фамилия · Завершить · вернул
 * на доработку · 2 сотрудника» с причиной. Запись журнала, не пузырь; рисуется
 * без аватара на всю ширину ленты в `JournalBlockFrame` со временем справа.
 */
export function PressBlock({
  message,
  showDate = false,
}: {
  message: ChatMessage;
  /** Показывать короткую дату рядом со временем (внутри многодневной пачки). */
  showDate?: boolean;
}) {
  const block = message.block;
  if (!block || block.kind !== 'task_press') return null;
  return (
    <JournalBlockFrame
      message={message}
      icon={
        block.state === 'returned' ? (
          <Undo2 className="size-[0.7rem] shrink-0" strokeWidth={1.75} aria-hidden />
        ) : (
          <CornerDownRight className="size-[0.7rem] shrink-0" strokeWidth={1.75} aria-hidden />
        )
      }
      showDate={showDate}
      header={
        <>
          <span className="font-medium text-foreground">{block.transitionName}</span>
          <span aria-hidden> · </span>
          <span>
            {block.state === 'returned'
              ? ui.chat.pressBlock.returned
              : ui.chat.pressBlock.submitted}
          </span>
          {block.state === 'returned' && block.returnCount ? (
            <>
              <span aria-hidden> · </span>
              <span>
                {block.returnCount} {plural(block.returnCount, ui.chat.pressBlock.returnedPeople)}
              </span>
            </>
          ) : null}
          {block.state === 'pressed' && block.fileCount ? (
            <>
              <span aria-hidden> · </span>
              <span>
                {block.fileCount} {plural(block.fileCount, ui.chat.transitionBlock.files)}
              </span>
            </>
          ) : null}
        </>
      }
    >
      {message.text ? (
        <p className="text-sm leading-snug wrap-anywhere whitespace-pre-wrap">
          {block.state === 'returned' ? (
            <span className="text-muted-foreground">{ui.chat.pressBlock.reason}: </span>
          ) : null}
          <LinkifiedText text={message.text} />
        </p>
      ) : null}
    </JournalBlockFrame>
  );
}
