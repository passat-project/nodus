import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { TabUnreadBadge } from '../../../shared/chat/tab-unread-badge.js';

/**
 * Мобильные пилюли-фильтры в 1 ряд с горизонтальным скроллом для списка бесед (#1283):
 * неизменный `font-medium` и `border` гарантируют нулевой сдвиг (`Δx = 0px`, `Δh = 0px`).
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
  const pills = [
    { id: 'chats' as const, label: ui.chat.tabChats, count: chatsUnread },
    { id: 'tasks' as const, label: ui.chat.tabTaskChats, count: entitiesUnread },
  ];

  return (
    <div
      data-no-scrollbar
      className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-border px-3 py-2"
    >
      {pills.map((pill) => {
        const selected = tab === pill.id;
        return (
          <button
            key={pill.id}
            type="button"
            onClick={() => onTabChange(pill.id)}
            className={cn(
              'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium whitespace-nowrap transition-colors',
              selected
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-muted/50 text-foreground hover:bg-accent',
            )}
          >
            <span>{pill.label}</span>
            {pill.count > 0 ? (
              selected ? (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-primary-foreground/20 px-1 font-mono text-[10px] leading-none font-semibold text-primary-foreground tabular-nums">
                  {pill.count > 99 ? '99+' : pill.count}
                </span>
              ) : (
                <TabUnreadBadge count={pill.count} />
              )
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
