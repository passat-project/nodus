import { useContext } from 'react';
import {
  QueryClient,
  QueryClientContext,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { listsStrings } from '@nodus/contracts';
import type {
  ApplyCompanyFilterDefaultsBody,
  CreateSavedViewBody,
  FilterWorkspaceResponse,
  ListEntity,
  SavedView,
  UpdateSavedViewBody,
  UpdateUserFilterPrefsBody,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../api-client.js';

/**
 * Сохранённые настройки списков — REST /views (#435). Рамка чтения: журнал
 * (личные), проект (общие + личные + списки типов проекта). Событий нет
 * (I13): после мутаций рамка перечитывается вручную.
 */

export const savedViewsKeys = {
  all: ['views'] as const,
  journal: (entity?: ListEntity) => [...savedViewsKeys.all, 'journal', entity ?? 'any'] as const,
  catalog: (entity?: ListEntity) => [...savedViewsKeys.all, 'catalog', entity ?? 'any'] as const,
  detail: (id: string) => [...savedViewsKeys.all, 'detail', id] as const,
  project: (projectId: string) => [...savedViewsKeys.all, 'project', projectId] as const,
  registry: (registryId: string) => [...savedViewsKeys.all, 'registry', registryId] as const,
  workspace: (viewKey: string, entity: ListEntity, projectId?: string, registryId?: string) =>
    [
      ...savedViewsKeys.all,
      'workspace',
      viewKey,
      entity,
      projectId ?? '',
      registryId ?? '',
    ] as const,
};

/** Рабочее пространство фильтров поверхности (`GET /views/workspace`, #1319). */
export function useFilterWorkspaceQuery(params: {
  viewKey: string;
  entity: ListEntity;
  projectId?: string;
  registryId?: string;
  enabled?: boolean;
  initialData?: FilterWorkspaceResponse;
}) {
  const client = useContext(QueryClientContext);
  const qs = new URLSearchParams({ viewKey: params.viewKey, entity: params.entity });
  if (params.projectId) qs.set('projectId', params.projectId);
  if (params.registryId) qs.set('registryId', params.registryId);
  return useQuery(
    {
      queryKey: savedViewsKeys.workspace(
        params.viewKey,
        params.entity,
        params.projectId,
        params.registryId,
      ),
      queryFn: () => api<FilterWorkspaceResponse>(`/views/workspace?${qs.toString()}`),
      enabled: Boolean(client) && (params.enabled ?? true) && params.viewKey.length > 0,
      staleTime: 60_000,
      placeholderData: keepPreviousData,
      ...(params.initialData ? { initialData: params.initialData, initialDataUpdatedAt: 0 } : {}),
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
}

/** Обновление личных предпочтений панели (`PUT /views/prefs/:viewKey`, #1319). */
export function useUpsertFilterPrefs() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ viewKey, body }: { viewKey: string; body: UpdateUserFilterPrefsBody }) =>
      api<FilterWorkspaceResponse>(`/views/prefs/${encodeURIComponent(viewKey)}`, {
        method: 'PUT',
        body,
      }),
    onMutate: async ({ viewKey, body }) => {
      const queryKey = savedViewsKeys.workspace(
        viewKey,
        body.entity,
        body.projectId,
        body.registryId,
      );
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<FilterWorkspaceResponse>(queryKey);
      if (previous) {
        queryClient.setQueryData<FilterWorkspaceResponse>(queryKey, {
          ...previous,
          ...(body.pinned !== undefined ? { effectivePin: body.pinned } : {}),
          ...(body.visibleFields !== undefined
            ? { effectiveVisibleFields: body.visibleFields ? [...body.visibleFields] : null }
            : {}),
        });
      }
      return { previous, queryKey };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(context.queryKey, context.previous);
      }
      toast.error(listsStrings.panel.saveViewError);
    },
    onSuccess: (workspace, { viewKey, body }) => {
      queryClient.setQueryData(
        savedViewsKeys.workspace(viewKey, body.entity, body.projectId, body.registryId),
        workspace,
      );
    },
  });
}

