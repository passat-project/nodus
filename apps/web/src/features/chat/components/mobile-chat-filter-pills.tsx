import { Search, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { TabUnreadBadge } from '../../../shared/chat/tab-unread-badge.js';

/**
 * Мобильная шапка списка бесед («Чаты» | «Чаты задач и писем» + строка поиска, #1283):
 * - строгие вкладки с нижним подчёркиванием и неизменным `font-medium` (`Δx = 0px`, `Δh = 0px`);
 * - под вкладками — полноценная строка поиска с подписью «Поиск» (как в Telegram и остальных
 *   разделах Nodus, без второй голой лупы под лупой глобального поиска).
 */
export function MobileChatFilterPills({
  tab,
  chatsUnread,
  entitiesUnread,
  onTabChange,
  query = '',
  onQueryChange,
}: {
  tab: 'chats' | 'tasks' | 'settings';
  chatsUnread: number;
  entitiesUnread: number;
  onTabChange: (tab: 'chats' | 'tasks') => void;
  /** Строка поиска по чатам и сотрудникам. */
  query?: string;
  /** Изменение строки поиска. */
  onQueryChange?: (next: string) => void;
}) {
  const tabs = [
    { id: 'chats' as const, label: ui.chat.tabChats, count: chatsUnread },
    { id: 'tasks' as const, label: ui.chat.tabTaskChats, count: entitiesUnread },
  ];

  return (
    <div className="flex shrink-0 flex-col bg-card">
      <div
        role="tablist"
        aria-label={ui.nav.chat}
        data-no-scrollbar
        className="flex h-10 items-center gap-1 overflow-x-auto border-b border-border px-3"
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

      {onQueryChange ? (
        <div className="border-b border-border px-3 py-2">
          <div
            className={cn(
              'flex h-10 items-center gap-1.5 rounded-xl border border-input bg-background/50 pr-1 pl-3 transition-colors',
              'focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30',
            )}
          >
            <Search className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder={ui.common.search}
              aria-label={ui.common.search}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            {query ? (
              <button
                type="button"
                onClick={() => onQueryChange('')}
                aria-label={ui.filters.reset}
                className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent active:text-foreground"
              >
                <X className="size-4" strokeWidth={1.75} />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
