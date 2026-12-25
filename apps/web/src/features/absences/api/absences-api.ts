import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ABSENCE_TYPES,
  ui,
  type Absence,
  type AbsenceHistoryAction,
  type AbsenceHistoryEntry,
  type AbsenceList,
  type AbsenceManageScope,
  type AbsenceRequestsResponse,
  type CreateAbsenceBody,
  type CreateAbsenceResult,
  type FilterGroup,
  type UpdateAbsenceBody,
} from '@nodus/contracts';

import { absencesKeys } from '../../../shared/absences/absences-keys.js';
import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { invalidateNow } from '../../../shared/api/task-invalidate.js';

/** График за окно дат; при листании периодов держит прежние полосы до ответа. */
export function useAbsencesWindow(
  from: string,
  to: string,
  options: {
    enabled?: boolean;
    filterTree?: FilterGroup | null;
    viewId?: string;
    includeDeactivated?: boolean;
  } = {},
) {
  const filter =
    options.filterTree || options.viewId || options.includeDeactivated
      ? {
          ...(options.filterTree ? { filterTree: options.filterTree } : {}),
          ...(options.viewId ? { viewId: options.viewId } : {}),
          ...(options.includeDeactivated ? { includeDeactivated: true } : {}),
        }
      : undefined;
  return useQuery({
    queryKey: absencesKeys.window(from, to, filter),
    queryFn: () => {
      const qs = new URLSearchParams({ from, to });
      if (options.filterTree) qs.set('filterTree', JSON.stringify(options.filterTree));
      if (options.viewId) qs.set('viewId', options.viewId);
      if (options.includeDeactivated) qs.set('includeDeactivated', 'true');
      return api<AbsenceList>(`/absences?${qs.toString()}`);
    },
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  });
}

/** Чьи отсутствия ведёт текущий сотрудник (где доступно добавление). */
export function useAbsenceScope() {
  return useQuery({
    queryKey: absencesKeys.scope(),
    queryFn: () => api<AbsenceManageScope>('/absences/scope'),
    staleTime: 5 * 60_000,
  });
}

/** Отсутствия одного сотрудника за окно — окну нужны пересечения с отпуском. */
export function useEmployeeAbsences(userId: string | null, from: string, to: string) {
  return useQuery({
    queryKey: absencesKeys.employee(userId ?? '', from, to),
    queryFn: () => api<AbsenceList>(`/absences?from=${from}&to=${to}&userId=${userId}`),
    enabled: userId !== null && from <= to,
    // Смена дат в окне не роняет список в пустоту: чужие записи (другой
    // сотрудник) потребитель отсеивает по `userId`.
    placeholderData: keepPreviousData,
  });
}

type WindowSnapshot = [readonly unknown[], AbsenceList | undefined][];

/** Правка всех открытых окон графика; возвращает снимок для отката (I4). */
export function patchAbsenceWindows(
  queryClient: QueryClient,
  update: (items: Absence[], from: string, to: string) => Absence[],
): WindowSnapshot {
  const snapshot = queryClient.getQueriesData<AbsenceList>({ queryKey: absencesKeys.windows() });
  for (const [key, data] of snapshot) {
    if (!data) continue;
    const items = update(data.items, String(key[2]), String(key[3]));
    queryClient.setQueryData<AbsenceList>(key, { ...data, items });
  }
  return snapshot;
}

function restore(queryClient: QueryClient, snapshot: WindowSnapshot | undefined): void {
  for (const [key, data] of snapshot ?? []) queryClient.setQueryData(key, data);
}

const touches = (item: Pick<Absence, 'startDate' | 'endDate'>, from: string, to: string) =>
  item.startDate <= to && (item.endDate === null || item.endDate >= from);

const OPTIMISTIC_PREFIX = 'optimistic-';

/** Запись ещё не подтверждена сервером: открыть и двигать её пока нельзя. */
export function isOptimisticAbsenceId(id: string): boolean {
  return id.startsWith(OPTIMISTIC_PREFIX);
}

