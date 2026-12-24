import { Fragment } from 'react';
import { ui, type ConversationListItem, type UserListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../../shared/auth-store.js';
import {
  ConversationAvatar,
  conversationTypeIcon,
} from '../../../shared/chat/conversation-avatar.js';
import { conversationSubtitle, conversationTitle } from '../../../shared/chat/conversations.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type {
  MessengerRecentSearchEntry,
  RecentConversationSearchEntry,
} from '../lib/messenger-recent-search.js';
import { MessengerPersonRow } from './messenger-people-matches.js';

const ROW_CLASS =
  'mx-1 flex w-[calc(100%-0.5rem)] items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none';

function RecentConversationFallbackAvatar({ entry }: { entry: RecentConversationSearchEntry }) {
  const Icon =
    entry.conversationType === 'direct' ? null : conversationTypeIcon[entry.conversationType];
  if (entry.avatarUrl || !Icon) {
    return (
      <PersonAvatar name={entry.title} avatarUrl={entry.avatarUrl} className="mt-0.5 size-9" />
    );
  }
  return (
    <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
      <Icon className="size-4" strokeWidth={1.75} />
    </span>
  );
}

/**
 * Секция «Недавний поиск» мессенджера (#1827, модель Битрикс24): последние
 * сотрудники и беседы, открытые из результатов поиска. Рисуется над полным
 * справочником сотрудников в фокусе пустого поиска; пустая история — null.
 */
export function MessengerRecentSearch({
  entries,
  people = [],
  conversations = [],
  onPickUser,
  onPickConversation,
  onClear,
}: {
  entries: MessengerRecentSearchEntry[];
  /** Живые сотрудники для обновления снапшота (при фокусе — весь справочник). */
  people?: UserListItem[];
  /** Живые беседы для обновления снапшота и аватара. */
  conversations?: ConversationListItem[];
  onPickUser: (userId: string) => void;
  onPickConversation: (entry: RecentConversationSearchEntry) => void;
  onClear?: () => void;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  if (entries.length === 0) return null;
  const peopleById = new Map(people.map((person) => [person.id, person]));
  const conversationsById = new Map(
    conversations.map((conversation) => [conversation.id, conversation]),
  );
  return (
    <div data-slot="recent-search">
      <div className="flex items-center justify-between gap-2 px-3.5 pt-2.5 pb-1">
        <p className="text-label-sm font-medium text-muted-foreground">
          {ui.chat.recentSearchTitle}
        </p>
        {onClear ? (
          <button
            type="button"
            onClick={onClear}
            className="cursor-pointer rounded px-1 text-label-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            {ui.chat.recentSearchClear}
          </button>
        ) : null}
      </div>
      {entries.map((entry, index) => {
        const separator =
          index > 0 ? (
            <div aria-hidden data-sep className="mx-3.5 border-t border-border/60" />
          ) : null;
        if (entry.kind === 'user') {
          const live = peopleById.get(entry.id);
          const person =
            live ??
            ({
              id: entry.id,
              displayName: entry.title,
              avatarUrl: entry.avatarUrl,
              positionName: entry.positionName,
              departmentName: entry.departmentName,
              status: 'active',
            } as UserListItem);
          return (
            <Fragment key={`user:${entry.id}`}>
              {separator}
              <MessengerPersonRow person={person} onPick={onPickUser} />
            </Fragment>
          );
        }
        const liveConversation = conversationsById.get(entry.id);
        const title = liveConversation ? conversationTitle(liveConversation, meId) : entry.title;
        const subtitle = liveConversation ? conversationSubtitle(liveConversation) : entry.subtitle;
        return (
          <Fragment key={`conversation:${entry.id}`}>
            {separator}
            <button
              type="button"
              data-row
              onClick={() => onPickConversation(entry)}
              className={cn(ROW_CLASS)}
            >
              {liveConversation ? (
                <ConversationAvatar
                  conversation={liveConversation}
                  meId={meId}
                  className="mt-0.5 size-9"
                  presenceRing="card"
                />
              ) : (
                <RecentConversationFallbackAvatar entry={entry} />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm leading-snug font-medium text-foreground">
                  {title}
                </span>
                <span className="block truncate text-xs leading-snug text-muted-foreground">
                  {subtitle}
                </span>
              </span>
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}