/** Команда Администратора «Применить для всех» (`POST /views/company-defaults/apply`, #1319). */
export function useApplyCompanyFilterDefaults() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ApplyCompanyFilterDefaultsBody) =>
      api<FilterWorkspaceResponse>('/views/company-defaults/apply', {
        method: 'POST',
        body,
      }),
    onSuccess: (workspace, body) => {
      queryClient.setQueryData(
        savedViewsKeys.workspace(body.viewKey, body.entity, body.projectId, body.registryId),
        workspace,
      );
      void queryClient.invalidateQueries({ queryKey: savedViewsKeys.all });
    },
  });
}

/** Запасной клиент для изолированных unit-тестов без QueryClientProvider (enabled: false). */
const FALLBACK_QUERY_CLIENT = new QueryClient();

/** Каталог доступных сохранённых списков для пикеров вкладок карточки (#637). */
export function useCatalogSavedViews(entity?: ListEntity, enabled = true) {
  const client = useContext(QueryClientContext);
  return useQuery(
    {
      queryKey: savedViewsKeys.catalog(entity),
      queryFn: () => api<SavedView[]>(`/views?catalog=true${entity ? `&entity=${entity}` : ''}`),
      enabled: Boolean(client) && enabled,
      staleTime: 30_000,
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
}

/** Один сохранённый список по id для вкладки карточки (#637); чужой/удалённый → 404. */
export function useSavedView(id: string | null) {
  return useQuery({
    queryKey: savedViewsKeys.detail(id ?? ''),
    queryFn: () => api<SavedView>(`/views/${id}`),
    enabled: Boolean(id),
    staleTime: 30_000,
    retry: false,
  });
}

/** Личные виды журнала (сущность — по желанию). */
export function useJournalSavedViews(entity?: ListEntity) {
  return useQuery({
    queryKey: savedViewsKeys.journal(entity),
    queryFn: () => api<SavedView[]>(`/views?journal=true${entity ? `&entity=${entity}` : ''}`),
    staleTime: 30_000,
  });
}

/** Виды конкретного реестра (#636): личные виды текущего пользователя на этом реестре. */
export function useRegistrySavedViews(registryId: string | null) {
  return useQuery({
    queryKey: savedViewsKeys.registry(registryId ?? ''),
    queryFn: () => api<SavedView[]>(`/views?registryId=${registryId}`),
    enabled: Boolean(registryId),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
}

/** Виды рамки проекта: общие проектные + личные + списки типов, создаваемых
 *  в проекте (готовые вкладки, порядок сервера: общие → типов → личные). */
export function useProjectSavedViews(projectId: string) {
  return useQuery({
    queryKey: savedViewsKeys.project(projectId),
    queryFn: () => api<SavedView[]>(`/views?projectId=${projectId}`),
    enabled: projectId.length > 0,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
}

/** Создание настройки (уровень и рамка — по телу; права решает сервер). */
export function useCreateSavedView() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateSavedViewBody) => api<SavedView>('/views', { method: 'POST', body }),
    onSuccess: (view) => {
      void queryClient.invalidateQueries({ queryKey: savedViewsKeys.all });
      if (view.scope.kind === 'journal') {
        queryClient.setQueryData<SavedView[]>(savedViewsKeys.journal(), (old) =>
          old ? [...old, view] : [view],
        );
      }
    },
  });
}

/** Удаление настройки (владелец/руководство/настройщик — сервер). */
export function useDeleteSavedView() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/views/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: savedViewsKeys.all });
    },
  });
}

/** Правка настройки: обновить настройки уже созданного списка (условия/
 *  сортировка/группировка/итоги) из его же панели — владелец личной,
 *  руководство проектной, настройщик типовой (права решает сервер). */
export function useUpdateSavedView() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateSavedViewBody }) =>
      api<SavedView>(`/views/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: savedViewsKeys.all });
    },
  });
}
