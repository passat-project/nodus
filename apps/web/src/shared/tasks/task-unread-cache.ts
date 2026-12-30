import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { Paginated, TaskListItem, UnreadBuckets } from '@nodus/contracts';

import { invalidateNow } from '../api/task-invalidate.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { userRelationsKeys } from '../api/user-relations.js';
import { registerSessionReset } from '../session-reset.js';
import type { EchoAwareBatcher } from '../socket/echo-batcher.js';

/** Дедуп входящих WS-событий непрочитанных по ключу (повторная доставка не удваивает счётчик). */
const seenUnreadKeys = new Set<string>();
const SEEN_UNREAD_MAX = 1000;

/** Сброс локального дедупа непрочитанных (тесты и смена сессии через `registerSessionReset`). */
export function resetTaskUnreadDedupe(): void {
  seenUnreadKeys.clear();
}

registerSessionReset(resetTaskUnreadDedupe);

/** Признак колонки канбана в режиме «Требует внимания» (`board:my_unread` или `board:my_unread|...`). */
export function isMyUnreadKanbanQueryKey(queryKey: readonly unknown[]): boolean {
  const scope = queryKey[2];
  return (
    typeof scope === 'string' &&
    (scope === 'board:my_unread' || scope.startsWith('board:my_unread|'))
  );
}

/** Признак запроса стадий `GET /tasks/stages` в режиме `my_unread`. */
export function isMyUnreadStageQueryKey(queryKey: readonly unknown[]): boolean {
  const filter = queryKey[2] as { mode?: string } | undefined;
  return filter?.mode === 'my_unread';
}

/**
 * Признак списочного запроса задач в режиме `my_unread`:
 * покрывает и основной журнал (`queryKey[2].mode === 'my_unread'`), и вкладку
 * «Сохранённый список» в карточке проекта/папки (`useScopedTaskPages` хранит
 * `{ taskFilter: { mode: 'my_unread' } }` в хвосте `queryKey`, #2028).
 */
export function isMyUnreadListQueryKey(queryKey: readonly unknown[]): boolean {
  const filter = queryKey[2] as { mode?: string } | undefined;
  if (filter?.mode === 'my_unread') return true;
  for (let i = 3; i < queryKey.length; i++) {
    const part = queryKey[i] as { taskFilter?: { mode?: string } } | undefined;
    if (part && typeof part === 'object' && part.taskFilter?.mode === 'my_unread') {
      return true;
    }
  }
  return false;
}

/** Патч бакетов приоритета непрочитанных задачи для кэша TanStack Query (#2068). */
export type TaskUnreadBucketPatch =
  { set: UnreadBuckets } | { bump: 'urgent' | 'important' | 'normal' };

/** Вычисляет обновлённые бакеты непрочитанных задачи при патче кэша. */
function nextTaskBuckets(
  item: TaskListItem,
  prevCount: number,
  nextCount: number,
  bucketPatch?: TaskUnreadBucketPatch,
): UnreadBuckets | undefined {
  if (bucketPatch && 'set' in bucketPatch) return bucketPatch.set;
  const base: UnreadBuckets = item.unreadCommentsBuckets ?? {
    urgent: 0,
    important: 0,
    normal: prevCount,
    quiet: 0,
  };
  if (bucketPatch && 'bump' in bucketPatch) {
    return { ...base, [bucketPatch.bump]: base[bucketPatch.bump] + 1 };
  }
  if (nextCount <= 0) return { urgent: 0, important: 0, normal: 0, quiet: 0 };
  if (nextCount > prevCount) {
    return { ...base, normal: base.normal + (nextCount - prevCount) };
  }
  return item.unreadCommentsBuckets;
}

/** Возвращает обновлённый массив элементов, если у `taskId` изменилось `unreadCommentsCount`/`unreadCommentsBuckets`. */
function patchTaskItems(
  items: TaskListItem[] | undefined,
  taskId: string,
  updater: (prev: number) => number,
  bucketPatch?: TaskUnreadBucketPatch,
): TaskListItem[] | null {
  if (!Array.isArray(items) || items.length === 0) return null;
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== taskId) return item;
    const prev = item.unreadCommentsCount ?? 0;
    const updated = Math.max(0, updater(prev));
    const nextBuckets = nextTaskBuckets(item, prev, updated, bucketPatch);
    const bucketsChanged =
      nextBuckets !== item.unreadCommentsBuckets &&
      ((nextBuckets?.urgent ?? 0) !== (item.unreadCommentsBuckets?.urgent ?? 0) ||
        (nextBuckets?.important ?? 0) !== (item.unreadCommentsBuckets?.important ?? 0) ||
        (nextBuckets?.normal ?? 0) !== (item.unreadCommentsBuckets?.normal ?? 0) ||
        (nextBuckets?.quiet ?? 0) !== (item.unreadCommentsBuckets?.quiet ?? 0));
    if (updated === prev && !bucketsChanged) return item;
    changed = true;
    return {
      ...item,
      unreadCommentsCount: updated,
      ...(nextBuckets ? { unreadCommentsBuckets: nextBuckets } : {}),
    };
  });
  return changed ? next : null;
}

/**
 * Точечно обновляет `unreadCommentsCount` и `unreadCommentsBuckets` задачи прямо в кэшах
 * TanStack Query (`tasksKeys.listPages()` и `tasksKeys.kanbanAll()`), без отдельного
 * Zustand-оверлея (#2028, #2068): любой последующий рефетч с сервера автоматически
 * перезаписывает кэш истинным значением.
 */
