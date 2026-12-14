import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  StorageCleanupSummary,
  StorageFilesQuery,
  StorageFilesResponse,
  StorageFileUsagesResponse,
  StorageMutationResult,
  StorageNotifyUserBody,
  StorageOverviewResponse,
  StorageS3ScanResult,
  StorageTrashQuery,
  StorageTrashResponse,
  StorageUsersQuery,
  StorageUsersResponse,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';

/** Ключи кэша раздела «Настройки портала → Хранилище» (#1238). */
export const storageQueryKeys = {
  all: ['settings', 'storage'] as const,
  overview: () => ['settings', 'storage', 'overview'] as const,
  users: (params: Partial<StorageUsersQuery>) => ['settings', 'storage', 'users', params] as const,
  files: (params: Partial<StorageFilesQuery>) => ['settings', 'storage', 'files', params] as const,
  fileUsages: (fileId: string) => ['settings', 'storage', 'file-usages', fileId] as const,
  trash: (params: Partial<StorageTrashQuery>) => ['settings', 'storage', 'trash', params] as const,
  cleanup: () => ['settings', 'storage', 'cleanup'] as const,
};

/** Собирает query string без undefined/пустых полей. */
function buildSearch(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '' || value === false) continue;
    qs.set(key, String(value));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

/** Сводка диска, SILO, БД и графиков ECharts. */
export function useStorageOverviewQuery(enabled = true) {
  return useQuery({
    queryKey: storageQueryKeys.overview(),
    queryFn: () => api<StorageOverviewResponse>('/admin/storage/overview'),
    enabled,
    staleTime: 30_000,
  });
}

/** Рейтинг сотрудников по объёму вложений (курсорная подгрузка без мигания при сортировке/поиске). */
export function useStorageUsersQuery(
  params: Omit<Partial<StorageUsersQuery>, 'cursor'>,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: storageQueryKeys.users(params),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<StorageUsersResponse>(
        `/admin/storage/users${buildSearch({ ...params, cursor: pageParam })}`,
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    enabled,
  });
}

/** Реестр активных файлов (курсорная подгрузка; `keepPreviousData` исключает мерцание при сортировке/фильтрах). */
export function useStorageFilesQuery(
  params: Omit<Partial<StorageFilesQuery>, 'cursor'>,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: storageQueryKeys.files(params),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<StorageFilesResponse>(
        `/admin/storage/files${buildSearch({ ...params, cursor: pageParam })}`,
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    enabled,
  });
}

/** Единая 30-дневная корзина файлов (курсорная подгрузка без мигания при поиске/фильтрах). */
export function useStorageTrashQuery(
  params: Omit<Partial<StorageTrashQuery>, 'cursor'>,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: storageQueryKeys.trash(params),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<StorageTrashResponse>(
        `/admin/storage/trash${buildSearch({ ...params, cursor: pageParam })}`,
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    enabled,
  });
}

/** Потенциал 1-кликовой безопасной очистки и последний скан бакета SILO. */
export function useStorageCleanupSummaryQuery(enabled = true) {
  return useQuery({
    queryKey: storageQueryKeys.cleanup(),
    queryFn: () => api<StorageCleanupSummary>('/admin/storage/cleanup/summary'),
    enabled,
  });
}

/** Список всех видимых привязок (мест использования) физического файла (#1504). */
export function useStorageFileUsagesQuery(fileId: string | null) {
  return useQuery({
    queryKey: storageQueryKeys.fileUsages(fileId ?? ''),
    queryFn: () => api<StorageFileUsagesResponse>(`/admin/storage/files/${fileId}/usages`),
    enabled: Boolean(fileId),
    staleTime: 15_000,
  });
}

/** Перемещение выбранных файлов (или всех их привязок при `includeAllCopies`) в 30-дневную корзину. */
export function useTrashStorageFiles() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg: string[] | { ids: string[]; includeAllCopies?: boolean }) => {
      const body = Array.isArray(arg) ? { ids: arg } : arg;
      return api<StorageMutationResult>('/admin/storage/files/trash', {
        method: 'POST',
        body,
      });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: storageQueryKeys.all }),
  });
}

/** Восстановление выбранных файлов (или всех их удалённых копий) из 30-дневной корзины. */
export function useRestoreStorageFiles() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg: string[] | { ids: string[]; includeAllCopies?: boolean }) => {
      const body = Array.isArray(arg) ? { ids: arg } : arg;
      return api<StorageMutationResult>('/admin/storage/trash/restore', {
        method: 'POST',
        body,
      });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: storageQueryKeys.all }),
  });
}

/** Окончательное физическое удаление выбранных файлов (или всех их удалённых копий) из корзины. */
export function usePurgeStorageFiles() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg: string[] | { ids: string[]; includeAllCopies?: boolean }) => {
      const body = Array.isArray(arg) ? { ids: arg } : arg;
      return api<StorageMutationResult>('/admin/storage/trash/purge', {
        method: 'POST',
        body,
      });
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: storageQueryKeys.all }),
  });
}

/** Полная физическая очистка 30-дневной корзины. */
export function useEmptyStorageTrash() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<StorageMutationResult>('/admin/storage/trash/empty', {
        method: 'POST',
        body: {},
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: storageQueryKeys.all }),
  });
}

/** Безопасная 1-кликовая очистка (версии ONLYOFFICE, брошенные, аватары, сироты SILO). */
export function useRunStorageCleanup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      action:
        'prune-versions' | 'unclaimed-and-exports' | 'stale-avatars-and-previews' | 's3-orphans',
    ) =>
      api<StorageMutationResult>(`/admin/storage/cleanup/${action}`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: storageQueryKeys.all }),
  });
}

/** Сверка физического бакета SILO с БД (поиск сирот). */
export function useScanSiloOrphans() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<StorageS3ScanResult>('/admin/storage/cleanup/s3-scan', {
        method: 'POST',
        body: {},
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: storageQueryKeys.cleanup() }),
  });
}

/** Ручная пересборка индекса принадлежности файлов. */
export function useReindexStorage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<{ indexedCount: number; indexedAt: string }>('/admin/storage/reindex', {
        method: 'POST',
        body: {},
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: storageQueryKeys.all }),
  });
}

/** Отправка мягкого уведомления сотруднику о большом объёме его файлов. */
export function useNotifyStorageUser() {
  return useMutation({
    mutationFn: (body: StorageNotifyUserBody) =>
      api<{ sent: boolean }>('/admin/storage/notify-user', {
        method: 'POST',
        body,
      }),
  });
}
