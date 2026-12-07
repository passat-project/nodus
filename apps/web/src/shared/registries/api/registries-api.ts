import { useContext } from 'react';
import {
  QueryClient,
  QueryClientContext,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  AnnulRegistryRowBody,
  CreateRegistryBody,
  CreateRegistryRowBody,
  ListRegistryRowsQuery,
  ListResult,
  Registry,
  RegistryAccessSummary,
  RegistryRow,
  RegistryRowLookupResponse,
  UpdateRegistryBody,
  UpdateRegistryRowBody,
} from '@nodus/contracts';

import { api } from '../../api-client.js';
import { applyExtParams, type ListExtParams } from '../../views/list-ext/list-ext-query.js';
import { patchRegistryCaches, patchRowPages, rollbackRegistryCaches } from './registry-cache.js';

/**
 * REST-клиент и React Query хуки модуля реестров (#636):
 * общий слой `shared/registries/` используется страницей «Автоматизация → Реестры»,
 * редактором атрибута-ссылки `registry_row`, формулами (ВПР), шагами и вкладками карточек (#637).
 */

export const registryKeys = {
  all: ['registries'] as const,
  accessSummary: () => [...registryKeys.all, 'access-summary'] as const,
  list: (includeArchived = false) => [...registryKeys.all, 'list', { includeArchived }] as const,
  detail: (id: string) => [...registryKeys.all, 'detail', id] as const,
  rowsRoot: (registryId: string) => [...registryKeys.all, 'rows', registryId] as const,
  rows: (registryId: string, params: Record<string, unknown>) =>
    [...registryKeys.rowsRoot(registryId), params] as const,
  lookup: (registryId: string, search: string) =>
    [...registryKeys.all, 'lookup', registryId, { search }] as const,
};

/** Запасной клиент для изолированных unit-тестов без QueryClientProvider (enabled: false). */
const FALLBACK_QUERY_CLIENT = new QueryClient();

/** Сводка видимости вкладки «Автоматизация → Реестры» для текущего пользователя. */
export function useRegistryAccessSummary(enabled = true) {
  const client = useContext(QueryClientContext);
  return useQuery(
    {
      queryKey: registryKeys.accessSummary(),
      queryFn: () => api<RegistryAccessSummary>('/registries/access-summary'),
      enabled: Boolean(client) && enabled,
      staleTime: 60_000,
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
}

/** Список доступных текущему пользователю реестров. */
export function useRegistries(opts: { includeArchived?: boolean; enabled?: boolean } = {}) {
  const client = useContext(QueryClientContext);
  const includeArchived = opts.includeArchived ?? false;
  return useQuery(
    {
      queryKey: registryKeys.list(includeArchived),
      queryFn: () =>
        api<Registry[]>(`/registries${includeArchived ? '?includeArchived=true' : ''}`),
      enabled: Boolean(client) && (opts.enabled ?? true),
      staleTime: 30_000,
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
}

/** Карточка конкретного реестра. */
export function useRegistry(id: string | null) {
  return useQuery({
    queryKey: registryKeys.detail(id ?? ''),
    queryFn: () => api<Registry>(`/registries/${id}`),
    enabled: Boolean(id),
    staleTime: 30_000,
  });
}

/** Создание реестра (только настройщик `workflow.manage`; ждёт серверного UUID). */
export function useCreateRegistry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateRegistryBody) =>
      api<Registry>('/registries', { method: 'POST', body }),
    onSuccess: (created) => {
      queryClient.setQueryData(registryKeys.detail(created.id), created);
      void queryClient.invalidateQueries({ queryKey: registryKeys.all });
    },
  });
}

/** Обновление настроек реестра: оптимистично с откатом при ошибке (I4). */
export function useUpdateRegistry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateRegistryBody }) =>
      api<Registry>(`/registries/${id}`, { method: 'PATCH', body }),
    onMutate: async ({ id, body }) => {
      await queryClient.cancelQueries({ queryKey: registryKeys.all });
      return patchRegistryCaches(
        queryClient,
        [...registryKeys.all, 'list'],
        registryKeys.detail(id),
        id,
        (reg) => ({
          ...reg,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.icon !== undefined ? { icon: body.icon } : {}),
          ...(body.color !== undefined ? { color: body.color } : {}),
          ...(body.access !== undefined ? { access: body.access } : {}),
          ...(body.form !== undefined ? { form: body.form } : {}),
          ...(body.titleFieldId !== undefined ? { titleFieldId: body.titleFieldId } : {}),
          ...(body.appendOnly !== undefined ? { appendOnly: body.appendOnly } : {}),
        }),
      );
    },
    onError: (_err, _vars, ctx) => rollbackRegistryCaches(queryClient, ctx),
    onSuccess: (updated) => {
      queryClient.setQueryData(registryKeys.detail(updated.id), updated);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: registryKeys.all }),
  });
}

/** Архивация реестра: оптимистично с откатом при ошибке (I4). */
export function useArchiveRegistry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Registry>(`/registries/${id}/archive`, { method: 'POST' }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: registryKeys.all });
      const now = new Date().toISOString();
      return patchRegistryCaches(
        queryClient,
        [...registryKeys.all, 'list'],
        registryKeys.detail(id),
        id,
        (reg) => ({ ...reg, archivedAt: now }),
      );
    },
    onError: (_err, _id, ctx) => rollbackRegistryCaches(queryClient, ctx),
    onSuccess: (updated) => {
      queryClient.setQueryData(registryKeys.detail(updated.id), updated);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: registryKeys.all }),
  });
}