export function patchTaskUnreadInCache(
  queryClient: QueryClient,
  taskId: string,
  updater: (prev: number) => number,
  dedupeKey?: string,
  bucketPatch?: TaskUnreadBucketPatch,
): void {
  if (!taskId) return;
  if (dedupeKey) {
    if (seenUnreadKeys.has(dedupeKey)) return;
    seenUnreadKeys.add(dedupeKey);
    if (seenUnreadKeys.size > SEEN_UNREAD_MAX) {
      seenUnreadKeys.delete(seenUnreadKeys.values().next().value as string);
    }
  }

  queryClient.setQueriesData<InfiniteData<{ items: TaskListItem[] }>>(
    { queryKey: tasksKeys.listPages() },
    (old) => {
      if (!old?.pages) return old;
      let changed = false;
      const pages = old.pages.map((page) => {
        const nextItems = patchTaskItems(page?.items, taskId, updater, bucketPatch);
        if (!nextItems) return page;
        changed = true;
        return { ...page, items: nextItems };
      });
      return changed ? { ...old, pages } : old;
    },
  );

  queryClient.setQueriesData<Paginated<TaskListItem>>(
    { queryKey: tasksKeys.kanbanAll() },
    (old) => {
      const nextItems = patchTaskItems(old?.items, taskId, updater, bucketPatch);
      return nextItems && old ? { ...old, items: nextItems } : old;
    },
  );

  queryClient.setQueriesData<Paginated<TaskListItem>>(
    { queryKey: userRelationsKeys.tasksAll() },
    (old) => {
      const nextItems = patchTaskItems(old?.items, taskId, updater, bucketPatch);
      return nextItems && old ? { ...old, items: nextItems } : old;
    },
  );
}

/** Проверяет, лежит ли в кэше списка, канбана или вкладки сотрудника задача `taskId` с ненулевым `unreadCommentsCount`. */
function hasCachedUnreadForTask(queryClient: QueryClient, taskId: string): boolean {
  for (const prefix of [tasksKeys.kanbanAll(), userRelationsKeys.tasksAll()]) {
    for (const query of queryClient.getQueryCache().findAll({ queryKey: prefix })) {
      const page = query.state.data as Paginated<TaskListItem> | undefined;
      if (page?.items?.some((item) => item.id === taskId && (item.unreadCommentsCount ?? 0) > 0)) {
        return true;
      }
    }
  }
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.listPages() })) {
    const data = query.state.data as InfiniteData<{ items: TaskListItem[] }> | undefined;
    if (
      data?.pages?.some((p) =>
        p?.items?.some((item) => item.id === taskId && (item.unreadCommentsCount ?? 0) > 0),
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Возвращает ключи кэшированных витрин, где сейчас лежит задача `taskId` (для точного догона после delete/snooze). */
function taskHoldingViewKeys(queryClient: QueryClient, taskId: string): readonly unknown[][] {
  const keys: unknown[][] = [];
  for (const prefix of [tasksKeys.kanbanAll(), userRelationsKeys.tasksAll()]) {
    for (const query of queryClient.getQueryCache().findAll({ queryKey: prefix })) {
      const page = query.state.data as Paginated<TaskListItem> | undefined;
      if (page?.items?.some((item) => item.id === taskId)) keys.push([...query.queryKey]);
    }
  }
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.listPages() })) {
    const data = query.state.data as InfiniteData<{ items: TaskListItem[] }> | undefined;
    if (data?.pages?.some((p) => p?.items?.some((item) => item.id === taskId))) {
      keys.push([...query.queryKey]);
    }
  }
  return keys;
}

/** Собирает только `my_unread`-ключи стадий, канбана и списков (не дёргает лишние `all_mine` рефетчи). */
function collectMyUnreadViewKeys(queryClient: QueryClient): readonly unknown[][] {
  const keys: unknown[][] = [];
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.stages() })) {
    if (isMyUnreadStageQueryKey(query.queryKey)) keys.push([...query.queryKey]);
  }
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.kanbanAll() })) {
    if (isMyUnreadKanbanQueryKey(query.queryKey)) keys.push([...query.queryKey]);
  }
  for (const query of queryClient.getQueryCache().findAll({ queryKey: tasksKeys.listPages() })) {
    if (isMyUnreadListQueryKey(query.queryKey)) keys.push([...query.queryKey]);
  }
  return keys;
}

/**
 * Ставит в батчер WS-инвалидации счётчиков и витрин «Требует внимания» (`my_unread`).
 * Опционально дотягивает конкретные витрины с `taskId` (при `message_deleted`,
 * когда клиент не может точно вычислить новый остаток непрочитанных локально).
 */
export function pushTaskUnreadInvalidations(
  queryClient: QueryClient,
  batcher: EchoAwareBatcher,
  options?: { refetchTaskId?: string; refetchTaskIdIfUnread?: string },
): void {
  batcher.push(tasksKeys.counters(), 'list');
  for (const key of collectMyUnreadViewKeys(queryClient)) {
    batcher.push(key, 'list');
  }
  const targetId =
    options?.refetchTaskId ??
    (options?.refetchTaskIdIfUnread &&
    hasCachedUnreadForTask(queryClient, options.refetchTaskIdIfUnread)
      ? options.refetchTaskIdIfUnread
      : undefined);
  if (targetId) {
    for (const key of taskHoldingViewKeys(queryClient, targetId)) {
      batcher.push(key, 'list');
    }
  }
}

/**
 * Немедленно инвалидирует счётчики и витрины `my_unread` после своего `POST /read`
 * через `invalidateNow`: ставит метку `recently`, чтобы следующее WS-эхо той же
 * вкладки не делало второй одинаковый `GET /tasks/counters` (#2028).
 */
export function invalidateTaskUnreadViewsNow(queryClient: QueryClient): void {
  void invalidateNow(queryClient, tasksKeys.counters());
  for (const key of collectMyUnreadViewKeys(queryClient)) {
    void invalidateNow(queryClient, key);
  }
}
