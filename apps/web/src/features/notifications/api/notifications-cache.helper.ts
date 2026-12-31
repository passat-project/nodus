import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  isNotificationCategoryTaskbarEnabled,
  notificationCategoryOf,
  type Notification,
  type NotificationCategoriesSettings,
  type NotificationPage,
  type NotificationSettings,
  type NotificationSummary,
  type UnreadBuckets,
} from '@nodus/contracts';

import { notificationsKeys } from '../../../shared/notifications-keys.js';

type CachedListData = NotificationPage | InfiniteData<NotificationPage> | undefined;

/** Снимок кэша для отката оптимистичных мутаций прочтения (I4). */
export interface GoneSnapshot {
  lists: Array<[readonly unknown[], CachedListData]>;
  summary: NotificationSummary | undefined;
}

/** Проверяет, является ли ключ кэша живой (не-исторической) страницей списка уведомлений.
 *  Исключает `filter='all'` (история), `summary` и прочие не-списковые ключи (#2021). */
export function isLiveNotificationListKey(key: readonly unknown[]): boolean {
  return (
    Array.isArray(key) &&
    key[0] === 'notifications' &&
    (key[1] === 'list' || key[1] === 'infinite') &&
    key[2] !== 'all'
  );
}

function isInfiniteData(value: CachedListData): value is InfiniteData<NotificationPage> {
  return value !== undefined && 'pages' in value && Array.isArray(value.pages);
}

function isPageData(value: CachedListData): value is NotificationPage {
  return value !== undefined && 'items' in value && Array.isArray(value.items);
}

/** Найти уведомление по id во всём кэше журнала (обычные и infinite-страницы). */
export function findNotificationInCache(queryClient: QueryClient, id: string): Notification | null {
  const lists = queryClient.getQueriesData<CachedListData>({
    queryKey: notificationsKeys.all,
  });
  for (const [, data] of lists) {
    if (isPageData(data)) {
      const hit = data.items.find((n) => n.id === id);
      if (hit) return hit;
    } else if (isInfiniteData(data)) {
      for (const page of data.pages) {
        const hit = page.items.find((n) => n.id === id);
        if (hit) return hit;
      }
    }
  }
  return null;
}

/** Склеить страницы `useInfiniteNotifications` в плоский список без дублей. */
export function flattenNotificationPages(
  data: InfiniteData<NotificationPage> | undefined,
): Notification[] {
  if (!data) return [];
  const seen = new Set<string>();
  const out: Notification[] = [];
  for (const page of data.pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

function findMetaInCache(
  lists: Array<[readonly unknown[], CachedListData]>,
  id: string,
): {
  priority: Notification['priority'];
  kind: Notification['kind'];
  sourceType: Notification['sourceType'];
} | null {
  for (const [, data] of lists) {
    if (isPageData(data)) {
      const hit = data.items.find((n) => n.id === id);
      if (hit) return { priority: hit.priority, kind: hit.kind, sourceType: hit.sourceType };
    } else if (isInfiniteData(data)) {
      for (const page of data.pages) {
        const hit = page.items.find((n) => n.id === id);
        if (hit) return { priority: hit.priority, kind: hit.kind, sourceType: hit.sourceType };
      }
    }
  }
  return null;
}

/** Вычитает погашенные уведомления из `summary.taskbar` с учётом настроек категорий (#2081). */
function subtractTaskbarBuckets(
  current: UnreadBuckets | undefined,
  removed: ReadonlyArray<Pick<Notification, 'priority' | 'kind' | 'sourceType'>>,
  categories: NotificationCategoriesSettings | undefined,
): UnreadBuckets | undefined {
  if (!current) return undefined;
  let urgent = 0;
  let important = 0;
  let normal = 0;
  let quiet = 0;
  for (const item of removed) {
    const category = notificationCategoryOf(item.kind, item.sourceType, item.priority);
    if (!isNotificationCategoryTaskbarEnabled(categories, category)) continue;
    if (item.priority === 'urgent') urgent += 1;
    else if (item.priority === 'high') important += 1;
    else if (item.priority === 'medium') normal += 1;
    else quiet += 1;
  }
  return {
    urgent: Math.max(0, current.urgent - urgent),
    important: Math.max(0, current.important - important),
    normal: Math.max(0, current.normal - normal),
    quiet: Math.max(0, current.quiet - quiet),
  };
}

/** Убрать запись из кэша журнала до ответа сервера: страницы живых фильтров
 *  (attention/mentions/low) фильтруются по id, сводка −1 по ярусу записи.
 *  История 'all' НЕ трогается — ридер держит открытую запись и после гашения. */
export function applyGone(queryClient: QueryClient, id: string): GoneSnapshot {
  const lists = queryClient.getQueriesData<CachedListData>({
    queryKey: notificationsKeys.all,
    predicate: (q) => isLiveNotificationListKey(q.queryKey),
  });
  const meta = findMetaInCache(lists, id);
  const summary = queryClient.getQueryData<NotificationSummary>(notificationsKeys.summary());
  const categories = queryClient.getQueryData<NotificationSettings>(
    notificationsKeys.settings(),
  )?.categories;
  for (const [key, data] of lists) {
    if (!data) continue;
    if (isPageData(data)) {
      queryClient.setQueryData(key, {
        ...data,
        items: data.items.filter((n) => n.id !== id),
      } satisfies NotificationPage);
    } else if (isInfiniteData(data)) {
      queryClient.setQueryData(key, {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: page.items.filter((n) => n.id !== id),
        })),
      } satisfies InfiniteData<NotificationPage>);
    }
  }
  if (summary && meta) {
    const nextTaskbar = subtractTaskbarBuckets(summary.taskbar, [meta], categories);
    queryClient.setQueryData(notificationsKeys.summary(), {
      ...summary,
      attention: Math.max(0, summary.attention - (meta.priority === 'low' ? 0 : 1)),
      urgent: Math.max(0, summary.urgent - (meta.priority === 'urgent' ? 1 : 0)),
      high: Math.max(0, summary.high - (meta.priority === 'high' ? 1 : 0)),
      medium: Math.max(0, summary.medium - (meta.priority === 'medium' ? 1 : 0)),
      low: Math.max(0, summary.low - (meta.priority === 'low' ? 1 : 0)),
      ...(summary.mentions !== undefined
        ? { mentions: Math.max(0, summary.mentions - (meta.kind === 'chat.mention' ? 1 : 0)) }
        : {}),
      ...(summary.tasks !== undefined
        ? {
            tasks: Math.max(
              0,
              summary.tasks -
                (notificationCategoryOf(meta.kind, meta.sourceType) === 'tasks' ? 1 : 0),
            ),
          }
        : {}),
      ...(summary.taskChats !== undefined
        ? {
            taskChats: Math.max(0, summary.taskChats - (meta.kind === 'chat.task_message' ? 1 : 0)),
          }
        : {}),
      ...(nextTaskbar !== undefined ? { taskbar: nextTaskbar } : {}),
    } satisfies NotificationSummary);
  }
  return { lists, summary };
}

