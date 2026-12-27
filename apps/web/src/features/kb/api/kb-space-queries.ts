import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateKbSpaceInput,
  KbSpaceKind,
  UpdateKbSpaceAccessInput,
  UpdateKbSpaceInput,
} from '@nodus/contracts';

import { toastApiError } from '../../../shared/api/error-toast.js';
import {
  archiveKbSpace,
  createKbSpace,
  fetchKbSpace,
  fetchKbSpaces,
  fetchProjectKb,
  linkProjectKbSpace,
  restoreKbSpace,
  unlinkProjectKbSpace,
  updateKbSpace,
  updateKbSpaceAccess,
} from './kb-api.js';
import { kbKeys } from './kb-keys.js';

/**
 * React Query хуки пространств (баз знаний) и связей с проектами (#1208).
 * Вынесены из `kb-queries.ts` по правилу I5 (≤ 300 строк) и реэкспортируются оттуда.
 */

/** Список доступных баз знаний. */
export function useKbSpaces(params?: { kind?: KbSpaceKind; includeArchived?: boolean }) {
  return useQuery({
    queryKey: kbKeys.spacesList(params),
    queryFn: () => fetchKbSpaces(params),
    staleTime: 30_000,
  });
}

/** Подробная карточка базы знаний (удерживает предыдущую карточку до ответа новой базы, #1219). */
export function useKbSpace(spaceId: string | null) {
  return useQuery({
    queryKey: kbKeys.space(spaceId ?? ''),
    queryFn: () => fetchKbSpace(spaceId!),
    enabled: Boolean(spaceId),
    placeholderData: (prev) => (spaceId ? prev : undefined),
    staleTime: 60_000,
  });
}

/** База знаний проекта и подключённые корпоративные справочники (вкладка карточки проекта). */
export function useProjectKb(projectId: string) {
  return useQuery({
    queryKey: kbKeys.project(projectId),
    queryFn: () => fetchProjectKb(projectId),
    enabled: Boolean(projectId),
    staleTime: 15_000,
  });
}

/** Создание корпоративной или проектной базы знаний. */
export function useCreateKbSpace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateKbSpaceInput) => createKbSpace(input),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
      if (created.projectId) {
        void qc.invalidateQueries({ queryKey: kbKeys.project(created.projectId) });
      }
    },
    onError: (err) => toastApiError(err),
  });
}

/** Обновление настроек базы знаний. */
export function useUpdateKbSpace(spaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateKbSpaceInput) => updateKbSpace(spaceId, input),
    onSuccess: (updated) => {
      qc.setQueryData(kbKeys.space(spaceId), updated);
      void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
      if (updated.projectId) {
        void qc.invalidateQueries({ queryKey: kbKeys.project(updated.projectId) });
      }
    },
    onError: (err) => toastApiError(err),
  });
}

/** Обновление правил доступа корпоративной базы знаний. */
export function useUpdateKbSpaceAccess(spaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateKbSpaceAccessInput) => updateKbSpaceAccess(spaceId, input),
    onSuccess: (updated) => {
      qc.setQueryData(kbKeys.space(spaceId), updated);
      void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
      // Обновляем права уже открытых статей (`page.access.canEdit`) без ожидания WS/F5 (#1917).
      void qc.invalidateQueries({ queryKey: kbKeys.pages() });
    },
    onError: (err) => toastApiError(err),
  });
}

/** Архивация или восстановление базы знаний. */
export function useToggleArchiveKbSpace(spaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (archive: boolean) => (archive ? archiveKbSpace(spaceId) : restoreKbSpace(spaceId)),
    onSuccess: (updated) => {
      qc.setQueryData(kbKeys.space(spaceId), updated);
      void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
      // Инвалидируем кэш страниц, чтобы кнопки редактирования/вложений сразу обновились после архивации/восстановления (#1917).
      void qc.invalidateQueries({ queryKey: kbKeys.pages() });
      if (updated.projectId) {
        void qc.invalidateQueries({ queryKey: kbKeys.project(updated.projectId) });
      }
    },
    onError: (err) => toastApiError(err),
  });
}

/** Подключение/отключение корпоративной базы-ярлыка к проекту. */
export function useProjectKbLinks(projectId: string) {
  const qc = useQueryClient();
  const link = useMutation({
    mutationFn: (spaceId: string) => linkProjectKbSpace(projectId, spaceId),
    onSuccess: (data) => qc.setQueryData(kbKeys.project(projectId), data),
    onError: (err) => toastApiError(err),
  });
  const unlink = useMutation({
    mutationFn: (spaceId: string) => unlinkProjectKbSpace(projectId, spaceId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: kbKeys.project(projectId) }),
    onError: (err) => toastApiError(err),
  });
  return { link, unlink };
}
