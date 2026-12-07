import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { TabUnreadBadge } from '../../../shared/chat/tab-unread-badge.js';

/** Виды меняют ленту; поиск портала открывается единственной лупой в шапке. */
export function MobileChatFilterPills({
  tab,
  chatsUnread,
  entitiesUnread,
  onTabChange,
}: {
  tab: 'chats' | 'tasks' | 'settings';
  chatsUnread: number;
  entitiesUnread: number;
  onTabChange: (tab: 'chats' | 'tasks') => void;
}) {
  const tabs = [
    { id: 'chats' as const, label: ui.mobile.chat.all, count: chatsUnread + entitiesUnread },
    { id: 'tasks' as const, label: ui.mobile.chat.work, count: entitiesUnread },
  ];

  return (
    <div data-mobile-tabs="" className="flex shrink-0 flex-col bg-card">
      <div
        role="tablist"
        aria-label={ui.nav.chat}
        data-no-scrollbar
        className="flex h-12 items-center gap-1 border-b border-border/60 px-3"
      >
        {tabs.map((item) => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onTabChange(item.id)}
              className={cn(
                'relative flex h-full shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors',
                selected
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{item.label}</span>
              <TabUnreadBadge count={item.count} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
