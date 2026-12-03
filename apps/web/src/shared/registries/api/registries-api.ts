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
  VoidRegistryRowBody,
} from '@nodus/contracts';

import { api } from '../../api-client.js';
import { applyExtParams, type ListExtParams } from '../../views/list-ext/list-ext-query.js';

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
  lookup: (registryId: string, search: string, includeVoided = false) =>
    [...registryKeys.all, 'lookup', registryId, { search, includeVoided }] as const,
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

/** Создание реестра (только настройщик `workflow.manage`). */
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

/** Обновление настроек реестра (имя, описание, права, форма, appendOnly, колонка подписи). */
export function useUpdateRegistry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateRegistryBody }) =>
      api<Registry>(`/registries/${id}`, { method: 'PATCH', body }),
    onSuccess: (updated) => {
      queryClient.setQueryData(registryKeys.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: registryKeys.all });
    },
  });
}

/** Архивация реестра. */
export function useArchiveRegistry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Registry>(`/registries/${id}/archive`, { method: 'POST' }),
    onSuccess: (updated) => {
      queryClient.setQueryData(registryKeys.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: registryKeys.all });
    },
  });
}

/** Восстановление реестра из архива. */
export function useRestoreRegistry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<Registry>(`/registries/${id}/restore`, { method: 'POST' }),
    onSuccess: (updated) => {
      queryClient.setQueryData(registryKeys.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: registryKeys.all });
    },
  });
}

export interface RegistryRowsQueryArgs {
  limit?: number;
  search?: string;
  voided?: ListRegistryRowsQuery['voided'];
  scopeKind?: ListRegistryRowsQuery['scopeKind'];
  scopeId?: string;
  ext?: ListExtParams;
  enabled?: boolean;
}

/** Бесконечный серверный список строк реестра (keyset-пагинация, фильтры, группировка, итоги). */
export function useRegistryRows(registryId: string | null, args: RegistryRowsQueryArgs = {}) {
  const limit = args.limit ?? 50;
  const search = args.search?.trim() || undefined;
  const voided = args.voided ?? 'active';
  const scopeKind = args.scopeKind;
  const scopeId = args.scopeId;
  const ext = args.ext;

  const keyParams = { limit, search, voided, scopeKind, scopeId, ext };

  return useInfiniteQuery({
    queryKey: registryKeys.rows(registryId ?? '', keyParams),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams();
      qs.set('limit', String(limit));
      qs.set('voided', voided);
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
  opts: { includeVoided?: boolean; enabled?: boolean } = {},
) {
  const includeVoided = opts.includeVoided ?? false;
  return useQuery({
    queryKey: registryKeys.lookup(registryId ?? '', search, includeVoided),
    queryFn: () => {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (includeVoided) qs.set('includeVoided', 'true');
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

/** Обновление колонок строки реестра. */
export function useUpdateRegistryRow(registryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ rowId, body }: { rowId: string; body: UpdateRegistryRowBody }) =>
      api<RegistryRow>(`/registries/${registryId}/rows/${rowId}`, { method: 'PATCH', body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: registryKeys.rowsRoot(registryId) });
      void queryClient.invalidateQueries({ queryKey: [...registryKeys.all, 'lookup', registryId] });
    },
  });
}

/** Аннулирование строки реестра с обязательной причиной. */
export function useVoidRegistryRow(registryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ rowId, body }: { rowId: string; body: VoidRegistryRowBody }) =>
      api<RegistryRow>(`/registries/${registryId}/rows/${rowId}/void`, { method: 'POST', body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: registryKeys.rowsRoot(registryId) });
      void queryClient.invalidateQueries({ queryKey: [...registryKeys.all, 'lookup', registryId] });
    },
  });
}
