import type { ReactNode } from 'react';
import { Message } from '@nodus/ui/components/message';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Строка сообщения (#1121): у опроса — контейнер запросов, чтобы ширина
 * карточки `11–17 см` считалась от строки ленты, а не от shrink-to-fit
 * пузыря. Вынесено из chat-message, чтобы файл не разрастался (I5).
 */
export function ChatMessageRow({
  atEnd,
  poll,
  children,
}: {
  atEnd: boolean;
  poll: boolean;
  children: ReactNode;
}) {
  return (
    <Message align={atEnd ? 'end' : 'start'} className={cn('group/msg', poll && '@container')}>
      {children}
    </Message>
  );
}
