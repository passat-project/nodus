import { CheckCheck } from 'lucide-react';
import type { Notification } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeLabel } from '@nodus/ui/components/node-label';

import type { NotificationGroup } from '../model/group-notifications.js';
import { NotificationRow } from './notification-row.js';

/** Кнопка догрузки следующей страницы журнала по курсору (#1199). */
export function LoadMoreButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <div className="mt-2 flex justify-center">
      <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={onClick}>
        {loading ? ui.notifications.loadingMore : ui.notifications.loadMore}
      </Button>
    </div>
  );
}

/**
 * Секции режима «Новые» Центра уведомлений (#1199): важные группы (важное →
 * высокий → средний) + свёрнутый журнал низкого приоритета. Догрузка
 * `attention` и `low` разделены, чтобы кнопка не появлялась при свёрнутой
 * секции низкого приоритета или на вкладках без `low`-уведомлений.
 */
export function UnreadFeedBody({
  attentionGroups,
  backgroundGroups,
  backgroundTotal,
  backgroundOpen,
  onToggleBackground,
  hasMoreAttention,
  loadingMoreAttention,
  onLoadMoreAttention,
  hasMoreBackground,
  loadingMoreBackground,
  onLoadMoreBackground,
  isEmpty,
  emptyTitle,
  onOpen,
  onMarkRead,
}: {
  attentionGroups: NotificationGroup[];
  backgroundGroups: NotificationGroup[];
  backgroundTotal: number;
  backgroundOpen: boolean;
  onToggleBackground: () => void;
  hasMoreAttention: boolean;
  loadingMoreAttention: boolean;
  onLoadMoreAttention: () => void;
  hasMoreBackground: boolean;
  loadingMoreBackground: boolean;
  onLoadMoreBackground: () => void;
  isEmpty: boolean;
  emptyTitle: string;
  onOpen: (item: Notification) => void;
  onMarkRead?: (group: NotificationGroup) => void;
}) {
  if (isEmpty) {
    // На вкладках со счётчиком > 0 подходящие записи могут лежать на следующей
    // странице курсора (#1967) — оставляем кнопку догрузки вместо тупика.
    const canLoadMore = hasMoreAttention || hasMoreBackground;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <Empty>
          <EmptyMedia>
            <CheckCheck className="size-5" strokeWidth={1.75} />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{emptyTitle}</EmptyTitle>
          </EmptyHeader>
        </Empty>
        {canLoadMore ? (
          <LoadMoreButton
            loading={hasMoreAttention ? loadingMoreAttention : loadingMoreBackground}
            onClick={hasMoreAttention ? onLoadMoreAttention : onLoadMoreBackground}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {attentionGroups.length > 0 ? (
        <section className="flex flex-col gap-2.5" aria-label={ui.notifications.attentionSection}>
          {attentionGroups.map((group) => (
            <NotificationRow
              key={group.key}
              group={group}
              onOpen={onOpen}
              onMarkRead={onMarkRead}
            />
          ))}
          {hasMoreAttention ? (
            <LoadMoreButton loading={loadingMoreAttention} onClick={onLoadMoreAttention} />
          ) : null}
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
          {backgroundOpen ? (
            <>
              {backgroundGroups.map((group) => (
                <NotificationRow
                  key={group.key}
                  group={group}
                  onOpen={onOpen}
                  onMarkRead={onMarkRead}
                />
              ))}
              {hasMoreBackground ? (
                <LoadMoreButton loading={loadingMoreBackground} onClick={onLoadMoreBackground} />
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
