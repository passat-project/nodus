import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  ListNotificationsQuery,
  Notification,
  NotificationFilter,
  NotificationPage,
  NotificationSettings,
  NotificationSummary,
  UpdateNotificationSettingsBody,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { notificationsKeys } from '../../../shared/notifications-keys.js';
import {
  broadcastNotificationSoundSettings,
  syncNotificationSoundSettings,
} from '../../../shared/notifications/notification-sound.js';

/** Канонические ключи — shared (второй потребитель: сокет-инвалидатор). */
export { notificationsKeys };

/** Загрузить одну страницу журнала уведомлений по фильтру, поиску и курсору. */
function fetchNotificationsPage(
  filter: NotificationFilter,
  q?: string,
  cursor?: string,
): Promise<NotificationPage> {
  const params = new URLSearchParams({ filter });
  if (q !== undefined && q.length > 0) params.set('q', q);
  if (cursor !== undefined && cursor.length > 0) params.set('cursor', cursor);
  return api<NotificationPage>(`/notifications?${params.toString()}`);
}

/** Лента журнала (фильтры пилюль + поиск; дельта afterSeq — сокетом). */
export function useNotifications(filter: NotificationFilter, q?: string) {
  return useQuery({
    queryKey: notificationsKeys.list(filter, q),
    queryFn: () => fetchNotificationsPage(filter, q),
  });
}

/**
 * Постраничная лента Центра уведомлений с курсором `nextCursor` и поиском
 * `?q=` (#1199): используется в окне Центра для режимов «Новые» и «История».
 */
export function useInfiniteNotifications(filter: NotificationFilter, q?: string, enabled = true) {
  const normalizedQ = q?.trim() || undefined;
  return useInfiniteQuery({
    queryKey: notificationsKeys.infinite(filter, normalizedQ),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => fetchNotificationsPage(filter, normalizedQ, pageParam),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
  });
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

/** Сводка «число + точка» (колокольчик, document.title). */
export function useNotificationSummary() {
  return useQuery({
    queryKey: notificationsKeys.summary(),
    queryFn: () => api<NotificationSummary>('/notifications/summary'),
  });
}

export function useNotificationSettings(enabled = true) {
  return useQuery({
    queryKey: notificationsKeys.settings(),
    queryFn: () => api<NotificationSettings>('/notifications/settings'),
    enabled,
  });
}

/** Прочитать одно (E3): оптимистично — строка уходит из всех закэшированных
 *  страниц журнала (обычных и infinite) и счётчик яруса гасится ДО ответа
 *  сервера (I4, < 100 мс), откат при ошибке; важное читается как обычное
 *  (ack-механики нет, ревизия модели 05.10 — прочтение гасит и повторы). */
export function useReadNotification() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Notification>(`/notifications/${id}/read`, { method: 'POST' }),
    onMutate: async (id) => applyGone(queryClient, id),
    onError: (_error, _id, context) => rollbackGone(queryClient, context),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
    },
  });
}

/** Последовательный счётчик активных мутаций настроек: защита от гонки ответов при быстрых кликах. */
let settingsMutationSeq = 0;

