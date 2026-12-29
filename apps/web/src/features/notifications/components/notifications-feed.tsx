import { CheckCheck, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Notification, NotificationSummary } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { useMarkNotificationGroupRead } from '../api/notifications-api.js';
import { groupNotifications, sortAttentionGroups } from '../model/group-notifications.js';
import { useOpenNotification } from '../model/open-notification.js';
import { computeFeedTabCounts, ensureActiveTab, resolveTabs } from '../model/feed-tabs.js';
import { useNotificationTabsStore } from '../model/tabs-prefs-store.js';
import { FeedTabButton } from './feed-tab-button.js';
import { LoadMoreButton, UnreadFeedBody } from './notifications-feed-body.js';
import { NotificationRow } from './notification-row.js';
import { TabsSettingsDialog } from './tabs-settings-dialog.js';

/** Режим отображения журнала в Центре уведомлений (#1199). */
export type NotificationsFeedMode = 'unread' | 'history';

/**
 * Лента Центра уведомлений (#189, #1199):
 * - верхняя полоса вкладок-фильтров (системные «Все», «Важные», «Упоминания»
 *   + кастомные вкладки пользователя по `kind` и `priority`; «+» — окно
 *   настройки, ПКМ — переименовать/удалить/скрыть, «Все» защищена);
 * - режим «Новые»: группировка по источнику (важное → высокий → средний) +
 *   свёрнутый журнал низкого приоритета;
 * - режим «История»: хронологический список всех записей (непрочитанные
 *   контрастны, прочитанные спокойно-приглушены);
 * - догрузка следующей страницы по курсору (`onLoadMore`).
 * Чистая сводка со ссылками: клик сразу ведёт к источнику, тихой галочки
 * прочтения нет.
 */
