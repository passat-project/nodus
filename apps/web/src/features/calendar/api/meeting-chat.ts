import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ui,
  type ConversationListItem,
  type CreateConversationBody,
  type Meeting,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { invalidateConversationLists } from '../../../shared/chat/conversation-list-invalidation.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';

export function useMeetingChat() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (meeting: Meeting) => {
      const me = useAuthStore.getState().user?.id;
      const memberIds = meeting.attendees.map((a) => a.user.id).filter((id) => id !== me);
      if (!memberIds.length) throw new Error(ui.calendar.meetings.chatError);
      if (memberIds.length === 1) {
        return api<ConversationListItem>(`/chat/conversations/direct/${memberIds[0]}`, {
          method: 'POST',
        });
      }
      const body: CreateConversationBody = {
        type: 'group',
        title: meeting.title.slice(0, 128),
        memberIds,
      };
      return api<ConversationListItem>('/chat/conversations', { method: 'POST', body });
    },
    onSuccess: () => invalidateConversationLists(client),
    onError: () => toast.error(ui.calendar.meetings.chatError),
  });
}

export function openMeetingChat(conversation: ConversationListItem) {
  openCardViaBridge({ kind: 'messenger', id: conversation.id });
}
