import type { ChatMessage, PollView } from '@nodus/contracts';

import { PollCard } from './poll-card.js';
import { PollMetaLink } from './poll-card-dialogs.js';

/**
 * Содержимое пузыря-опроса (#1121): карточка и ссылка «Посмотреть голоса»
 * в нижней строке. Вынесено из chat-message, чтобы тот не разрастался.
 */
export function PollMessageBody({
  message,
  disabled,
}: {
  message: ChatMessage;
  disabled: boolean;
}) {
  return (
    <>
      <PollCard message={message} disabled={disabled} votersLink="none" />
      <PollMetaLink message={message} disabled={disabled} />
    </>
  );
}

/** Опрос шире обычного пузыря — до 17 см, но не больше ширины ленты. */
export function pollBubbleClass(poll: PollView | null | undefined): string | undefined {
  return poll ? 'max-w-[min(100%,17cm)]' : undefined;
}

/** Нижний резерв пузыря: у опроса — строка ссылки/времени; у важного — чипы. */
export function pollBubblePadding(poll: PollView | null | undefined, urgent: boolean): string {
  if (poll) return 'pb-[32px]';
  return urgent ? 'pb-[14px] min-w-28' : 'pb-[8px]';
}
