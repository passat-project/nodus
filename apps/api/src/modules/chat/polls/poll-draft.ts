import { randomUUID } from 'node:crypto';
import type { PollBlock, PollCreateBody } from '@nodus/contracts';
import { cleanPollText, ErrorCode } from '@nodus/contracts';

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
  const anonymous = conversationType === 'direct' ? false : body.anonymous;
  return {
    pollId,
    question: cleanPollText(body.question),
    options: body.options.map((text) => ({
      id: randomUUID(),
      text: cleanPollText(text),
    })),
    multiple: body.multiple,
    anonymous,
    revote: body.revote,
    // В анонимном опросе добавление своих вариантов отключено (#1359):
    // иначе запись createdById/лимита 3 варианта косвенно раскрывала бы автора.
    allowAddOptions: anonymous ? false : (body.allowAddOptions ?? false),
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
    allowAddOptions: draft.allowAddOptions,
    closesAt: draft.closesAt?.toISOString() ?? null,
  };
}
