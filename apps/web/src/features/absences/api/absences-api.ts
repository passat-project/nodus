import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ui,
  type Absence,
  type AbsenceList,
  type AbsenceManageScope,
  type CreateAbsenceBody,
  type CreateAbsenceResult,
  type UpdateAbsenceBody,
} from '@nodus/contracts';

import { absencesKeys } from '../../../shared/absences/absences-keys.js';
import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';

/** График за окно дат; при листании периодов держит прежние полосы до ответа. */
export function useAbsencesWindow(from: string, to: string) {
  return useQuery({
    queryKey: absencesKeys.window(from, to),
    queryFn: () => api<AbsenceList>(`/absences?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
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

/** Запись до ответа сервера: полоса появляется сразу, id — временный. */
export function optimisticAbsence(body: CreateAbsenceBody): Absence {
  const now = new Date().toISOString();
  return {
    id: `optimistic-${crypto.randomUUID()}`,
    userId: body.userId,
    type: body.type,
    status: body.status ?? 'confirmed',
    startDate: body.startDate,
    endDate: body.endDate,
    comment: body.comment ? body.comment : null,
    substitute: null,
    createdBy: null,
    canEdit: false,
    createdAt: now,
    updatedAt: now,
  };
}

/** Общий хвост мутаций: откат снимком, тост причины, сверка с сервером. */
function useAbsenceMutationTail() {
  const queryClient = useQueryClient();
  return {
    queryClient,
    begin: () => queryClient.cancelQueries({ queryKey: absencesKeys.windows() }),
    onError: (
      error: unknown,
      _vars: unknown,
      context: { snapshot: WindowSnapshot } | undefined,
    ) => {
      restore(queryClient, context?.snapshot);
      toastApiError(error);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: absencesKeys.all }),
  };
}

export function useCreateAbsence() {
  const { queryClient, begin, onError, onSettled } = useAbsenceMutationTail();
  return useMutation({
    mutationFn: (body: CreateAbsenceBody) =>
      api<CreateAbsenceResult>('/absences', { method: 'POST', body }),
    onMutate: async (body) => {
      await begin();
      const temp = optimisticAbsence(body);
      return {
        snapshot: patchAbsenceWindows(queryClient, (items, from, to) =>
          touches(temp, from, to) ? [...items, temp] : items,
        ),
      };
    },
    onSuccess: (result) => {
      // Запись легла за пределами открытого периода графика — полосы не видно,
      // без сообщения непонятно, добавилась ли она.
      const visible = queryClient
        .getQueryCache()
        .findAll({ queryKey: absencesKeys.windows(), type: 'active' })
        .some((query) => touches(result, String(query.queryKey[2]), String(query.queryKey[3])));
      if (!visible) toast.success(ui.absences.toastCreated);
      // Отпуск, сдвинутый вместе с больничным, — изменение не на виду: говорим о нём.
      if (result.adjusted.length > 0)
        toast.success(ui.absences.toastAdjusted(result.adjusted.length));
    },
    onError,
    onSettled,
  });
}

export function useUpdateAbsence() {
  const { queryClient, begin, onError, onSettled } = useAbsenceMutationTail();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateAbsenceBody }) =>
      api<Absence>(`/absences/${id}`, { method: 'PATCH', body: patch }),
    onMutate: async ({ id, patch }) => {
      await begin();
      const { substituteId, ...fields } = patch;
      return {
        snapshot: patchAbsenceWindows(queryClient, (items) =>
          items.map((item) =>
            item.id === id
              ? { ...item, ...fields, ...(substituteId === null ? { substitute: null } : {}) }
              : item,
          ),
        ),
      };
    },
    onError,
    onSettled,
  });
}

export function useDeleteAbsence() {
  const { queryClient, begin, onError, onSettled } = useAbsenceMutationTail();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/absences/${id}`, { method: 'DELETE' }),
    onMutate: async (id) => {
      await begin();
      return {
        snapshot: patchAbsenceWindows(queryClient, (items) =>
          items.filter((item) => item.id !== id),
        ),
      };
    },
    onError,
    onSettled,
  });
}
