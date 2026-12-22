import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import type {
  BulkCounterpartiesBody,
  ContactPerson,
  CounterpartyBulkResult,
  CounterpartyCard,
  CounterpartyListItem,
  Paginated,
  UpdateContactPersonBody,
  UpdateCounterpartyBody,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { lettersKeys } from '../../../shared/api/letters-keys.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { counterpartiesKeys } from '../../../shared/counterparties/keys.js';

type ListPage = Paginated<CounterpartyListItem>;
type ListPages = InfiniteData<ListPage, string | null>;
type QueryClient = ReturnType<typeof useQueryClient>;
/** Снапшот кэшей списков и подсказок контрагентов до оптимистичной мутации (I4). */
function snapshotLists(queryClient: QueryClient) {
  return [
    ...queryClient.getQueriesData({ queryKey: [...counterpartiesKeys.all, 'pages'] }),
    ...queryClient.getQueriesData({ queryKey: [...counterpartiesKeys.all, 'options'] }),
  ];
}

/** Восстанавливает кэши списков и подсказок из снапшота при ошибке (I4). */
function restoreSnapshot(
  queryClient: QueryClient,
  snapshot: ReturnType<QueryClient['getQueriesData']> | undefined,
): void {
  for (const [key, data] of snapshot ?? []) queryClient.setQueryData(key, data);
}

/** Инвалидирует списки и карточки писем, журналы и детали проектов после изменения контрагента (W14-15). */
function invalidateRelatedModules(queryClient: QueryClient): void {
  for (const queryKey of [
    lettersKeys.lists(),
    lettersKeys.detailsAll(),
    projectsKeys.journals(),
    projectsKeys.options(),
    projectsKeys.detailsAll(),
  ])
    void queryClient.invalidateQueries({ queryKey });
}

/** Откат карточки при ошибке и показ тоста. */
function onCardError(
  queryClient: QueryClient,
  detailKey: readonly unknown[],
  previous: CounterpartyCard | undefined,
  error: unknown,
): void {
  if (previous !== undefined) queryClient.setQueryData(detailKey, previous);
  toastApiError(error);
}

/** Инвалидация всех запросов контрагентов после завершения мутации. */
const invalidateAll = (queryClient: QueryClient) => () => {
  void queryClient.invalidateQueries({ queryKey: counterpartiesKeys.all });
};
/** Тост результата массовой операции (успех / частичный успех). */
function toastBulkResult(done: number, total: number): void {
  if (done === total) toast.success(ui.counterparties.bulkDone.replace('{n}', String(done)));
  else
    toast.warning(
      ui.counterparties.bulkPartial
        .replace('{done}', String(done))
        .replace('{total}', String(total)),
    );
}

const patchRow = (row: CounterpartyListItem, id: string, patch: Partial<CounterpartyListItem>) =>
  row.id === id ? { ...row, ...patch } : row;

/** Патч записи реестра во всех закэшированных списках (правка реквизитов,
 *  архив/возврат). ВАЖНО: кэш страниц — InfiniteData (`pages[]`), а не одна
 *  страница: обращение к `data.items` бросало TypeError и мутация падала ДО
 *  запроса («Не удалось отправить», баг 25.10.2026). */
function patchLists(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
  patch: Partial<CounterpartyListItem>,
): void {
  queryClient.setQueriesData<ListPages>(
    { queryKey: [...counterpartiesKeys.all, 'pages'] },
    (data) =>
      data
        ? {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.map((row) => patchRow(row, id, patch)),
            })),
          }
        : data,
  );
  queryClient.setQueriesData<ListPage>(
    { queryKey: [...counterpartiesKeys.all, 'options'] },
    (data) => (data ? { ...data, items: data.items.map((row) => patchRow(row, id, patch)) } : data),
  );
}

/**
 * Правка реквизитов контрагента (карточка CRM): оптимистично патчим карточку
 * и строки реестра, откат снапшотом, инвалидация — после (I4). Архивная
 * запись правку не принимает (сервер 409 CRM_COUNTERPARTY_ARCHIVED).
 */
