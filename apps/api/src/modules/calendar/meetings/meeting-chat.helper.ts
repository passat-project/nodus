import {
  ErrorCode,
  ui,
  type AuthUser,
  type ConversationListItem,
  type MeetingChatBody,
} from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { MeetingChatPort } from '../../chat/ports/meeting-chat.port.js';
import { resolveTargetOccurrence } from './meeting-occurrence.helper.js';
import type { MeetingsRepository } from './meetings.repository.js';
import {
  buildMeetingCardUrl,
  formatMeetingChatWhen,
  serializationRetryError,
} from './meetings-write.helpers.js';

/**
 * «Обсудить в чате» (`POST /calendar/events/:id/chat`):
 * - запрещает открытие чата для отменённых вхождений и отказавшихся (`declined`) участников;
 * - сериализует создание общего чата серии через `lockEventsForUpdate([currentRootId, event.id])`
 *   с перепроверкой `fresh`/`seriesRootId` (ретрай при смене корня) и привязкой `conversation_id`
 *   ДО отправки вводного сообщения (защита от TOCTOU-дублей и утечки в Web Push).
 */
export async function openMeetingSeriesChat(
  deps: {
    repo: MeetingsRepository;
    txRunner: TransactionRunner;
    meetingChat?: MeetingChatPort;
  },
  user: AuthUser,
  id: string,
  body: MeetingChatBody,
): Promise<ConversationListItem> {
  if (!deps.meetingChat) {
    throw new DomainException(ErrorCode.NOT_FOUND, 'Модуль чата отключён');
  }
  const event = await deps.repo.findById(id);
  if (!event) {
    throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
  }
  const occ = resolveTargetOccurrence(event, body.occurrenceStart);
  const actorAttendee = occ?.attendees.find((a) => a.userId === user.id);
  // Общий чат серии доступен только участникам мастер-события: разовый гость одного дня (`scope: 'this'`)
  // не может ни создать/захватить чат серии, ни получить доступ к истории переписки всей приватной серии.
  const isMasterMember =
    event.organizerId === user.id || event.attendees.some((a) => a.userId === user.id);
  if (
    !occ ||
    occ.cancelledAt ||
    !actorAttendee ||
    actorAttendee.status === 'declined' ||
    !isMasterMember
  ) {
    throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
  }

  const ex = event.exceptions.find(
    (item) => item.occurrenceStart.toISOString() === occ.occurrenceStart,
  );
  // Запрещаем открывать/создавать общий чат серии из приватного или суженного по составу исключения дня.
  const isRestrictedOccurrence = Boolean(
    ex &&
    ((ex.overrideVisibility === 'private' && event.visibility !== 'private') ||
      (ex.overrideAttendeesSet &&
        event.attendees.some(
          (a) => a.userId !== event.organizerId && !ex.overrideAttendeeIds.includes(a.userId),
        ))),
  );
  if (isRestrictedOccurrence) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Общий чат серии недоступен для приватного или ограниченного по составу вхождения',
    );
  }

  let currentRootId = event.seriesRootId ?? event.id;
  const existingConversationId =
    event.conversationId ??
    (await deps.repo.findSeriesConversationId(event.id, event.seriesRootId));
  // Состав, заголовок и вводное сообщение общего чата серии строим строго по мастер-событию.
  const activeMemberIds = [
    event.organizerId,
    ...event.attendees.filter((a) => a.rsvpStatus !== 'declined').map((a) => a.userId),
  ];
  const masterTitle = event.title;
  const introText = `${ui.calendar.meetings.chatIntro(masterTitle, formatMeetingChatWhen(occ))}\n${buildMeetingCardUrl(event.id, occ.occurrenceStart)}`;

  const runClaim = <T>(fn: Parameters<TransactionRunner['run']>[0]): Promise<T> =>
    typeof deps.txRunner.runRetryable === 'function'
      ? (deps.txRunner.runRetryable(fn, { attempts: 4 }) as Promise<T>)
      : (deps.txRunner.run(fn) as Promise<T>);

  return deps.meetingChat.openOrCreateMeetingGroup({
    existingConversationId,
    actorId: user.id,
    allowAutoJoinActor: isMasterMember,
    title: masterTitle,
    memberIds: activeMemberIds,
    introText,
    claimSeriesConversation: (createdId) =>
      runClaim(async (tx) => {
        if (typeof deps.repo.lockEventsForUpdate === 'function') {
          await deps.repo.lockEventsForUpdate([currentRootId, event.id], tx);
        } else {
          await deps.repo.lockEventForUpdate(currentRootId, tx);
        }
        const fresh = await deps.repo.findById(event.id, tx);
        const stillMasterMember = Boolean(
          fresh &&
          !fresh.cancelledAt &&
          (fresh.organizerId === user.id ||
            fresh.attendees.some((a) => a.userId === user.id && a.rsvpStatus !== 'declined')),
        );
        if (!fresh || !stillMasterMember) {
          throw new DomainException(
            ErrorCode.CALENDAR_EVENT_NOT_FOUND,
            ui.calendar.meetings.missing,
          );
        }
        const actualRootId = fresh.seriesRootId ?? fresh.id;
        if (actualRootId !== currentRootId) {
          currentRootId = actualRootId;
          throw serializationRetryError();
        }
        const winner = await deps.repo.findSeriesConversationId(fresh.id, fresh.seriesRootId, tx);
        if (winner) return { conversationId: winner, claimed: false };
        await deps.repo.attachSeriesConversation(fresh.id, fresh.seriesRootId, createdId, tx);
        return { conversationId: createdId, claimed: true };
      }),
  });
}
