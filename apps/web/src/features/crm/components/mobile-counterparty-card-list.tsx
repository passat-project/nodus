import { useRef } from 'react';
import { Building2 } from 'lucide-react';
import { ui, type CounterpartyListItem } from '@nodus/contracts';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useInfiniteSentinel } from '../../../shared/views/use-infinite-sentinel.js';

export interface MobileCounterpartyCardListProps {
  /** Список контрагентов. */
  items: readonly CounterpartyListItem[];
  /** Первичная загрузка. */
  isLoading: boolean;
  /** Ошибка загрузки списка. */
  isError?: boolean;
  /** Повторный запрос при ошибке. */
  onRetry?: () => void;
  /** Есть ли следующая страница. */
  hasNextPage?: boolean;
  /** Идёт ли догрузка следующей страницы. */
  isFetchingNextPage?: boolean;
  /** Догрузка следующей страницы. */
  onLoadMore: () => void;
  /** Открытие карточки контрагента. */
  onOpenCounterparty: (id: string) => void;
  /** Заголовок пустого состояния. */
  emptyTitle: string;
}

/**
 * Одноколоночный мобильный список карточек контрагентов (`< 768px`, #1283):
 * краткое и полное наименование, УНП и статус архива с бесконечной прокруткой.
 */
export function MobileCounterpartyCardList({
  items,
  isLoading,
  isError,
  onRetry,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  onOpenCounterparty,
  emptyTitle,
}: MobileCounterpartyCardListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useInfiniteSentinel(containerRef, sentinelRef, {
    hasNextPage,
    isFetchingNextPage,
    onLoadMore,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2.5 p-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-20 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <Empty className="border-0">
          <EmptyHeader>
            <EmptyTitle>{ui.common.loadError}</EmptyTitle>
          </EmptyHeader>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="text-xs font-medium text-info underline-offset-2 hover:underline"
            >
              {ui.common.retry}
            </button>
          ) : null}
        </Empty>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <Empty className="border-0">
          <EmptyMedia variant="icon">
            <Building2 className="size-4" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{emptyTitle}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="h-full overflow-y-auto px-4 pb-20">
      <div className="flex flex-col divide-y divide-border/70">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onOpenCounterparty(item.id)}
            className="flex min-h-16 w-full flex-col justify-center gap-1 py-3 text-left transition-colors active:bg-accent/50"
          >
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="min-w-0 truncate text-sm font-medium text-foreground">
                {item.shortName}
              </span>
              {item.archivedAt ? (
                <NodeChip tone="muted" className="shrink-0">
                  {ui.counterparties.archivedBadge}
                </NodeChip>
              ) : null}
            </div>
            {item.fullName && item.fullName !== item.shortName ? (
              <p className="line-clamp-2 text-xs text-muted-foreground">{item.fullName}</p>
            ) : null}
            {item.unp ? (
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {ui.counterparties.unp}: {item.unp}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <div ref={sentinelRef} className="h-4 w-full" aria-hidden />
      {isFetchingNextPage ? (
        <div className="py-2 text-center text-xs text-muted-foreground">{ui.common.loading}</div>
      ) : null}
    </div>
  );
}