export function useUpdateCounterparty(id: string) {
  const queryClient = useQueryClient();
  const detailKey = counterpartiesKeys.detail(id);
  return useMutation({
    mutationFn: (body: UpdateCounterpartyBody) =>
      api<CounterpartyCard>(`/counterparties/${id}`, { method: 'PATCH', body }),
    onMutate: async (body) => {
      await queryClient.cancelQueries({ queryKey: counterpartiesKeys.all });
      const previous = queryClient.getQueryData<CounterpartyCard>(detailKey);
      const lists = snapshotLists(queryClient);
      if (previous) queryClient.setQueryData<CounterpartyCard>(detailKey, { ...previous, ...body });
      patchLists(queryClient, id, body);
      return { previous, lists };
    },
    onError: (error, _body, context) => {
      restoreSnapshot(queryClient, context?.lists);
      onCardError(queryClient, detailKey, context?.previous, error);
    },
    onSuccess: (card) => {
      queryClient.setQueryData(detailKey, card);
      invalidateRelatedModules(queryClient);
      toast.success(ui.counterparties.updatedDone);
    },
    onSettled: invalidateAll(queryClient),
  });
}

/** Архив / возврат контрагента (идемпотентно на сервере): id — переменная,
 *  чтобы одна мутация обслуживала и карточку, и строку реестра. */
export function useSetCounterpartyArchived() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      api<CounterpartyCard>(`/counterparties/${id}/${archived ? 'archive' : 'restore'}`, {
        method: 'POST',
      }),
    onMutate: async ({ id, archived }) => {
      await queryClient.cancelQueries({ queryKey: counterpartiesKeys.all });
      const detailKey = counterpartiesKeys.detail(id);
      const previous = queryClient.getQueryData<CounterpartyCard>(detailKey);
      const lists = snapshotLists(queryClient);
      const archivedAt = archived ? new Date().toISOString() : null;
      if (previous)
        queryClient.setQueryData<CounterpartyCard>(detailKey, { ...previous, archivedAt });
      patchLists(queryClient, id, { archivedAt });
      return { previous, lists, id };
    },
    onError: (error, _vars, context) => {
      restoreSnapshot(queryClient, context?.lists);
      if (context)
        onCardError(queryClient, counterpartiesKeys.detail(context.id), context.previous, error);
      else toastApiError(error);
    },
    onSuccess: (card) => {
      queryClient.setQueryData(counterpartiesKeys.detail(card.id), card);
      invalidateRelatedModules(queryClient);
      toast.success(
        card.archivedAt ? ui.counterparties.archivedDone : ui.counterparties.restoredDone,
      );
    },
    onSettled: invalidateAll(queryClient),
  });
}

/** Удаление контрагента (только без связей; связанный — 409, UI ведёт к архиву). */
export function useDeleteCounterparty() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/counterparties/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidateRelatedModules(queryClient);
      toast.success(ui.counterparties.deletedDone);
    },
    onError: (error) => toastApiError(error),
    onSettled: invalidateAll(queryClient),
  });
}

/** Патч контактного лица в карточке (правка/архив/возврат). */
function patchContact(
  queryClient: ReturnType<typeof useQueryClient>,
  detailKey: readonly unknown[],
  contactId: string,
  patch: Partial<ContactPerson>,
): void {
  queryClient.setQueryData<CounterpartyCard>(detailKey, (data) =>
    data
      ? {
          ...data,
          contactPersons: data.contactPersons.map((person) =>
            person.id === contactId ? { ...person, ...patch } : person,
          ),
        }
      : data,
  );
}

/** Правка контактного лица (только карточка CRM): оптимистично, откат снапшотом. */
export function useUpdateContactPerson(counterpartyId: string, contactId: string) {
  const queryClient = useQueryClient();
  const detailKey = counterpartiesKeys.detail(counterpartyId);
  return useMutation({
    mutationFn: (body: UpdateContactPersonBody) =>
      api<ContactPerson>(`/counterparties/${counterpartyId}/contacts/${contactId}`, {
        method: 'PATCH',
        body,
      }),
    onMutate: async (body) => {
      await queryClient.cancelQueries({ queryKey: detailKey });
      const previous = queryClient.getQueryData<CounterpartyCard>(detailKey);
      patchContact(queryClient, detailKey, contactId, body);
      return { previous };
    },
    onError: (error, _body, context) =>
      onCardError(queryClient, detailKey, context?.previous, error),
    onSuccess: (contact) => {
      patchContact(queryClient, detailKey, contactId, contact);
      toast.success(ui.counterparties.contactUpdated);
    },
    onSettled: invalidateAll(queryClient),
  });
}

/** Удаление контактного лица (физически, из карточки): id — в мутации, один
 *  хук на всю вкладку «Контакты» (меню строки любой записи). */
