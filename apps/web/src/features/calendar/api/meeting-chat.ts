import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ui,
  type ConversationListItem,
  type Meeting,
  type MeetingChatBody,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { invalidateNow } from '../../../shared/api/task-invalidate.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useChatDrafts } from '../../../shared/chat/chat-drafts.js';
import { chatKeys } from '../../../shared/chat/chat-keys.js';
import { invalidateConversationLists } from '../../../shared/chat/conversation-list-invalidation.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import type { TaskCreatePrefill } from '../../../shared/tasks/task-create-draft.js';
import { sourceTaskDescription, type TaskSource } from '../../../shared/tasks/task-source.js';
import { meetingLink, meetingWhen } from '../lib/meeting-calendar.js';

const t = ui.calendar.meetings;

/** Первая строка обсуждения встречи и ссылка на её карточку следующей строкой. */
export function meetingChatIntro(meeting: Meeting, link = meetingLink(meeting)) {
  return `${t.chatIntro(meeting.title, meetingWhen(meeting))}\n${link}`;
}

/**
 * «Обсудить в чате». Вдвоём — личная переписка с собеседником. От трёх человек — общий чат
 * встречи: один на всю серию, повторное нажатие открывает его же. Сервер создаёт чат из
 * участников встречи и первым сообщением кладёт в него ссылку на встречу.
 */
export function useMeetingChat() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (meeting: Meeting) => {
      const me = useAuthStore.getState().user?.id;
      const others = meeting.attendees.filter((a) => a.user.id !== me);
      if (!others.length) throw new Error(t.chatError);
      const conversation =
        others.length === 1
          ? await api<ConversationListItem>(`/chat/conversations/direct/${others[0]!.user.id}`, {
              method: 'POST',
            })
          : await api<ConversationListItem>(`/calendar/events/${meeting.id}/chat`, {
              method: 'POST',
              body: { occurrenceStart: meeting.occurrenceStart } satisfies MeetingChatBody,
            });
      // Раскрываем скрытую беседу и ждём обновления списка до перехода (gotcha msw-query.md).
      await api(`/chat/conversations/${conversation.id}`, {
        method: 'PATCH',
        body: { hidden: false },
      });
      invalidateConversationLists(client);
      const base = chatKeys.conversations();
      await Promise.all([
        invalidateNow(client, base, { exact: true }),
        invalidateNow(client, [...base, 'scope']),
        invalidateNow(client, chatKeys.unreadSummary()),
      ]);
      return conversation;
    },
    onError: () => toast.error(t.chatError),
  });
}

/**
 * Открывает обсуждение. В личной переписке ссылка на встречу ложится в поле ввода, а не
 * отправляется сама: переписка живёт дольше встречи, и повторное нажатие её не засоряет.
 */
export function openMeetingChat(conversation: ConversationListItem, meeting: Meeting) {
  const key = `conversation:${conversation.id}`;
  const drafts = useChatDrafts.getState();
  if (conversation.type === 'direct' && !drafts.drafts[key]?.text)
    drafts.setText(key, `${meetingChatIntro(meeting)}\n`);
  openCardViaBridge({ kind: 'messenger', id: conversation.id });
}

/**
 * «Создать задачу» из встречи: в окне — её название, шапка «на основе какой встречи»
 * и повестка цитатой. Ссылка на встречу показана строкой-связкой и попадает в описание
 * сохранённой задачи, чтобы из задачи можно было вернуться к встрече.
 */
export function meetingTaskPrefill(meeting: Meeting): TaskCreatePrefill {
  const source: TaskSource = { kind: 'meeting', url: meetingLink(meeting) };
  return {
    title: meeting.title,
    description: sourceTaskDescription(
      t.taskHeader(meeting.title, meetingWhen(meeting)),
      meeting.description ?? '',
      source,
    ),
    source,
    contextLabel: ui.taskCreate.contextFromMeeting,
  };
}
