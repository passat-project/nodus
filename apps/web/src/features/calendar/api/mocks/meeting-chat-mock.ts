import {
  EMPTY_UNREAD_BUCKETS,
  ui,
  type ChatMessage,
  type ConversationListItem,
} from '@nodus/contracts';

import { demoConversations, demoMessages } from '../../../../shared/mocks/data/chat.js';
import { meetingLink, meetingWhen } from '../../lib/meeting-calendar.js';
import { notFound, occurrenceAt, type MeetingSeries } from './meeting-series.js';
import type { MockActor } from './resources-mock-store.js';

/**
 * Чат встречи в демо-мире: один групповой чат на серию. Первое обращение создаёт его из
 * участников и первым сообщением кладёт ссылку на встречу; дальше возвращается он же,
 * а приглашённые позже добавляются в состав.
 */
export function meetingChat(
  series: MeetingSeries,
  actor: MockActor,
  stamp: string,
): ConversationListItem {
  const { body, attendees, occurrenceStart } = occurrenceAt(series, stamp);
  const actorAttendee = attendees.find((a) => a.user.id === actor.id);
  if (!actorAttendee || actorAttendee.status === 'declined') return notFound();
  const author = actorAttendee.user;
  const members = attendees.filter((a) => a.status !== 'declined').map((a) => a.user);
  const existing = demoConversations.find((c) => c.id === series.chatId);
  if (existing) {
    for (const user of members)
      if (!existing.membersPreview.some((m) => m.id === user.id))
        existing.membersPreview.push(user);
    existing.membersCount = existing.membersPreview.length;
    return existing;
  }
  const id = crypto.randomUUID();
  const link = meetingLink({ id: series.id, occurrenceStart });
  const message: ChatMessage = {
    id: crypto.randomUUID(),
    conversationId: id,
    seq: 1,
    clientMessageId: crypto.randomUUID(),
    author,
    text: `${ui.calendar.meetings.chatIntro(body.title, meetingWhen(body))}\n${link}`,
    textFormat: 'plain',
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: new Date().toISOString(),
  };
  const conversation: ConversationListItem = {
    id,
    type: 'group',
    title: body.title.slice(0, 128),
    avatarUrl: null,
    myRole: 'owner',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'member',
      removeMembers: 'admin',
      post: 'member',
      manageSettings: 'owner',
    },
    draft: null,
    visibility: 'closed',
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: members,
    membersCount: members.length,
    lastMessage: message,
    lastActivityAt: null,
    unreadCount: 0,
    unread: { ...EMPTY_UNREAD_BUCKETS },
    myLastReadSeq: 1,
    pinned: false,
    muted: false,
    snoozed: false,
  };
  demoConversations.unshift(conversation);
  demoMessages.push(message);
  series.chatId = id;
  return conversation;
}
