import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { TabUnreadBadge } from '../../../shared/chat/tab-unread-badge.js';

/**
 * Мобильная полоса вкладок списка бесед («Чаты» | «Чаты задач и писем», #1283):
 * единый строгий стиль с нижним подчёркиванием (как в Письмах и Компании),
 * неизменный `font-medium` без сдвигов (`Δx = 0px`, `Δh = 0px`).
 */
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
    { id: 'chats' as const, label: ui.chat.tabChats, count: chatsUnread },
    { id: 'tasks' as const, label: ui.chat.tabTaskChats, count: entitiesUnread },
  ];

  return (
    <div
      role="tablist"
      aria-label={ui.nav.chat}
      data-no-scrollbar
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card px-3"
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
              'relative flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors',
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
  );
}