/** Запись до ответа сервера: полоса появляется сразу, id — временный. */
export function optimisticAbsence(body: CreateAbsenceBody): Absence {
  const now = new Date().toISOString();
  const fallbackStatus = ABSENCE_TYPES[body.type].restricted ? 'confirmed' : 'planned';
  return {
    id: `${OPTIMISTIC_PREFIX}${crypto.randomUUID()}`,
    userId: body.userId,
    type: body.type,
    status: body.status ?? fallbackStatus,
    startDate: body.startDate,
    endDate: body.endDate,
    startTime: body.startTime ?? null,
    endTime: body.endTime ?? null,
    comment: body.comment ? body.comment : null,
    decisionComment: null,
    decidedBy: null,
    decidedAt: null,
    substitute: null,
    createdBy: null,
    canEdit: false,
    canApprove: false,
    createdAt: now,
    updatedAt: now,
  };
}

/** Ключ мутаций графика: по нему видно, что правки ещё в полёте. */
export const ABSENCE_MUTATION_KEY = ['absences', 'mutation'] as const;

/** Общий хвост мутаций: откат снимком, тост причины, сверка с сервером. */
function useAbsenceMutationTail() {
  const queryClient = useQueryClient();
  return {
    queryClient,
    mutationKey: ABSENCE_MUTATION_KEY,
    begin: () => queryClient.cancelQueries({ queryKey: absencesKeys.windows() }),
    onError: (
      error: unknown,
      _vars: unknown,
      context: { snapshot: WindowSnapshot } | undefined,
    ) => {
      restore(queryClient, context?.snapshot);
      toastApiError(error);
    },
    // Сверка — после ПОСЛЕДНЕЙ правки серии (полосу двигают стрелками по дню):
    // промежуточный ответ сервера вернул бы полосу на шаг назад.
    // Точечные ключи через `invalidateNow` не трогают `scope` и гасят WS-эхо.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: ABSENCE_MUTATION_KEY }) > 1) return;
      return Promise.all([
        invalidateNow(queryClient, absencesKeys.windows()),
        invalidateNow(queryClient, absencesKeys.current()),
        invalidateNow(queryClient, absencesKeys.employees()),
        invalidateNow(queryClient, absencesKeys.histories()),
        invalidateNow(queryClient, absencesKeys.counters()),
        invalidateNow(queryClient, absencesKeys.requestsRoot()),
      ]);
    },
  };
}

export function useCreateAbsence() {
  const { queryClient, mutationKey, begin, onError, onSettled } = useAbsenceMutationTail();
  return useMutation({
    mutationKey,
    mutationFn: (body: CreateAbsenceBody) =>
      api<CreateAbsenceResult>('/absences', { method: 'POST', body }),
    onMutate: async (body) => {
      await begin();
      const temp = optimisticAbsence(body);
      return {
        tempId: temp.id,
        snapshot: patchAbsenceWindows(queryClient, (items, from, to) =>
          touches(temp, from, to) ? [...items, temp] : items,
        ),
      };
    },
    onSuccess: (result, _vars, context) => {
      // Подменяем временную запись реальной и сразу применяем сдвинутые отпуска в кэш.
      const adjustedById = new Map(result.adjusted.map((item) => [item.id, item] as const));
      const created: Absence = {
        id: result.id,
        userId: result.userId,
        type: result.type,
        status: result.status,
        startDate: result.startDate,
        endDate: result.endDate,
        startTime: result.startTime,
        endTime: result.endTime,
        comment: result.comment,
        decisionComment: result.decisionComment,
        decidedBy: result.decidedBy,
        decidedAt: result.decidedAt,
        substitute: result.substitute,
        createdBy: result.createdBy,
        canEdit: result.canEdit,
        canApprove: result.canApprove,
        createdAt: result.createdAt,
        updatedAt: result.updatedAt,
      };
      patchAbsenceWindows(queryClient, (items, from, to) => {
        const mapped = items
          .map((item) => {
            if (item.id === context?.tempId) return created;
            return adjustedById.get(item.id) ?? item;
          })
          .filter((item) => touches(item, from, to));
        const hasCreated = mapped.some((item) => item.id === created.id);
        return !hasCreated && touches(created, from, to) ? [...mapped, created] : mapped;
      });
      // Для заявки на согласование всегда даём явное подтверждение отправки;
      // для оформленного отсутствия тост нужен, только если полоса за краем окна.
      const visible = queryClient
        .getQueryCache()
        .findAll({ queryKey: absencesKeys.windows(), type: 'active' })
        .some((query) => touches(result, String(query.queryKey[2]), String(query.queryKey[3])));
      if (created.status === 'planned') {
        toast.success(ui.absences.toastRequestCreated);
      } else if (!visible) {
        toast.success(ui.absences.toastCreated);
      }
      // Отпуск, сдвинутый вместе с больничным, — изменение не на виду: говорим о нём.
      if (result.adjusted.length > 0)
        toast.success(ui.absences.toastAdjusted(result.adjusted.length));
    },
    onError,
    onSettled,
  });
}

