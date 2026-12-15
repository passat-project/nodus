import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  EMPTY_UNREAD_BUCKETS,
  addUnreadBuckets,
  ui,
  type Absence,
  type AbsenceCounters,
  type AbsenceRequestItem,
  type AbsenceRequestsQuery,
  type AbsenceRequestsResponse,
  type ApproveAbsenceBody,
  type ApproveAbsenceResult,
  type MarkAbsenceRequestsSeenBody,
  type RejectAbsenceBody,
} from '@nodus/contracts';

import { absencesKeys } from '../../../shared/absences/absences-keys.js';
import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { invalidateNow } from '../../../shared/api/task-invalidate.js';
import { patchAbsenceWindows } from './absences-api.js';

/** Фильтры списка заявок без курсора (ключ кэша и строка запроса). */
export type AbsenceRequestsParams = Omit<AbsenceRequestsQuery, 'cursor' | 'limit'> & {
  limit?: number;
};

type RequestsCache = InfiniteData<AbsenceRequestsResponse, string | undefined>;
type RequestsSnapshot = [readonly unknown[], RequestsCache | undefined][];

/** Собирает строку query для `GET /absences/requests`. */
function buildRequestsSearch(params: AbsenceRequestsParams, cursor?: string): string {
  const qs = new URLSearchParams();
  qs.set('tab', params.tab);
  qs.set('range', params.range);
  qs.set('status', params.status);
  if (params.departmentId) qs.set('departmentId', params.departmentId);
  if (params.type) qs.set('type', params.type);
  if (params.search && params.search.trim()) qs.set('search', params.search.trim());
  if (params.limit) qs.set('limit', String(params.limit));
  if (cursor) qs.set('cursor', cursor);
  return qs.toString();
}

