import { randomUUID } from 'node:crypto';
import type { PollBlock, PollCreateBody } from '@nodus/contracts';
import { ErrorCode, normalizePollOptionText } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { PollDraft } from './poll.types.js';

/**
 * Сборка черновика опроса (#1121): ID опроса и вариантов выдаются здесь,
 * чтобы payload-снапшот сообщения и строки БД ссылались на одни и те же
 * значения. В личной переписке анонимность принудительно выключена — имён
 * всего двое, режим ничего не скрывает.
 */
export function buildPollDraft(
  body: PollCreateBody,
  conversationType: string,
  pollId: string = randomUUID(),
): PollDraft {
  const closesAt = body.closesAt ? new Date(body.closesAt) : null;
  if (closesAt !== null && (Number.isNaN(closesAt.getTime()) || closesAt.getTime() <= Date.now())) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Poll closesAt must be a future date');
  }
  return {
    pollId,
    question: body.question.trim(),
    options: body.options.map((text) => ({
      id: randomUUID(),
      text: normalizePollOptionText(text),
    })),
    multiple: body.multiple,
    anonymous: conversationType === 'direct' ? false : body.anonymous,
    revote: body.revote,
    closesAt,
  };
}

/** Статический блок сообщения-опроса (payload): вопрос/варианты/настройки. */
export function buildPollBlock(draft: PollDraft): PollBlock {
  return {
    kind: 'poll',
    pollId: draft.pollId,
    question: draft.question,
    options: draft.options.map((option) => ({ id: option.id, text: option.text })),
    multiple: draft.multiple,
    anonymous: draft.anonymous,
    revote: draft.revote,
    closesAt: draft.closesAt?.toISOString() ?? null,
  };
}
