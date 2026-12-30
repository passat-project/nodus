import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  KB_LIMITS,
  type CreateKbPageInput,
  type KbPageDetail,
  type KbTreeResponse,
  type MoveKbPageInput,
  type UpdateKbPageInput,
} from '@nodus/contracts';

import { toastApiError } from '../../../shared/api/error-toast.js';
import {
  archiveKbPage,
  createKbPage,
  deleteKbPage,
  deleteKbPageFile,
  fetchKbPage,
  fetchKbRevision,
  fetchKbRevisions,
  fetchKbTree,
  moveKbPage,
  restoreKbPage,
  restoreKbRevision,
  searchKbSpace,
  updateKbPage,
  uploadKbPageFile,
} from './kb-api.js';
import { kbKeys } from './kb-keys.js';

export {
  useCreateKbSpace,
  useKbSpace,
  useKbSpaces,
  useProjectKb,
  useProjectKbLinks,
  useToggleArchiveKbSpace,
  useUpdateKbSpace,
  useUpdateKbSpaceAccess,
} from './kb-space-queries.js';

/**
 * React Query хуки дерева, страниц, версий и файлов модуля «База знаний» (I4, #1208).
 */

/** Дерево папок и статей базы знаний (сохраняет предыдущее дерево до ответа новой базы, #1215, #1219). */
export function useKbTree(spaceId: string | null, includeArchived = false) {
  return useQuery({
    queryKey: kbKeys.tree(spaceId ?? '', includeArchived),
    queryFn: () => fetchKbTree(spaceId!, includeArchived),
    enabled: Boolean(spaceId),
    placeholderData: (prev) => (spaceId ? prev : undefined),
    staleTime: 60_000,
  });
}

/** Поиск статей внутри открытой базы знаний. */
export function useKbSpaceSearch(spaceId: string | null, query: string) {
  const trimmed = query.trim();
  return useQuery({
    queryKey: kbKeys.spaceSearch(spaceId ?? '', trimmed),
    queryFn: () => searchKbSpace(spaceId!, trimmed),
    enabled: Boolean(spaceId) && trimmed.length >= KB_LIMITS.searchQueryMin,
    staleTime: 10_000,
  });
}

/** Полная карточка статьи/папки (сохраняет предыдущую статью в `placeholderData` до ответа, без мигания). */
export function useKbPage(pageId: string | null) {
  return useQuery({
    queryKey: kbKeys.page(pageId ?? ''),
    queryFn: () => fetchKbPage(pageId!),
    enabled: Boolean(pageId),
    placeholderData: (prev) => (pageId ? prev : undefined),
    staleTime: 60_000,
  });
}

/** История версий статьи. */
export function useKbRevisions(pageId: string | null, enabled = true) {
  return useQuery({
    queryKey: kbKeys.revisions(pageId ?? ''),
    queryFn: () => fetchKbRevisions(pageId!),
    enabled: Boolean(pageId) && enabled,
  });
}

/** Конкретная версия статьи для предпросмотра. */
export function useKbRevision(pageId: string | null, version: number | null) {
  return useQuery({
    queryKey: kbKeys.revision(pageId ?? '', version ?? 0),
    queryFn: () => fetchKbRevision(pageId!, version!),
    enabled: Boolean(pageId) && version !== null,
  });
}

/** Создание статьи или папки в базе знаний. */
export function useCreateKbPage(spaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateKbPageInput) => createKbPage(spaceId, input),
    onSuccess: (created) => {
      qc.setQueryData(kbKeys.page(created.id), created);
      void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
    },
    onError: (err) => toastApiError(err),
  });
}

/**
 * Обновление статьи с оптимистичным обновлением заголовка, статуса и закрепления в дереве (I4).
 * Конфликт версий (409) не гасится общим тостом, если передан `silentConflict` — его обрабатывает редактор.
 */
