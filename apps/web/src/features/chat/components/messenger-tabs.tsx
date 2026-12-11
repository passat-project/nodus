import { useEffect } from 'react';
import type { UnreadBuckets } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { CIRCUIT_REMEASURE } from '../../../app/shell/circuit-geometry.js';
import { NAV_MODULES } from '../../../app/shell/nav-registry.js';
import { useChatUnreadSummary } from '../../../shared/chat/chat-queries.js';
import { TabUnreadBadge } from '../../../shared/chat/tab-unread-badge.js';
import type { ChatTab } from './messenger-body.js';

const CHAT_TABS = NAV_MODULES.find((m) => m.id === 'chat')?.tabs ?? [];

/**
 * Вкладки ПОЛНОЭКРАННОЙ карточки мессенджера (`Чаты | Проекты | Задачи | Письма | Настройка`, #456):
 * единый реестр `NAV_MODULES`, порты `data-tab-port` для контура и `TabUnreadBadge` по `UnreadBuckets`.
 */
export function MessengerTabs({
  tab,
  onChange,
}: {
  tab: ChatTab;
  onChange: (tab: ChatTab) => void;
}) {
  const { data: unread } = useChatUnreadSummary();
  const unreadFor = (id: string): UnreadBuckets | undefined => {
    if (!unread) return undefined;
    if (id === 'chats') return unread.chats;
    if (id === 'projects') return unread.projects;
    if (id === 'tasks') return unread.tasks;
    if (id === 'letters') return unread.letters;
    return undefined;
  };

  const unreadKey = unread
    ? `${unread.chats.urgent}:${unread.chats.important}:${unread.chats.normal}:${unread.chats.quiet}|${unread.projects.urgent}:${unread.projects.important}:${unread.projects.normal}:${unread.projects.quiet}|${unread.tasks.urgent}:${unread.tasks.important}:${unread.tasks.normal}:${unread.tasks.quiet}|${unread.letters.urgent}:${unread.letters.important}:${unread.letters.normal}:${unread.letters.quiet}`
    : '';

  useEffect(() => {
    window.dispatchEvent(new Event(CIRCUIT_REMEASURE));
  }, [tab, unreadKey]);

  return (
    <nav className="flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden">
      {CHAT_TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          data-tab-port
          data-active={tab === t.id ? 'true' : undefined}
          onClick={() => onChange(t.id as ChatTab)}
          className={cn(
            'relative flex h-full shrink-0 items-center px-4 text-sm font-medium whitespace-nowrap transition-colors',
            tab === t.id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground/80',
          )}
        >
          <span data-tab-label>{t.label}</span>
          <TabUnreadBadge unread={unreadFor(t.id)} />
        </button>
      ))}
    </nav>
  );
}
