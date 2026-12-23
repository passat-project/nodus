import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ProjectDetail, ProjectListItem } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { JOURNAL_PREFIX, type JournalPages } from './project-mutation-helpers.js';

/** Пересортировывает уже загруженные страницы журнала так, чтобы закреплённые проекты
 *  мгновенно оказывались сверху (по `pinnedAt DESC`), сохраняя относительный порядок остальных. */
function reorderJournalWithPins(data: JournalPages): JournalPages {
  const flat = data.pages.flatMap((page) => page.items);
  const pinned = flat
    .filter((item) => item.isPinned)
    .sort((a, b) => (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? ''));
  const unpinned = flat.filter((item) => !item.isPinned);
  const ordered = [...pinned, ...unpinned];
  let offset = 0;
  return {
    ...data,
    pages: data.pages.map((page) => {
      const nextItems = ordered.slice(offset, offset + page.items.length);
      offset += page.items.length;
      return { ...page, items: nextItems };
    }),
  };
}

/**
 * Оптимистичное закрепление/открепление проекта вверху журнала («скрепка», I4):
 * - сразу обновляет `isPinned` / `pinnedAt` в карточке, справочнике и всех страницах журнала;
 * - мгновенно поднимает закреплённый проект вверх (или опускает снятый под закреплённые);
 * - при ошибке полностью откатывает все снапшоты кэша и показывает тост ошибки.
 */
export function useTogglePinProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
      api<void>(`/projects/${id}/pin`, { method: pinned ? 'POST' : 'DELETE' }),
    onMutate: async ({ id, pinned }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: JOURNAL_PREFIX }),
        queryClient.cancelQueries({ queryKey: projectsKeys.detail(id) }),
      ]);
      const previousJournals = queryClient.getQueriesData<JournalPages>({
        queryKey: JOURNAL_PREFIX,
      });
      const previousDetail = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(id));
      const pinnedAt = pinned ? new Date().toISOString() : null;

      for (const [key, data] of previousJournals) {
        if (!data) continue;
        const patched: JournalPages = {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            items: page.items.map((row: ProjectListItem) =>
              row.id === id ? { ...row, isPinned: pinned, pinnedAt } : row,
            ),
          })),
        };
        queryClient.setQueryData<JournalPages>(key, reorderJournalWithPins(patched));
      }

      if (previousDetail) {
        queryClient.setQueryData<ProjectDetail>(projectsKeys.detail(id), {
          ...previousDetail,
          isPinned: pinned,
          pinnedAt,
        });
      }

      return { previousJournals, previousDetail, id };
    },
    onError: (error, _vars, context) => {
      if (context) {
        for (const [key, data] of context.previousJournals) {
          queryClient.setQueryData(key, data);
        }
        if (context.previousDetail) {
          queryClient.setQueryData(projectsKeys.detail(context.id), context.previousDetail);
        }
      }
      toastApiError(error);
    },
    onSettled: (_data, _error, vars) => {
      void queryClient.invalidateQueries({ queryKey: JOURNAL_PREFIX });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.detail(vars.id) });
    },
  });
}