export function useUpdateKbPage(spaceId: string, options: { silentConflict?: boolean } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ pageId, input }: { pageId: string; input: UpdateKbPageInput }) =>
      updateKbPage(pageId, input),
    onMutate: async ({ pageId, input }) => {
      const treeKey = kbKeys.tree(spaceId, false);
      const prevTree = qc.getQueryData<KbTreeResponse>(treeKey);
      if (
        prevTree &&
        (input.title !== undefined || input.isPinned !== undefined || input.status !== undefined)
      ) {
        qc.setQueryData<KbTreeResponse>(treeKey, {
          ...prevTree,
          items: prevTree.items.map((item) =>
            item.id === pageId
              ? {
                  ...item,
                  ...(input.title !== undefined ? { title: input.title } : {}),
                  ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
                  ...(input.status !== undefined ? { status: input.status } : {}),
                }
              : item,
          ),
        });
      }
      return { prevTree, treeKey };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevTree) qc.setQueryData(ctx.treeKey, ctx.prevTree);
      if (options.silentConflict && (err as { code?: string })?.code === 'KB_VERSION_CONFLICT') {
        return;
      }
      toastApiError(err);
    },
    onSuccess: (updated, { input }) => {
      qc.setQueryData<KbPageDetail>(kbKeys.page(updated.id), updated);
      void qc.invalidateQueries({ queryKey: kbKeys.revisions(updated.id) });
      void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
      // При смене заголовка обновляем оба варианта дерева и хлебные крошки вложенных статей.
      if (input.title !== undefined) {
        void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, false) });
        void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, true) });
        void qc.invalidateQueries({ queryKey: kbKeys.pages() });
      }
    },
  });
}

/** Перемещение узла в дереве (DnD и меню «Переместить») с откатом при ошибке. */
export function useMoveKbPage(spaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ pageId, input }: { pageId: string; input: MoveKbPageInput }) =>
      moveKbPage(pageId, input),
    onSuccess: (tree) => {
      qc.setQueryData(kbKeys.tree(spaceId, false), tree);
      void qc.invalidateQueries({ queryKey: kbKeys.pages() });
    },
    onError: (err) => {
      toastApiError(err);
      void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, false) });
    },
  });
}

/** Собирает ID узла и всех его потомков в плоском списке дерева БЗ (#1709). */
function collectSubtreeIds(
  items: readonly KbTreeResponse['items'][number][],
  rootId: string,
): Set<string> {
  const result = new Set<string>([rootId]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const item of items) {
      if (item.parentId && result.has(item.parentId) && !result.has(item.id)) {
        result.add(item.id);
        expanded = true;
      }
    }
  }
  return result;
}

