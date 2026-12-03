import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { PollRow } from './poll.types.js';

/** Максимум вариантов в опросе (канон Telegram, #1121). */
export const MAX_POLL_OPTIONS = 12;

/** Максимум своих вариантов от одного участника — защита от спама. */
export const MAX_POLL_OPTIONS_PER_USER = 3;

/** Опрос закрыт вручную или по времени: голосовать/добавлять нельзя. */
export function assertPollOpen(poll: PollRow): void {
  if (poll.closedAt !== null || (poll.closesAt !== null && poll.closesAt <= new Date())) {
    throw new DomainException(ErrorCode.CHAT_POLL_CLOSED, 'Poll is closed');
  }
}
