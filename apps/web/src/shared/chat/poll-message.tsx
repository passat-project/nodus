import type { ChatMessage, PollView } from '@nodus/contracts';

import { PollCard } from './poll-card.js';

/**
 * Содержимое пузыря-опроса (#1121, #1359): карточка с единым центрированным
 * нижним слотом («2 голоса ›» / «Голосовать» / «Посмотреть голоса (N)»).
 * Вынесено из `chat-message`, чтобы тот не разрастался.
 */
export function PollMessageBody({
  message,
  mine,
  disabled,
}: {
  message: ChatMessage;
  mine: boolean;
  disabled: boolean;
}) {
  return <PollCard message={message} mine={mine} disabled={disabled} />;
}

/** Опрос шире обычного пузыря — 11–17 см, но не больше ширины ленты.
 *  Минимум живёт на пузыре: процент в min-width ребёнка считался от
 *  shrink-to-fit ширины пузыря и схлопывался (#1121). */
export function pollBubbleClass(poll: PollView | null | undefined): string | undefined {
  return poll ? 'w-fit max-w-[min(100%,17cm)]' : undefined;
}

/** Нижний резерв пузыря: у опроса без реакций `pb-[11px]` ставит низ шрифта
 *  нижней кнопки чуть выше центра метки времени MetaPin (канон Telegram, #1359);
 *  у важного — резерв под чипы на кромке. */
export function pollBubblePadding(
  poll: PollView | null | undefined,
  urgent: boolean,
  hasReactions = false,
): string {
  if (poll) return hasReactions ? 'pb-[8px]' : 'pb-[11px]';
  return urgent ? 'pb-[14px] min-w-28' : 'pb-[8px]';
}
