import { create } from 'zustand';
import type { MessageMentionInvite } from '@nodus/contracts';

/**
 * Стор плашек приглашения упомянутых не-участников в наблюдатели (#440):
 * после отправки сообщения в чате задачи или письма сервер возвращает
 * `mentionInvite` с активными не-участниками и признаком права `canInvite`.
 * Хранится по ключу `scope` композера (`conversation:<id>` / `thread:<rootId>`),
 * чтобы плашка одинаково работала в карточке задачи, карточке письма и
 * общем мессенджере `/chat`.
 */
interface MentionInviteState {
  invites: Record<string, MessageMentionInvite>;
  set: (scope: string, invite: MessageMentionInvite) => void;
  clear: (scope: string) => void;
}

export const useMentionInviteStore = create<MentionInviteState>()((set) => ({
  invites: {},
  set: (scope, invite) => set((state) => ({ invites: { ...state.invites, [scope]: invite } })),
  clear: (scope) =>
    set((state) => {
      if (!(scope in state.invites)) return state;
      const next = { ...state.invites };
      delete next[scope];
      return { invites: next };
    }),
}));
