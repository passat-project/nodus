import { useContext } from 'react';
import {
  QueryClient,
  QueryClientContext,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  CreateSavedViewBody,
  ListEntity,
  SavedView,
  UpdateSavedViewBody,
} from '@nodus/contracts';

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
};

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