export function useDeleteContactPerson(counterpartyId: string) {
  const queryClient = useQueryClient();
  const detailKey = counterpartiesKeys.detail(counterpartyId);
  return useMutation({
    mutationFn: (contactId: string) =>
      api<void>(`/counterparties/${counterpartyId}/contacts/${contactId}`, { method: 'DELETE' }),
    onMutate: async (contactId) => {
      await queryClient.cancelQueries({ queryKey: detailKey });
      const previous = queryClient.getQueryData<CounterpartyCard>(detailKey);
      queryClient.setQueryData<CounterpartyCard>(detailKey, (data) =>
        data
          ? { ...data, contactPersons: data.contactPersons.filter((p) => p.id !== contactId) }
          : data,
      );
      return { previous };
    },
    onError: (error, _vars, context) =>
      onCardError(queryClient, detailKey, context?.previous, error),
    onSuccess: () => {
      toast.success(ui.counterparties.contactDeletedDone);
    },
    onSettled: invalidateAll(queryClient),
  });
}

/** Архив / возврат контактного лица (идемпотентно на сервере). */
export function useSetContactArchived(counterpartyId: string) {
  const queryClient = useQueryClient();
  const detailKey = counterpartiesKeys.detail(counterpartyId);
  return useMutation({
    mutationFn: ({ contactId, archived }: { contactId: string; archived: boolean }) =>
      api<ContactPerson>(
        `/counterparties/${counterpartyId}/contacts/${contactId}/${archived ? 'archive' : 'restore'}`,
        { method: 'POST' },
      ),
    onMutate: async ({ contactId, archived }) => {
      await queryClient.cancelQueries({ queryKey: detailKey });
      const previous = queryClient.getQueryData<CounterpartyCard>(detailKey);
      patchContact(queryClient, detailKey, contactId, {
        archivedAt: archived ? new Date().toISOString() : null,
      });
      return { previous };
    },
    onError: (error, _vars, context) =>
      onCardError(queryClient, detailKey, context?.previous, error),
    onSuccess: (contact) => {
      patchContact(queryClient, detailKey, contact.id, contact);
      toast.success(
        contact.archivedAt
          ? ui.counterparties.contactArchivedDone
          : ui.counterparties.contactRestoredDone,
      );
    },
    onSettled: invalidateAll(queryClient),
  });
}

/** Массовый архив/возврат (островок массовых действий реестра): один запрос,
 *  результат по записи — частичный успех норма. Тост «изменено n из m». */
export function useBulkCounterparties() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: BulkCounterpartiesBody) =>
      api<CounterpartyBulkResult>('/counterparties/bulk', { method: 'POST', body }),
    onSuccess: (result) => {
      invalidateRelatedModules(queryClient);
      toastBulkResult(result.results.filter((row) => row.ok).length, result.results.length);
    },
    onError: (error) => toastApiError(error),
    onSettled: invalidateAll(queryClient),
  });
}

/** Массовое действие по контактным лицам карточки (островок вкладки
 *  «Контакты»): контактов у организации единицы, отдельный bulk-эндпоинт не
 *  нужен — идём существующими ручками по записи (`Promise.allSettled`),
 *  частичный успех — норма. Тост «изменено n из m», после — инвалидация
 *  карточки (архив/возврат/удаление меняют и счётчики реестра). */
export function useBulkContacts(counterpartyId: string) {
  const queryClient = useQueryClient();
  const detailKey = counterpartiesKeys.detail(counterpartyId);
  return useMutation({
    mutationFn: async ({
      ids,
      action,
    }: {
      ids: readonly string[];
      action: 'archive' | 'restore' | 'delete';
    }) => {
      const results = await Promise.allSettled(
        ids.map((id) =>
          action === 'delete'
            ? api<void>(`/counterparties/${counterpartyId}/contacts/${id}`, { method: 'DELETE' })
            : api<ContactPerson>(`/counterparties/${counterpartyId}/contacts/${id}/${action}`, {
                method: 'POST',
              }),
        ),
      );
      return results.filter((result) => result.status === 'fulfilled').length;
    },
    onSuccess: (done, { ids }) => toastBulkResult(done, ids.length),
    onError: (error) => toastApiError(error),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: detailKey });
      void queryClient.invalidateQueries({ queryKey: counterpartiesKeys.all });
    },
  });
}
