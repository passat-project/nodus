import { Plus, RotateCw } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { ui, type TaskDetail, type TaskResult } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useBatchedMessagesLookup } from '../../../../shared/chat/message-lookup-api.js';
import { useDeleteTaskResult, useTaskResultsPages } from '../../api/task-results-api.js';
import { TaskResultCardItem } from './task-result-card-item.js';

/**
 * Список всех итогов задачи внутри парящей панели «Все результаты» (#1848):
 * - курсорная пагинация без потолка в 50 штук (задачи с 60–100+ итогами догружаются автоматически);
 * - единая батч-загрузка цитируемых сообщений чата (0 N+1 `/messages/lookup`);
 * - отдельные карточки по датам (новые сверху) с автором, текстом, файлами и меню «…»;
 * - закреплённая кнопка «Добавить результат» в подвале панели.
 */
export function TaskResultsListView({
  task,
  conversationId,
  onOpenChat,
  onAddClick,
  onEditClick,
}: {
  task: TaskDetail;
  conversationId: string | null;
  onOpenChat?: () => void;
  onAddClick: (trigger: HTMLElement | null) => void;
  onEditClick: (result: TaskResult, trigger: HTMLElement | null) => void;
}) {
  const query = useTaskResultsPages(task.id, true);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  const remove = useDeleteTaskResult(task.id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const allMessageIds = useMemo(
    () => [...new Set(items.flatMap((item) => item.messageIds))],
    [items],
  );
  const prefetchedMessages = useBatchedMessagesLookup(
    conversationId,
    allMessageIds,
    conversationId !== null && allMessageIds.length > 0,
  );

  // Автодогрузка следующей страницы курсора (останавливается при ошибке догрузки, чтобы не зациклиться).
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    if (typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage();
        }
      },
      { root: scrollRef.current, rootMargin: '160px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3 @min-[480px]:px-5"
      >
        {query.isLoading ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
        ) : query.isError && items.length === 0 ? (
          <div className="flex flex-col items-start gap-2.5 py-6">
            <p className="text-sm text-danger">{ui.common.loadError}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
              <RotateCw className="size-4 shrink-0" strokeWidth={1.75} />
              <span>{ui.common.retry}</span>
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">{ui.tasks.resultListEmpty}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {items.map((item, index) => (
              <TaskResultCardItem
                key={item.id}
                result={item}
                conversationId={conversationId}
                prefetchedMessages={prefetchedMessages}
                highlighted={index === 0}
                onOpenChat={onOpenChat}
                onEdit={onEditClick}
                onDelete={(id) => remove.mutate(id)}
                isDeleting={remove.isPending}
              />
            ))}
          </div>
        )}

        {isFetchNextPageError ? (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">
            <span>{ui.common.loadError}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void fetchNextPage()}>
              <RotateCw className="size-4 shrink-0" strokeWidth={1.75} />
              <span>{ui.common.retry}</span>
            </Button>
          </div>
        ) : hasNextPage ? (
          <div ref={sentinelRef} className="mt-3 flex justify-center">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              className="w-full text-muted-foreground hover:text-foreground"
            >
              {ui.tasks.resultLoadMore}
            </Button>
          </div>
        ) : null}
      </div>

      {/* Закреплённый подвал с кнопкой «Добавить результат» (доступна участникам с canCheck). */}
      {task.access.canCheck ? (
        <div className="flex h-14 shrink-0 items-center justify-end border-t border-border px-3 @min-[480px]:px-5">
          <Button type="button" onClick={(event) => onAddClick(event.currentTarget)}>
            <Plus className="size-4 shrink-0" strokeWidth={1.75} />
            <span>{ui.tasks.resultAdd}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