/** Убирает всю группу не-срочных уведомлений одного источника из живых страниц кэша до ответа сервера (#2021). */
export function applyGroupGone(queryClient: QueryClient, latest: Notification): GoneSnapshot {
  const lists = queryClient.getQueriesData<CachedListData>({
    queryKey: notificationsKeys.all,
    predicate: (q) => isLiveNotificationListKey(q.queryKey),
  });
  const summary = queryClient.getQueryData<NotificationSummary>(notificationsKeys.summary());
  const categories = queryClient.getQueryData<NotificationSettings>(
    notificationsKeys.settings(),
  )?.categories;
  const groupKey = latest.conversationId ?? latest.sourceId;
  const removed = new Map<string, Notification>();
  const matches = (n: Notification) =>
    n.priority !== 'urgent' && (n.conversationId ?? n.sourceId) === groupKey;

  for (const [key, data] of lists) {
    if (!data) continue;
    if (isPageData(data)) {
      for (const n of data.items) if (matches(n)) removed.set(n.id, n);
      queryClient.setQueryData(key, {
        ...data,
        items: data.items.filter((n) => !matches(n)),
      } satisfies NotificationPage);
    } else if (isInfiniteData(data)) {
      for (const page of data.pages) {
        for (const n of page.items) if (matches(n)) removed.set(n.id, n);
      }
      queryClient.setQueryData(key, {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: page.items.filter((n) => !matches(n)),
        })),
      } satisfies InfiniteData<NotificationPage>);
    }
  }
  if (summary && removed.size > 0) {
    let attention = 0;
    let high = 0;
    let medium = 0;
    let low = 0;
    let mentions = 0;
    let tasks = 0;
    let taskChats = 0;
    const removedList = [...removed.values()];
    for (const n of removedList) {
      if (n.priority === 'low') low += 1;
      else attention += 1;
      if (n.priority === 'high') high += 1;
      if (n.priority === 'medium') medium += 1;
      if (n.kind === 'chat.mention') mentions += 1;
      if (notificationCategoryOf(n.kind, n.sourceType) === 'tasks') tasks += 1;
      if (n.kind === 'chat.task_message') taskChats += 1;
    }
    const nextTaskbar = subtractTaskbarBuckets(summary.taskbar, removedList, categories);
    queryClient.setQueryData(notificationsKeys.summary(), {
      ...summary,
      attention: Math.max(0, summary.attention - attention),
      high: Math.max(0, summary.high - high),
      medium: Math.max(0, summary.medium - medium),
      low: Math.max(0, summary.low - low),
      ...(summary.mentions !== undefined
        ? { mentions: Math.max(0, summary.mentions - mentions) }
        : {}),
      ...(summary.tasks !== undefined ? { tasks: Math.max(0, summary.tasks - tasks) } : {}),
      ...(summary.taskChats !== undefined
        ? { taskChats: Math.max(0, summary.taskChats - taskChats) }
        : {}),
      ...(nextTaskbar !== undefined ? { taskbar: nextTaskbar } : {}),
    } satisfies NotificationSummary);
  }
  return { lists, summary };
}

/** Откатывает оптимистичное гашение страниц и сводки при ошибке мутации (I4). */
export function rollbackGone(queryClient: QueryClient, snapshot: GoneSnapshot | undefined): void {
  if (!snapshot) return;
  for (const [key, data] of snapshot.lists) {
    queryClient.setQueryData(key, data);
  }
  if (snapshot.summary) {
    queryClient.setQueryData(notificationsKeys.summary(), snapshot.summary);
  }
}
