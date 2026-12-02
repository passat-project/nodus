import { CheckCheck, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Notification } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import {
  groupNotifications,
  sortAttentionGroups,
  type NotificationGroup,
} from '../model/group-notifications.js';
import { useOpenNotification } from '../model/open-notification.js';
import { ensureActiveTab, resolveTabs } from '../model/feed-tabs.js';
import { useNotificationTabsStore } from '../model/tabs-prefs-store.js';
import { FeedTabButton } from './feed-tab-button.js';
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
  attentionItems,
  backgroundItems,
  historyItems,
  backgroundTotal,
  loading,
  searching,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  mode: NotificationsFeedMode;
  attentionItems: Notification[];
  backgroundItems: Notification[];
  historyItems: Notification[];
  backgroundTotal: number;
  loading: boolean;
  searching: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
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

  const tabs = useMemo(() => resolveTabs(custom, hiddenSystem), [custom, hiddenSystem]);
  const activeId = ensureActiveTab(tab, tabs);
  const active = tabs.find((t) => t.id === activeId) ?? tabs[0]!;

  const unreadSource = useMemo(
    () => [...attentionItems, ...backgroundItems],
    [attentionItems, backgroundItems],
  );
  const baseItems = mode === 'unread' ? unreadSource : historyItems;

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of tabs) map.set(t.id, baseItems.filter((n) => t.match(n)).length);
    return map;
  }, [tabs, baseItems]);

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
      {/* Полоса вкладок-фильтров — фиксирована над прокручиваемым списком. */}
      <div className="shrink-0 border-b border-border px-5 py-2.5">
        <div
          role="tablist"
          aria-label={ui.notifications.centerTitle}
          className="flex flex-wrap items-center gap-1.5"
        >
          {tabs.map((t) => (
            <FeedTabButton
              key={t.id}
              tab={t}
              active={t.id === activeId}
              count={counts.get(t.id) ?? 0}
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
            className="text-muted-foreground"
            aria-label={ui.notifications.tabAdd}
            title={ui.notifications.tabAdd}
            onClick={() => openSettings(null)}
          >
            <Plus className="size-4" strokeWidth={1.75} />
          </Button>
        </div>
      </div>

      {/* Тело списка занимает всю оставшуюся высоту окна (без прыжков). */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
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
            backgroundTotal={backgroundTotal}
            backgroundOpen={backgroundOpen}
            onToggleBackground={() => setBackgroundOpen((v) => !v)}
            isEmpty={isUnreadEmpty}
            emptyTitle={
              searching || activeId !== 'all'
                ? ui.notifications.tabNoResults
                : ui.notifications.allClean
            }
            onOpen={openNotification}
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
          </section>
        )}

        {!loading && hasMore ? (
          <div className="mt-4 flex justify-center">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loadingMore}
              onClick={onLoadMore}
            >
              {loadingMore ? ui.notifications.loadingMore : ui.notifications.loadMore}
            </Button>
          </div>
        ) : null}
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

/** Секции режима «Новые»: важные группы + свёрнутый журнал низкого приоритета. */
function UnreadFeedBody({
  attentionGroups,
  backgroundGroups,
  backgroundTotal,
  backgroundOpen,
  onToggleBackground,
  isEmpty,
  emptyTitle,
  onOpen,
}: {
  attentionGroups: NotificationGroup[];
  backgroundGroups: NotificationGroup[];
  backgroundTotal: number;
  backgroundOpen: boolean;
  onToggleBackground: () => void;
  isEmpty: boolean;
  emptyTitle: string;
  onOpen: (item: Notification) => void;
}) {
  if (isEmpty) {
    return (
      <div className="flex h-full items-center justify-center">
        <Empty>
          <EmptyMedia>
            <CheckCheck className="size-5" strokeWidth={1.75} />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{emptyTitle}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {attentionGroups.length > 0 ? (
        <section className="flex flex-col gap-2.5" aria-label={ui.notifications.attentionSection}>
          {attentionGroups.map((group) => (
            <NotificationRow key={group.key} group={group} onOpen={onOpen} />
          ))}
        </section>
      ) : null}

      {backgroundGroups.length > 0 ? (
        <section className="flex flex-col gap-2.5" aria-label={ui.notifications.lowSection}>
          <button
            type="button"
            onClick={onToggleBackground}
            className="group flex items-center gap-2 text-left"
          >
            <NodeLabel
              label={ui.notifications.lowSection}
              count={backgroundOpen ? undefined : backgroundTotal}
              chevron={backgroundOpen ? 'down' : 'right'}
              className="transition-colors group-hover:text-foreground"
            />
          </button>
          {backgroundOpen
            ? backgroundGroups.map((group) => (
                <NotificationRow key={group.key} group={group} onOpen={onOpen} />
              ))
            : null}
        </section>
      ) : null}
    </div>
  );
}