/** Архивация, восстановление и удаление страницы/папки. */
export function useKbPageLifecycle(spaceId: string) {
  const qc = useQueryClient();
  const invalidate = (pageId: string) => {
    void qc.invalidateQueries({ queryKey: kbKeys.page(pageId) });
    void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
  };
  const archive = useMutation({
    mutationFn: (pageId: string) => archiveKbPage(pageId),
    onSuccess: (updated) => {
      qc.setQueryData(kbKeys.page(updated.id), updated);
      // Синхронно убираем архивированную ветку из активного дерева до рефетча, чтобы автовыбор не вернулся на неё (#1709).
      qc.setQueryData<KbTreeResponse>(kbKeys.tree(spaceId, false), (prev) => {
        if (!prev) return prev;
        const hidden = collectSubtreeIds(prev.items, updated.id);
        return { ...prev, items: prev.items.filter((item) => !hidden.has(item.id)) };
      });
      qc.setQueryData<KbTreeResponse>(kbKeys.tree(spaceId, true), (prev) => {
        if (!prev) return prev;
        const archivedIds = collectSubtreeIds(prev.items, updated.id);
        return {
          ...prev,
          items: prev.items.map((item) =>
            archivedIds.has(item.id) ? { ...item, status: 'archived' as const } : item,
          ),
        };
      });
      invalidate(updated.id);
      void qc.invalidateQueries({ queryKey: kbKeys.pages() });
      void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, false) });
      void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, true) });
    },
    onError: (err) => toastApiError(err),
  });
  const restore = useMutation({
    mutationFn: (pageId: string) => restoreKbPage(pageId),
    onSuccess: (updated) => {
      qc.setQueryData(kbKeys.page(updated.id), updated);
      invalidate(updated.id);
      void qc.invalidateQueries({ queryKey: kbKeys.pages() });
      void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, false) });
      void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, true) });
    },
    onError: (err) => toastApiError(err),
  });
  const remove = useMutation({
    mutationFn: (pageId: string) => deleteKbPage(pageId),
    onSuccess: (_res, pageId) => {
      // Синхронно вырезаем удалённый узел из кэша дерева ДО сброса `selectedPageId`,
      // чтобы автовыбор первой статьи не перешёл обратно на уже удалённый ID (#1709).
      qc.setQueryData<KbTreeResponse>(kbKeys.tree(spaceId, false), (prev) =>
        prev ? { ...prev, items: prev.items.filter((item) => item.id !== pageId) } : prev,
      );
      qc.setQueryData<KbTreeResponse>(kbKeys.tree(spaceId, true), (prev) =>
        prev ? { ...prev, items: prev.items.filter((item) => item.id !== pageId) } : prev,
      );
      // Не удаляем активный подписчик до навигации на обзор — иначе React Query сразу шлёт GET и получает 404.
      void qc.cancelQueries({ queryKey: kbKeys.page(pageId) });
      qc.removeQueries({ queryKey: kbKeys.page(pageId), type: 'inactive' });
      void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
      void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, false) });
      void qc.invalidateQueries({ queryKey: kbKeys.tree(spaceId, true) });
    },
    onError: (err) => toastApiError(err),
  });
  return { archive, restore, remove };
}

/** Восстановление версии статьи из истории ревизий (с проверкой `expectedVersion`, #1709). */
export function useRestoreKbRevision(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg: number | { version: number; expectedVersion?: number }) =>
      typeof arg === 'number'
        ? restoreKbRevision(pageId, arg)
        : restoreKbRevision(pageId, arg.version, arg.expectedVersion),
    onSuccess: (updated) => {
      qc.setQueryData(kbKeys.page(pageId), updated);
      void qc.invalidateQueries({ queryKey: kbKeys.revisions(pageId) });
      void qc.invalidateQueries({ queryKey: kbKeys.spaces() });
      // Откат ревизии папки/родительской статьи мог сменить заголовок —
      // обновляем дерево и хлебные крошки всех открытых дочерних статей (#2039).
      void qc.invalidateQueries({ queryKey: kbKeys.pages() });
      void qc.invalidateQueries({ queryKey: kbKeys.tree(updated.spaceId, false) });
      void qc.invalidateQueries({ queryKey: kbKeys.tree(updated.spaceId, true) });
    },
    onError: (err) => toastApiError(err),
  });
}

/** Загрузка и отвязка файлов/изображений статьи. */
export function useKbPageFiles(pageId: string) {
  const qc = useQueryClient();
  const upload = useMutation({
    mutationFn: ({ file, onProgress }: { file: File; onProgress?: (p: number) => void }) =>
      uploadKbPageFile(pageId, file, onProgress),
    onSuccess: (attachment) => {
      qc.setQueryData<KbPageDetail>(kbKeys.page(pageId), (current) =>
        current
          ? {
              ...current,
              attachments: [
                ...current.attachments.filter((a) => a.fileId !== attachment.fileId),
                attachment,
              ],
            }
          : current,
      );
    },
    onError: (err) => {
      toastApiError(err);
    },
  });
  const remove = useMutation({
    mutationFn: (fileId: string) => deleteKbPageFile(pageId, fileId),
    onSuccess: (_res, fileId) => {
      qc.setQueryData<KbPageDetail>(kbKeys.page(pageId), (current) =>
        current
          ? { ...current, attachments: current.attachments.filter((a) => a.fileId !== fileId) }
          : current,
      );
    },
    onError: (err) => toastApiError(err),
  });
  return { upload, remove };
}