/** Список заявок окна «Заявки» с курсорной пагинацией (`inbox` и `mine`, #1485). */
export function useAbsenceRequests(params: AbsenceRequestsParams, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: absencesKeys.requests(params as Record<string, unknown>),
    queryFn: ({ pageParam }) =>
      api<AbsenceRequestsResponse>(`/absences/requests?${buildRequestsSearch(params, pageParam)}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
    staleTime: 15_000,
  });
}

/** Патч всех кэшей `requests` с возвратом снимка для отката (I4). */
function patchRequestLists(
  queryClient: QueryClient,
  updater: (
    items: AbsenceRequestItem[],
    params: Record<string, unknown> | undefined,
  ) => AbsenceRequestItem[],
): RequestsSnapshot {
  const snapshot = queryClient.getQueriesData<RequestsCache>({
    queryKey: absencesKeys.requestsRoot(),
  });
  for (const [key, data] of snapshot) {
    if (!data) continue;
    const params =
      typeof key[2] === 'object' && key[2] !== null
        ? (key[2] as Record<string, unknown>)
        : undefined;
    const pages = data.pages.map((page) => ({
      ...page,
      items: updater(page.items, params),
    }));
    queryClient.setQueryData<RequestsCache>(key, { ...data, pages });
  }
  return snapshot;
}

/** Восстанавливает снимок кэша списков заявок при отказе мутации. */
function restoreRequestLists(queryClient: QueryClient, snapshot: RequestsSnapshot | undefined) {
  for (const [key, data] of snapshot ?? []) queryClient.setQueryData(key, data);
}

/** Оптимистично уменьшает счётчик `inbox` по найденной срочности строки. */
function decrementInboxCounter(
  queryClient: QueryClient,
  absenceId: string,
  requestsSnapshot: RequestsSnapshot,
): AbsenceCounters | undefined {
  const prev = queryClient.getQueryData<AbsenceCounters>(absencesKeys.counters());
  if (!prev) return prev;
  let urgency: AbsenceRequestItem['urgency'] | null = null;
  for (const [, data] of requestsSnapshot) {
    for (const page of data?.pages ?? []) {
      const hit = page.items.find((item) => item.absence.id === absenceId);
      if (hit) {
        urgency = hit.urgency;
        break;
      }
    }
    if (urgency) break;
  }
  if (!urgency || urgency === 'later') return prev;
  const isUrgent = urgency === 'urgent' || urgency === 'overdue';
  const inbox = {
    ...prev.inbox,
    important: isUrgent ? Math.max(0, prev.inbox.important - 1) : prev.inbox.important,
    normal: urgency === 'soon' ? Math.max(0, prev.inbox.normal - 1) : prev.inbox.normal,
  };
  queryClient.setQueryData<AbsenceCounters>(absencesKeys.counters(), {
    ...prev,
    inbox,
    buckets: addUnreadBuckets(inbox, prev.mine),
  });
  return prev;
}

/** Общая финальная сверка после одобрения или отклонения заявки. */
function settleDecision(queryClient: QueryClient) {
  return Promise.all([
    invalidateNow(queryClient, absencesKeys.windows()),
    invalidateNow(queryClient, absencesKeys.current()),
    invalidateNow(queryClient, absencesKeys.employees()),
    invalidateNow(queryClient, absencesKeys.histories()),
    invalidateNow(queryClient, absencesKeys.counters()),
    invalidateNow(queryClient, absencesKeys.requestsRoot()),
  ]);
}

/** Одобрение заявки (`POST /absences/:id/approve`, ст. 171 ТК РБ, оптимистичный UI I4). */
export function useApproveAbsence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body = {} }: { id: string; body?: ApproveAbsenceBody }) =>
      api<ApproveAbsenceResult>(`/absences/${id}/approve`, { method: 'POST', body }),
    onMutate: async ({ id }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: absencesKeys.requestsRoot() }),
        queryClient.cancelQueries({ queryKey: absencesKeys.windows() }),
        queryClient.cancelQueries({ queryKey: absencesKeys.counters() }),
      ]);
      const requestsSnapshot = patchRequestLists(queryClient, (items, params) => {
        if (params?.status === 'planned') return items.filter((item) => item.absence.id !== id);
        return items.map((item) =>
          item.absence.id === id
            ? { ...item, absence: { ...item.absence, status: 'confirmed', canApprove: false } }
            : item,
        );
      });
      const windowsSnapshot = patchAbsenceWindows(queryClient, (items) =>
        items.map((item) =>
          item.id === id ? { ...item, status: 'confirmed', canApprove: false } : item,
        ),
      );
      const countersSnapshot = decrementInboxCounter(queryClient, id, requestsSnapshot);
      return { requestsSnapshot, windowsSnapshot, countersSnapshot };
    },
    onSuccess: (result) => {
      if (result.adjusted.length > 0) {
        const adjustedById = new Map(result.adjusted.map((item) => [item.id, item] as const));
        patchAbsenceWindows(queryClient, (items) =>
          items.map((item) => adjustedById.get(item.id) ?? item),
        );
        toast.success(ui.absences.toastAdjusted(result.adjusted.length));
      } else {
        toast.success(ui.absences.toastApproved);
      }
    },
    onError: (error, _vars, ctx) => {
      restoreRequestLists(queryClient, ctx?.requestsSnapshot);
      for (const [key, data] of ctx?.windowsSnapshot ?? []) queryClient.setQueryData(key, data);
      if (ctx?.countersSnapshot) {
        queryClient.setQueryData(absencesKeys.counters(), ctx.countersSnapshot);
      }
      toastApiError(error);
    },
    onSettled: () => settleDecision(queryClient),
  });
}

/** Отклонение заявки с обязательной причиной (`POST /absences/:id/reject`, оптимистичный UI I4). */
export function useRejectAbsence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: RejectAbsenceBody }) =>
      api<Absence>(`/absences/${id}/reject`, { method: 'POST', body }),
    onMutate: async ({ id, body }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: absencesKeys.requestsRoot() }),
        queryClient.cancelQueries({ queryKey: absencesKeys.windows() }),
        queryClient.cancelQueries({ queryKey: absencesKeys.counters() }),
      ]);
      const requestsSnapshot = patchRequestLists(queryClient, (items, params) => {
        if (params?.status === 'planned') return items.filter((item) => item.absence.id !== id);
        return items.map((item) =>
          item.absence.id === id
            ? {
                ...item,
                absence: {
                  ...item.absence,
                  status: 'rejected',
                  decisionComment: body.comment,
                  canEdit: false,
                  canApprove: false,
                },
              }
            : item,
        );
      });
      // Отклонённая заявка скрывается с таймлайна сразу (I4).
      const windowsSnapshot = patchAbsenceWindows(queryClient, (items) =>
        items.filter((item) => item.id !== id),
      );
      const countersSnapshot = decrementInboxCounter(queryClient, id, requestsSnapshot);
      return { requestsSnapshot, windowsSnapshot, countersSnapshot };
    },
    onSuccess: () => {
      toast.success(ui.absences.toastRejected);
    },
    onError: (error, _vars, ctx) => {
      restoreRequestLists(queryClient, ctx?.requestsSnapshot);
      for (const [key, data] of ctx?.windowsSnapshot ?? []) queryClient.setQueryData(key, data);
      if (ctx?.countersSnapshot) {
        queryClient.setQueryData(absencesKeys.counters(), ctx.countersSnapshot);
      }
      toastApiError(error);
    },
    onSettled: () => settleDecision(queryClient),
  });
}

/**
 * Помечает строки вкладки «Мои» просмотренными (`POST /absences/requests/seen`).
 * ВАЖНО (Р5): патчит `unread: false` в кэше списка НА МЕСТЕ без пересортировки
 * и НЕ инвалидирует `requestsRoot()` — иначе нижние строки подпрыгнут вверх и
 * погасятся без прокрутки. Сверка с сервером идёт только по `counters()`.
 */
export function useMarkAbsenceRequestsSeen() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: MarkAbsenceRequestsSeenBody) =>
      api<void>('/absences/requests/seen', { method: 'POST', body }),
    onMutate: async (body) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: absencesKeys.counters() }),
        queryClient.cancelQueries({ queryKey: absencesKeys.requestsRoot() }),
      ]);
      const idSet = 'ids' in body ? new Set(body.ids) : null;
      const seenItems: AbsenceRequestItem[] = [];
      const requestsSnapshot = patchRequestLists(queryClient, (items, params) => {
        if (params?.tab !== 'mine') return items;
        return items.map((item) => {
          if (!item.unread) return item;
          if (idSet && !idSet.has(item.absence.id)) return item;
          seenItems.push(item);
          return { ...item, unread: false };
        });
      });

      const countersSnapshot = queryClient.getQueryData<AbsenceCounters>(absencesKeys.counters());
      if (countersSnapshot) {
        let mine = { ...countersSnapshot.mine };
        if ('all' in body) {
          mine = { ...EMPTY_UNREAD_BUCKETS };
        } else {
          const counted = new Set<string>();
          for (const item of seenItems) {
            if (counted.has(item.absence.id)) continue;
            counted.add(item.absence.id);
            if (item.absence.status === 'rejected') {
              mine.important = Math.max(0, mine.important - 1);
            } else if (item.absence.status === 'confirmed') {
              mine.quiet = Math.max(0, mine.quiet - 1);
            } else if (item.urgency === 'urgent' || item.urgency === 'overdue') {
              mine.important = Math.max(0, mine.important - 1);
            } else if (item.urgency === 'soon') {
              mine.normal = Math.max(0, mine.normal - 1);
            }
          }
        }
        queryClient.setQueryData<AbsenceCounters>(absencesKeys.counters(), {
          ...countersSnapshot,
          mine,
          buckets: addUnreadBuckets(countersSnapshot.inbox, mine),
        });
      }
      return { requestsSnapshot, countersSnapshot };
    },
    onError: (_error, _vars, ctx) => {
      restoreRequestLists(queryClient, ctx?.requestsSnapshot);
      if (ctx?.countersSnapshot) {
        queryClient.setQueryData(absencesKeys.counters(), ctx.countersSnapshot);
      }
    },
    onSettled: () => invalidateNow(queryClient, absencesKeys.counters()),
  });
}
