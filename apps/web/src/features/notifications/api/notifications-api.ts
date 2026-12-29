import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  mergeNotificationCategories,
  ui,
  type ListNotificationsQuery,
  type Notification,
  type NotificationFilter,
  type NotificationPage,
  type NotificationSettings,
  type NotificationSummary,
  type ReadNotificationsBySourceBody,
  type UpdateNotificationSettingsBody,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { notificationsKeys } from '../../../shared/notifications-keys.js';
import {
  broadcastNotificationSoundSettings,
  syncNotificationSoundSettings,
} from '../../../shared/notifications/notification-sound.js';
import {
  applyGone,
  applyGroupGone,
  findNotificationInCache,
  flattenNotificationPages,
  isLiveNotificationListKey,
  rollbackGone,
} from './notifications-cache.helper.js';

/** Канонические ключи — shared (второй потребитель: сокет-инвалидатор). */
export { findNotificationInCache, flattenNotificationPages, notificationsKeys };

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

/** Сводка «число + точка» (колокольчик, document.title). */
export function useNotificationSummary() {
  return useQuery({
    queryKey: notificationsKeys.summary(),
    queryFn: () => api<NotificationSummary>('/notifications/summary'),
  });
}

/** Личные настройки уведомлений (DND, пауза фокуса, категории и звук, #2017, #2021).
 *  `staleTime: 5 мин` — настройки меняются только самим пользователем. */
export function useNotificationSettings(enabled = true) {
  return useQuery({
    queryKey: notificationsKeys.settings(),
    queryFn: () => api<NotificationSettings>('/notifications/settings'),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Отменяет летящие рефетчи живых списков и сводки перед оптимистичным гашением (I4). */
async function cancelLiveNotificationQueries(
  queryClient: ReturnType<typeof useQueryClient>,
): Promise<void> {
  await queryClient.cancelQueries({
    queryKey: notificationsKeys.all,
    predicate: (q) =>
      isLiveNotificationListKey(q.queryKey) ||
      (Array.isArray(q.queryKey) && q.queryKey[1] === 'summary'),
  });
}

/** Прочитать одно (E3): оптимистично — строка уходит из всех закэшированных
 *  страниц журнала (обычных и infinite) и счётчик яруса гасится ДО ответа
 *  сервера (I4, < 100 мс), откат при ошибке; важное читается как обычное. */
export function useReadNotification() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Notification>(`/notifications/${id}/read`, { method: 'POST' }),
    onMutate: async (id) => {
      await cancelLiveNotificationQueries(queryClient);
      return applyGone(queryClient, id);
    },
    onError: (_error, _id, context) => rollbackGone(queryClient, context),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
    },
  });
}

/** Быстрая галочка «Прочитано» на строке/группе Центра (#2021):
 *  гасит ТОЛЬКО записи в журнале колокольчика (не трогает статус прочтения
 *  чата в Мессенджере). Для одиночной строки — `POST /:id/read`, для группы
 *  из нескольких строк — `POST /read-by-source` (с защитой `urgent` на бэке). */
export function useMarkNotificationGroupRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (params: { latest: Notification; count: number }): Promise<unknown> => {
      if (params.count <= 1) {
        return api<Notification>(`/notifications/${params.latest.id}/read`, { method: 'POST' });
      }
      const sourceType =
        params.latest.sourceType === 'message' ? 'conversation' : params.latest.sourceType;
      const sourceId =
        sourceType === 'conversation'
          ? (params.latest.conversationId ?? params.latest.sourceId)
          : params.latest.sourceId;
      const body: ReadNotificationsBySourceBody = {
        sourceType: sourceType as ReadNotificationsBySourceBody['sourceType'],
        sourceId,
      };
      return api<{ read: number }>('/notifications/read-by-source', { method: 'POST', body });
    },
    onMutate: async ({ latest, count }) => {
      await cancelLiveNotificationQueries(queryClient);
      return count <= 1 ? applyGone(queryClient, latest.id) : applyGroupGone(queryClient, latest);
    },
    onError: (_error, _params, context) => {
      rollbackGone(queryClient, context);
      toast.error(ui.common.saveError);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
    },
  });
}

/** Последовательный счётчик активных мутаций настроек: защита от гонки ответов при быстрых кликах (#2017). */
let settingsMutationSeq = 0;
/** Отложенная инвалидация ленты и сводки при быстрой серии кликов (категория + сразу пауза/DND, #2021). */
let pendingCategoriesInvalidation = false;

/** Оптимистичная правка настроек уведомлений (DND, пауза фокуса, категории и звук; I4 < 100 мс с откатом и защитой от гонок). */
export function useUpdateNotificationSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<UpdateNotificationSettingsBody>) =>
      api<NotificationSettings>('/notifications/settings', { method: 'PATCH', body }),
    onMutate: async (body) => {
      const seq = ++settingsMutationSeq;
      if (body.categories !== undefined) pendingCategoriesInvalidation = true;
      await queryClient.cancelQueries({ queryKey: notificationsKeys.settings() });
      const prev = queryClient.getQueryData<NotificationSettings>(notificationsKeys.settings());
      if (prev) {
        const nextCategories = body.categories
          ? mergeNotificationCategories(body.categories, prev.categories)
          : prev.categories;
        queryClient.setQueryData<NotificationSettings>(notificationsKeys.settings(), {
          ...prev,
          ...(body.dndEnabled !== undefined ? { dndEnabled: body.dndEnabled } : {}),
          ...(body.dndStart !== undefined ? { dndStart: body.dndStart } : {}),
          ...(body.dndEnd !== undefined ? { dndEnd: body.dndEnd } : {}),
          ...(body.pauseUntil !== undefined ? { pauseUntil: body.pauseUntil } : {}),
          ...(body.soundEnabled !== undefined ? { soundEnabled: body.soundEnabled } : {}),
          ...(body.soundPreset !== undefined ? { soundPreset: body.soundPreset } : {}),
          categories: nextCategories,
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
      toast.error(ui.common.saveError);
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
      if (pendingCategoriesInvalidation) {
        pendingCategoriesInvalidation = false;
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.all });
      }
    },
  });
}

/** Дельта после reconnect (D1/D3): добор журнала по seq без полной перезагрузки. */
export async function fetchNotificationDelta(afterSeq: number): Promise<NotificationPage> {
  return api<NotificationPage>(`/notifications?afterSeq=${afterSeq}&filter=all&limit=100`);
}

export type { ListNotificationsQuery };