/** Восстановление реестра из архива: оптимистично с откатом при ошибке (I4). */
export function useRestoreRegistry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Registry>(`/registries/${id}/restore`, { method: 'POST' }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: registryKeys.all });
      return patchRegistryCaches(
        queryClient,
        [...registryKeys.all, 'list'],
        registryKeys.detail(id),
        id,
        (reg) => ({ ...reg, archivedAt: null }),
      );
    },
    onError: (_err, _id, ctx) => rollbackRegistryCaches(queryClient, ctx),
    onSuccess: (updated) => {
      queryClient.setQueryData(registryKeys.detail(updated.id), updated);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: registryKeys.all }),
  });
}

export interface RegistryRowsQueryArgs {
  limit?: number;
  search?: string;
  scopeKind?: ListRegistryRowsQuery['scopeKind'];
  scopeId?: string;
  ext?: ListExtParams;
  enabled?: boolean;
}

/** Бесконечный серверный список строк реестра (keyset-пагинация, фильтры, группировка, итоги). */
export function useRegistryRows(registryId: string | null, args: RegistryRowsQueryArgs = {}) {
  const limit = args.limit ?? 50;
  const search = args.search?.trim() || undefined;
  const scopeKind = args.scopeKind;
  const scopeId = args.scopeId;
  const ext = args.ext;

  const keyParams = { limit, search, scopeKind, scopeId, ext };

  return useInfiniteQuery({
    queryKey: registryKeys.rows(registryId ?? '', keyParams),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams();
      qs.set('limit', String(limit));
      if (search) qs.set('search', search);
      if (scopeKind && scopeId) {
        qs.set('scopeKind', scopeKind);
        qs.set('scopeId', scopeId);
      }
      if (pageParam) qs.set('cursor', pageParam);
      if (ext) applyExtParams(qs, ext);
      return api<ListResult<RegistryRow>>(`/registries/${registryId}/rows?${qs.toString()}`);
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(registryId) && (args.enabled ?? true),
    placeholderData: keepPreviousData,
  });
}

/** Серверный поиск видимых строк реестра для выпадающего списка поля `registry_row`. */
export function useRegistryRowLookup(
  registryId: string | null | undefined,
  search: string,
  opts: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: registryKeys.lookup(registryId ?? '', search),
    queryFn: () => {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      return api<RegistryRowLookupResponse>(
        `/registries/${registryId}/rows/lookup${qs.size > 0 ? `?${qs.toString()}` : ''}`,
      );
    },
    enabled: Boolean(registryId) && (opts.enabled ?? true),
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });
}

/** Добавление строки реестра вручную. */
export function useCreateRegistryRow(registryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateRegistryRowBody) =>
      api<RegistryRow>(`/registries/${registryId}/rows`, { method: 'POST', body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: registryKeys.rowsRoot(registryId) });
      void queryClient.invalidateQueries({ queryKey: [...registryKeys.all, 'lookup', registryId] });
    },
  });
}

/** Обновление колонок строки реестра: оптимистично с откатом при ошибке (I4). */
export function useUpdateRegistryRow(registryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ rowId, body }: { rowId: string; body: UpdateRegistryRowBody }) =>
      api<RegistryRow>(`/registries/${registryId}/rows/${rowId}`, { method: 'PATCH', body }),
    onMutate: async ({ rowId, body }) => {
      await queryClient.cancelQueries({ queryKey: registryKeys.rowsRoot(registryId) });
      const prev = patchRowPages(queryClient, registryKeys.rowsRoot(registryId), (page) => ({
        ...page,
        items: page.items.map((row) => {
          if (row.id !== rowId) return row;
          const nextFields = { ...row.customFields };
          for (const [k, v] of Object.entries(body.customFields ?? {})) {
            if (v === null) delete nextFields[k];
            else nextFields[k] = v;
          }
          return { ...row, customFields: nextFields };
        }),
      }));
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      for (const [key, data] of ctx?.prev ?? []) queryClient.setQueryData(key, data);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: registryKeys.rowsRoot(registryId) });
      void queryClient.invalidateQueries({ queryKey: [...registryKeys.all, 'lookup', registryId] });
    },
  });
}

/** Удаление строки реестра: оптимистично с откатом при ошибке (I4). */
export function useDeleteRegistryRow(registryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (rowId: string) =>
      api<void>(`/registries/${registryId}/rows/${rowId}`, { method: 'DELETE' }),
    onMutate: async (rowId) => {
      await queryClient.cancelQueries({ queryKey: registryKeys.rowsRoot(registryId) });
      const prev = patchRowPages(queryClient, registryKeys.rowsRoot(registryId), (page) => ({
        ...page,
        items: page.items.filter((row) => row.id !== rowId),
      }));
      return { prev };
    },
    onError: (_err, _rowId, ctx) => {
      for (const [key, data] of ctx?.prev ?? []) queryClient.setQueryData(key, data);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: registryKeys.rowsRoot(registryId) });
      void queryClient.invalidateQueries({ queryKey: [...registryKeys.all, 'lookup', registryId] });
    },
  });
}

/** Аннулирование строки реестра с обязательной причиной (#557): строка остаётся в журнале. */
export function useAnnulRegistryRow(registryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ rowId, body }: { rowId: string; body: AnnulRegistryRowBody }) =>
      api<RegistryRow>(`/registries/${registryId}/rows/${rowId}/annul`, { method: 'POST', body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: registryKeys.rowsRoot(registryId) });
      void queryClient.invalidateQueries({ queryKey: [...registryKeys.all, 'lookup', registryId] });
    },
  });
}
