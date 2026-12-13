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
import { buildMeetingCardUrl, formatMeetingChatWhen } from './meetings-write.helpers.js';

/**
 * «Обсудить в чате» (`POST /calendar/events/:id/chat`):
 * находит общий групповой чат серии (`id = rootId OR series_root_id = rootId`) или создаёт новый
 * со ссылкой на конкретное вхождение и привязывает его ко всем частям серии.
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
  if (!occ || !occ.attendees.some((a) => a.userId === user.id)) {
    throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
  }
  const existingConversationId =
    event.conversationId ??
    (await deps.repo.findSeriesConversationId(event.id, event.seriesRootId));
  const introText = `${ui.calendar.meetings.chatIntro(occ.title, formatMeetingChatWhen(occ))}\n${buildMeetingCardUrl(event.id, occ.occurrenceStart)}`;
  const conversation = await deps.meetingChat.openOrCreateMeetingGroup({
    existingConversationId,
    actorId: user.id,
    title: occ.title,
    memberIds: occ.attendees.map((a) => a.userId),
    introText,
  });
  if (conversation.id !== existingConversationId) {
    await deps.txRunner.run((tx) =>
      deps.repo.attachSeriesConversation(event.id, event.seriesRootId, conversation.id, tx),
    );
  }
  return conversation;
}