/** Оптимистичная правка настроек уведомлений (DND и звук; I4 < 100 мс с откатом и защитой от гонок). */
export function useUpdateNotificationSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<UpdateNotificationSettingsBody>) =>
      api<NotificationSettings>('/notifications/settings', { method: 'PATCH', body }),
    onMutate: async (body) => {
      const seq = ++settingsMutationSeq;
      await queryClient.cancelQueries({ queryKey: notificationsKeys.settings() });
      const prev = queryClient.getQueryData<NotificationSettings>(notificationsKeys.settings());
      if (prev) {
        queryClient.setQueryData<NotificationSettings>(notificationsKeys.settings(), {
          ...prev,
          ...body,
        });
      }
      if (body.soundEnabled !== undefined || body.soundPreset !== undefined) {
        syncNotificationSoundSettings({
          ...(body.soundEnabled !== undefined ? { soundEnabled: body.soundEnabled } : {}),
          ...(body.soundPreset !== undefined ? { soundPreset: body.soundPreset } : {}),
        });
      }
      return { prev, seq };
    },
    onError: (_error, _body, context) => {
      if (!context || context.seq !== settingsMutationSeq) return;
      if (context.prev) {
        queryClient.setQueryData(notificationsKeys.settings(), context.prev);
        syncNotificationSoundSettings(context.prev);
      } else {
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.settings() });
      }
    },
    onSuccess: (updated, body, context) => {
      if (context && context.seq !== settingsMutationSeq) return;
      queryClient.setQueryData(notificationsKeys.settings(), updated);
      syncNotificationSoundSettings(updated);
      if (body.soundEnabled !== undefined || body.soundPreset !== undefined) {
        broadcastNotificationSoundSettings({
          soundEnabled: updated.soundEnabled,
          soundPreset: updated.soundPreset,
        });
      }
    },
    onSettled: (_data, _error, _body, context) => {
      if (context && context.seq !== settingsMutationSeq) return;
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.settings() });
    },
  });
}

type CachedListData = NotificationPage | InfiniteData<NotificationPage> | undefined;

interface GoneSnapshot {
  lists: Array<[readonly unknown[], CachedListData]>;
  summary: NotificationSummary | undefined;
}

/** Ключ страницы-истории журнала (filter='all') — ридер и «История» держат запись. */
function isHistoryKey(key: unknown): boolean {
  return (
    Array.isArray(key) &&
    key[0] === 'notifications' &&
    (key[1] === 'list' || key[1] === 'infinite') &&
    key[2] === 'all'
  );
}

function isInfiniteData(value: CachedListData): value is InfiniteData<NotificationPage> {
  return value !== undefined && 'pages' in value && Array.isArray(value.pages);
}

function isPageData(value: CachedListData): value is NotificationPage {
  return value !== undefined && 'items' in value && Array.isArray(value.items);
}

function findMetaInCache(
  lists: Array<[readonly unknown[], CachedListData]>,
  id: string,
): { priority: Notification['priority']; kind: Notification['kind'] } | null {
  for (const [, data] of lists) {
    if (isPageData(data)) {
      const hit = data.items.find((n) => n.id === id);
      if (hit) return { priority: hit.priority, kind: hit.kind };
    } else if (isInfiniteData(data)) {
      for (const page of data.pages) {
        const hit = page.items.find((n) => n.id === id);
        if (hit) return { priority: hit.priority, kind: hit.kind };
      }
    }
  }
  return null;
}

/** Убрать запись из кэша журнала до ответа сервера: страницы живых фильтров
 *  (attention/mentions/low) фильтруются по id, сводка −1 по ярусу записи.
 *  История 'all' НЕ трогается — ридер держит открытую запись и после гашения. */
function applyGone(queryClient: QueryClient, id: string): GoneSnapshot {
  const lists = queryClient.getQueriesData<CachedListData>({
    queryKey: notificationsKeys.all,
  });
  const meta = findMetaInCache(lists, id);
  const summary = queryClient.getQueryData<NotificationSummary>(notificationsKeys.summary());
  for (const [key, data] of lists) {
    if (!data || isHistoryKey(key)) continue;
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
    } satisfies NotificationSummary);
  }
  return { lists, summary };
}

function rollbackGone(queryClient: QueryClient, snapshot: GoneSnapshot | undefined): void {
  if (!snapshot) return;
  for (const [key, data] of snapshot.lists) {
    queryClient.setQueryData(key, data);
  }
  if (snapshot.summary) {
    queryClient.setQueryData(notificationsKeys.summary(), snapshot.summary);
  }
}

/** Дельта после reconnect (D1/D3): добор журнала по seq без полной перезагрузки. */
export async function fetchNotificationDelta(afterSeq: number): Promise<NotificationPage> {
  return api<NotificationPage>(`/notifications?afterSeq=${afterSeq}&filter=all&limit=100`);
}

export type { ListNotificationsQuery };