export function useUpdateAbsence() {
  const { queryClient, mutationKey, begin, onError, onSettled } = useAbsenceMutationTail();
  return useMutation({
    mutationKey,
    mutationFn: ({ id, patch }: { id: string; patch: UpdateAbsenceBody }) =>
      api<Absence>(`/absences/${id}`, { method: 'PATCH', body: patch }),
    onMutate: async ({ id, patch }) => {
      await begin();
      const { substituteId, ...fields } = patch;
      return {
        snapshot: patchAbsenceWindows(queryClient, (items, from, to) =>
          items
            .map((item) =>
              item.id === id
                ? { ...item, ...fields, ...(substituteId === null ? { substitute: null } : {}) }
                : item,
            )
            .filter((item) => touches(item, from, to)),
        ),
      };
    },
    onError,
    onSettled,
  });
}

export function useDeleteAbsence() {
  const { queryClient, mutationKey, begin, onError, onSettled } = useAbsenceMutationTail();
  return useMutation({
    mutationKey,
    mutationFn: (id: string) => api<void>(`/absences/${id}`, { method: 'DELETE' }),
    onMutate: async (id) => {
      await Promise.all([
        begin(),
        queryClient.cancelQueries({ queryKey: absencesKeys.requestsRoot() }),
        queryClient.cancelQueries({ queryKey: absencesKeys.counters() }),
      ]);
      const snapshot = patchAbsenceWindows(queryClient, (items) =>
        items.filter((item) => item.id !== id),
      );
      const requestsSnapshot = queryClient.getQueriesData<InfiniteData<AbsenceRequestsResponse>>({
        queryKey: absencesKeys.requestsRoot(),
      });
      for (const [key, data] of requestsSnapshot) {
        if (!data) continue;
        queryClient.setQueryData<InfiniteData<AbsenceRequestsResponse>>(key, {
          ...data,
          pages: data.pages.map((p) => ({
            ...p,
            items: p.items.filter((i) => i.absence.id !== id),
          })),
        });
      }
      return { snapshot, requestsSnapshot };
    },
    onError: (error, _id, ctx) => {
      for (const [key, data] of ctx?.requestsSnapshot ?? []) queryClient.setQueryData(key, data);
      onError(error, _id, ctx);
    },
    onSettled,
  });
}

/** История изменений отсутствий (#1097): журнал `absence_history` по видимым людям. */
export function useAbsenceHistory(
  from: string,
  to: string,
  userId: string | null,
  action: AbsenceHistoryAction | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...absencesKeys.histories(), from, to, userId ?? 'all', action ?? 'any'] as const,
    queryFn: () => {
      const params = new URLSearchParams({ from, to });
      if (userId) params.set('userId', userId);
      if (action) params.set('action', action);
      return api<AbsenceHistoryEntry[]>(`/absences/history?${params.toString()}`);
    },
    enabled,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
}
