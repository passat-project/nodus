import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Paginated, ProjectDetail, ProjectListItem } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { counterpartyRelationsKeys } from '../../../shared/api/counterparty-relations.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { JOURNAL_PREFIX, type JournalPages } from './project-mutation-helpers.js';

const PIN_MUTATION_KEY = ['projects', 'pin'] as const;
const MEMBER_PROJECTS_PREFIX = ['projects', 'member'] as const;

/** Сортирует строки так, чтобы закреплённые шли сверху по `pinnedAt DESC`, а незакреплённые — по активности. */
function sortItemsWithPins(items: readonly ProjectListItem[]): ProjectListItem[] {
  const pinned = items
    .filter((item) => item.isPinned)
    .sort((a, b) => (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? ''));
  const unpinned = items
    .filter((item) => !item.isPinned)
    .sort(
      (a, b) => (b.activityAt ?? '').localeCompare(a.activityAt ?? '') || b.id.localeCompare(a.id),
    );
  return [...pinned, ...unpinned];
}

/** Пересортировывает уже загруженные страницы журнала с сохранением их размеров. */
function reorderJournalWithPins(data: JournalPages): JournalPages {
  const ordered = sortItemsWithPins(data.pages.flatMap((page) => page.items));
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

/** Применяет изменение пина одной строки в кэше журнала и в плоских списках карточек контрагента/сотрудника. */
function patchProjectPinInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
  isPinned: boolean,
  pinnedAt: string | null,
): void {
  const journals = queryClient.getQueriesData<JournalPages>({ queryKey: JOURNAL_PREFIX });
  for (const [key, data] of journals) {
    if (!data) continue;
    const patched: JournalPages = {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: page.items.map((row) => (row.id === id ? { ...row, isPinned, pinnedAt } : row)),
      })),
    };
    queryClient.setQueryData<JournalPages>(key, reorderJournalWithPins(patched));
  }
  for (const prefix of [counterpartyRelationsKeys.projectsByClientAll(), MEMBER_PROJECTS_PREFIX]) {
    const lists = queryClient.getQueriesData<Paginated<ProjectListItem>>({ queryKey: prefix });
    for (const [key, data] of lists) {
      if (!data) continue;
      queryClient.setQueryData<Paginated<ProjectListItem>>(key, {
        ...data,
        items: sortItemsWithPins(
          data.items.map((row) => (row.id === id ? { ...row, isPinned, pinnedAt } : row)),
        ),
      });
    }
  }
}

/** Считывает предыдущее состояние пина для конкретной строки (точечный откат без потери соседних мутаций). */
function readPreviousPinState(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
): { isPinned: boolean; pinnedAt: string | null } | null {
  const detail = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(id));
  if (detail) {
    return { isPinned: Boolean(detail.isPinned), pinnedAt: detail.pinnedAt ?? null };
  }
  const journals = queryClient.getQueriesData<JournalPages>({ queryKey: JOURNAL_PREFIX });
  for (const [, data] of journals) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find((row) => row.id === id);
      if (found) return { isPinned: Boolean(found.isPinned), pinnedAt: found.pinnedAt ?? null };
    }
  }
  return null;
}

/**
 * Оптимистичное закрепление/открепление проекта вверху журнала («скрепка», I4):
 * - сразу обновляет `isPinned` / `pinnedAt` в карточке, журнале и списках контрагента/сотрудника;
 * - точечный откат только изменённой строки при ошибке (параллельные клики по другим строкам не теряются);
 * - финальная инвалидация запускается только когда завершилась последняя активная мутация пина.
 */
export function useTogglePinProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: PIN_MUTATION_KEY,
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
      api<void>(`/projects/${id}/pin`, { method: pinned ? 'POST' : 'DELETE' }),
    onMutate: async ({ id, pinned }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: JOURNAL_PREFIX }),
        queryClient.cancelQueries({ queryKey: projectsKeys.detail(id) }),
      ]);
      const previousRow = readPreviousPinState(queryClient, id);
      const pinnedAt = pinned ? new Date().toISOString() : null;

      patchProjectPinInCaches(queryClient, id, pinned, pinnedAt);

      const detail = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(id));
      if (detail) {
        queryClient.setQueryData<ProjectDetail>(projectsKeys.detail(id), {
          ...detail,
          isPinned: pinned,
          pinnedAt,
        });
      }

      return { previousRow, id };
    },
    onError: (error, _vars, context) => {
      if (context?.previousRow) {
        patchProjectPinInCaches(
          queryClient,
          context.id,
          context.previousRow.isPinned,
          context.previousRow.pinnedAt,
        );
        const detail = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(context.id));
        if (detail) {
          queryClient.setQueryData<ProjectDetail>(projectsKeys.detail(context.id), {
            ...detail,
            isPinned: context.previousRow.isPinned,
            pinnedAt: context.previousRow.pinnedAt,
          });
        }
      }
      toastApiError(error);
    },
    onSettled: (_data, _error, vars) => {
      void queryClient.invalidateQueries({ queryKey: projectsKeys.detail(vars.id) });
      // Пока летят соседние клики закрепления, не перетираем оптимистичный порядок старым ответом.
      if (queryClient.isMutating({ mutationKey: PIN_MUTATION_KEY }) <= 1) {
        void queryClient.invalidateQueries({ queryKey: JOURNAL_PREFIX });
        void queryClient.invalidateQueries({
          queryKey: counterpartyRelationsKeys.projectsByClientAll(),
        });
        void queryClient.invalidateQueries({ queryKey: MEMBER_PROJECTS_PREFIX });
      }
    },
  });
}