export function NotificationsFeed({
  mode,
  summary,
  attentionItems,
  backgroundItems,
  historyItems,
  backgroundTotal,
  loading,
  searching,
  hasMoreAttention,
  loadingMoreAttention,
  onLoadMoreAttention,
  hasMoreBackground,
  loadingMoreBackground,
  onLoadMoreBackground,
  hasMoreHistory,
  loadingMoreHistory,
  onLoadMoreHistory,
}: {
  mode: NotificationsFeedMode;
  /** Точная серверная сводка непрочитанных для стабильных счётчиков системных вкладок (#1967). */
  summary?: NotificationSummary;
  attentionItems: Notification[];
  backgroundItems: Notification[];
  historyItems: Notification[];
  backgroundTotal: number;
  loading: boolean;
  searching: boolean;
  hasMoreAttention: boolean;
  loadingMoreAttention: boolean;
  onLoadMoreAttention: () => void;
  hasMoreBackground: boolean;
  loadingMoreBackground: boolean;
  onLoadMoreBackground: () => void;
  hasMoreHistory: boolean;
  loadingMoreHistory: boolean;
  onLoadMoreHistory: () => void;
}) {
  const custom = useNotificationTabsStore((s) => s.custom);
  const hiddenSystem = useNotificationTabsStore((s) => s.hiddenSystem);
  const removeTab = useNotificationTabsStore((s) => s.removeTab);
  const hideSystemTab = useNotificationTabsStore((s) => s.hideSystemTab);
  const [tab, setTab] = useState<string>('all');
  const [backgroundOpen, setBackgroundOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const openNotification = useOpenNotification({ fromList: true });
  const markGroupRead = useMarkNotificationGroupRead();

  const tabs = useMemo(() => resolveTabs(custom, hiddenSystem), [custom, hiddenSystem]);
  const activeId = ensureActiveTab(tab, tabs);
  const active = tabs.find((t) => t.id === activeId) ?? tabs[0]!;

  const unreadSource = useMemo(
    () => [...attentionItems, ...backgroundItems],
    [attentionItems, backgroundItems],
  );

  // Счётчики вкладок: в «Новых» опираемся на серверную сводку (0 прыжков при «Показать ещё»),
  // в «Истории» и при неполных страницах не показываем заниженные числа (#1967).
  const counts = useMemo(
    () =>
      computeFeedTabCounts({
        mode,
        tabs,
        customTabs: custom,
        summary,
        unreadItems: unreadSource,
        searching,
        hasMoreAttention,
        hasMoreBackground,
      }),
    [mode, tabs, custom, summary, unreadSource, searching, hasMoreAttention, hasMoreBackground],
  );

  const tabFilteredUnread = useMemo(() => {
    const source = activeId === 'all' ? unreadSource : unreadSource.filter((n) => active.match(n));
    return {
      attention: source.filter((n) => n.priority !== 'low'),
      background: source.filter((n) => n.priority === 'low'),
    };
  }, [unreadSource, active, activeId]);

  const attentionGroups = useMemo(
    () => sortAttentionGroups(groupNotifications(tabFilteredUnread.attention)),
    [tabFilteredUnread.attention],
  );
  const backgroundGroups = useMemo(
    () => groupNotifications(tabFilteredUnread.background),
    [tabFilteredUnread.background],
  );

  const filteredHistory = useMemo(
    () => (activeId === 'all' ? historyItems : historyItems.filter((n) => active.match(n))),
    [historyItems, active, activeId],
  );

  function openSettings(editing: string | null): void {
    setEditingId(editing);
    setSettingsOpen(true);
  }

  const isUnreadEmpty = attentionGroups.length === 0 && backgroundGroups.length === 0;
  const isHistoryEmpty = filteredHistory.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Полоса вкладок-фильтров — на мобильном в одну прокручиваемую строку, чтобы «+» не падал на 2-й ряд. */}
      <div className="shrink-0 border-b border-border px-4 py-2 md:px-5 md:py-2.5">
        <div
          role="tablist"
          aria-label={ui.notifications.centerTitle}
          data-no-scrollbar
          className="flex flex-nowrap items-center gap-1.5 overflow-x-auto md:flex-wrap md:overflow-visible"
        >
          {tabs.map((t) => (
            <FeedTabButton
              key={t.id}
              tab={t}
              active={t.id === activeId}
              count={counts.get(t.id)}
              onSelect={() => setTab(t.id)}
              onRename={t.system === null ? () => openSettings(t.id) : undefined}
              onDelete={t.system === null ? () => removeTab(t.id) : undefined}
              onHide={
                t.system !== null && t.system !== 'all' ? () => hideSystemTab(t.system!) : undefined
              }
            />
          ))}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-muted-foreground"
            aria-label={ui.notifications.tabAdd}
            title={ui.notifications.tabAdd}
            onClick={() => openSettings(null)}
          >
            <Plus className="size-4" strokeWidth={1.75} />
          </Button>
        </div>
      </div>

      {/* Тело списка занимает всю оставшуюся высоту окна (без прыжков). */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom,0px))] md:px-5 md:py-4">
        {loading ? (
          <div className="flex flex-col gap-2.5">
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </div>
        ) : mode === 'unread' ? (
          <UnreadFeedBody
            attentionGroups={attentionGroups}
            backgroundGroups={backgroundGroups}
            backgroundTotal={
              activeId === 'all' ? backgroundTotal : tabFilteredUnread.background.length
            }
            backgroundOpen={backgroundOpen}
            onToggleBackground={() => setBackgroundOpen((v) => !v)}
            hasMoreAttention={hasMoreAttention}
            loadingMoreAttention={loadingMoreAttention}
            onLoadMoreAttention={onLoadMoreAttention}
            hasMoreBackground={
              activeId === 'urgent' || activeId === 'high' ? false : hasMoreBackground
            }
            loadingMoreBackground={loadingMoreBackground}
            onLoadMoreBackground={onLoadMoreBackground}
            isEmpty={isUnreadEmpty}
            emptyTitle={
              searching || activeId !== 'all'
                ? ui.notifications.tabNoResults
                : ui.notifications.allClean
            }
            onOpen={openNotification}
            onMarkRead={(group) =>
              markGroupRead.mutate({ latest: group.latest, count: group.count })
            }
          />
        ) : isHistoryEmpty ? (
          <div className="flex h-full items-center justify-center">
            <Empty>
              <EmptyMedia>
                <CheckCheck className="size-5" strokeWidth={1.75} />
              </EmptyMedia>
              <EmptyHeader>
                <EmptyTitle>
                  {searching || activeId !== 'all'
                    ? ui.notifications.tabNoResults
                    : ui.notifications.centerEmptyHistory}
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <section className="flex flex-col gap-2.5" aria-label={ui.notifications.modeHistory}>
            {filteredHistory.map((item) => (
              <NotificationRow
                key={item.id}
                group={{ key: item.id, latest: item, count: 1 }}
                read={item.readAt !== null}
                onOpen={openNotification}
              />
            ))}
            {hasMoreHistory ? (
              <LoadMoreButton loading={loadingMoreHistory} onClick={onLoadMoreHistory} />
            ) : null}
          </section>
        )}
      </div>

      {settingsOpen ? (
        <TabsSettingsDialog
          key={editingId ?? 'new'}
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          editing={custom.find((t) => t.id === editingId) ?? null}
          nested
        />
      ) : null}
    </div>
  );
}
