import { ui, type ChatUnreadSummary } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type { MessengerTabId, MessengerWorkTabId } from '../../../shared/chat/messenger-nav.js';
import { TabUnreadBadge } from '../../../shared/chat/tab-unread-badge.js';

/** Мобильные вкладки-пилюли мессенджера (`Чаты | Проекты | Задачи | Письма`, #456). */
export function MobileChatFilterPills({
  tab,
  unread,
  onTabChange,
}: {
  tab: MessengerTabId;
  unread?: ChatUnreadSummary;
  onTabChange: (tab: MessengerWorkTabId) => void;
}) {
  const tabs: Array<{
    id: MessengerWorkTabId;
    label: string;
    buckets?: ChatUnreadSummary['chats'];
  }> = [
    { id: 'chats', label: ui.mobile.chat.all, buckets: unread?.chats },
    { id: 'projects', label: ui.mobile.chat.projects, buckets: unread?.projects },
    { id: 'tasks', label: ui.mobile.chat.tasks, buckets: unread?.tasks },
    { id: 'letters', label: ui.mobile.chat.letters, buckets: unread?.letters },
  ];

  return (
    <div data-mobile-tabs="" className="flex shrink-0 flex-col bg-card">
      <div
        role="tablist"
        aria-label={ui.nav.chat}
        data-no-scrollbar
        className="flex h-12 items-center gap-1 overflow-x-auto border-b border-border/60 px-3"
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
              <TabUnreadBadge unread={item.buckets} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
