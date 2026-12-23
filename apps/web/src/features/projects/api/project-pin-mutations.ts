import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Paginated, ProjectDetail, ProjectListItem } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { counterpartyRelationsKeys } from '../../../shared/api/counterparty-relations.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { registerSessionReset } from '../../../shared/session-reset.js';
import { JOURNAL_PREFIX, type JournalPages } from './project-mutation-helpers.js';

const PIN_MUTATION_KEY = ['projects', 'pin'] as const;
const MEMBER_PROJECTS_PREFIX = ['projects', 'member'] as const;

interface PinState {
  isPinned: boolean;
  pinnedAt: string | null;
}

interface PinFlight {
  count: number;
  /** Исходное до серии или последнее подтверждённое сервером состояние пина проекта. */
  baseline: PinState | null;
}

/** Очередь последовательного выполнения запросов пина по каждому `projectId`
 *  (исключает гонки переупорядочивания `POST`/`DELETE` при быстром двойном клике). */
const pinRequestQueues = new Map<string, Promise<unknown>>();
/** Активные серии мутаций по каждому `projectId` с подтверждённым базовым состоянием. */
const pinFlightsByProject = new Map<string, PinFlight>();

// Сбрасываем модульные карты пинов при выходе/смене пользователя (AUD-005),
// чтобы `baseline` и `count` предыдущей сессии никогда не попали к следующему пользователю.
registerSessionReset(() => {
  pinFlightsByProject.clear();
  pinRequestQueues.clear();
});

/** Сериализует мутации одного проекта в порядке кликов и не копит ключи в `Map`. */
function enqueuePinRequest<T>(projectId: string, run: () => Promise<T>): Promise<T> {
  const prev = pinRequestQueues.get(projectId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(run);
  pinRequestQueues.set(projectId, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (pinRequestQueues.get(projectId) === next) pinRequestQueues.delete(projectId);
    });
  return next;
}

/** Определяет, нужно ли сохранять относительный порядок незакреплённых строк для ключа кэша. */
function shouldPreserveUnpinnedOrder(queryKey: readonly unknown[]): boolean {
  if (queryKey[0] === 'projects' && queryKey[1] === 'journal') {
    const params = queryKey[2] as { sortBy?: string; sortDir?: string } | undefined;
    if (!params?.sortBy) return false;
    return params.sortBy !== 'activity' || params.sortDir === 'asc';
  }
  if (queryKey[0] === 'projects' && queryKey[1] === 'member') {
    return queryKey.some((part) => {
      if (typeof part !== 'object' || part === null || !('ext' in part)) return false;
      const ext = (part as { ext?: { sort?: unknown } | string }).ext;
      if (typeof ext === 'string') {
        try {
          const parsed = JSON.parse(ext) as { sort?: unknown };
          return Array.isArray(parsed.sort) && parsed.sort.length > 0;
        } catch {
          return true;
        }
      }
      return Array.isArray(ext?.sort) && ext.sort.length > 0;
    });
  }
  return false;
}

/** Кодовое сравнение ISO-строк по убыванию (не зависит от локали, в т.ч. для микросекунд). */
function compareIsoDesc(a: string, b: string): number {
  if (a === b) return 0;
  return b > a ? 1 : -1;
}

/** Сортирует строки: закреплённые всегда сверху (`pinnedAt DESC`), порядок остальных зависит от оси. */
function sortItemsWithPins(
  items: readonly ProjectListItem[],
  preserveUnpinnedOrder: boolean,
): ProjectListItem[] {
  const pinned = items
    .filter((item) => item.isPinned)
    .sort((a, b) => compareIsoDesc(a.pinnedAt ?? '', b.pinnedAt ?? ''));
  const unpinned = items.filter((item) => !item.isPinned);
  if (!preserveUnpinnedOrder) {
    unpinned.sort(
      (a, b) =>
        compareIsoDesc(a.activityAt ?? '', b.activityAt ?? '') || compareIsoDesc(a.id, b.id),
    );
  }
  return [...pinned, ...unpinned];
}

/** Пересортировывает уже загруженные страницы журнала с сохранением их размеров. */
function reorderJournalWithPins(data: JournalPages, preserveUnpinnedOrder: boolean): JournalPages {
  const ordered = sortItemsWithPins(
    data.pages.flatMap((page) => page.items),
    preserveUnpinnedOrder,
  );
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

/** Применяет изменение пина одной строки в журнале, списках связей и карточке. */
function patchProjectPinInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
  state: PinState,
): void {
  const journals = queryClient.getQueriesData<JournalPages>({ queryKey: JOURNAL_PREFIX });
  for (const [key, data] of journals) {
    if (!data) continue;
    const patched: JournalPages = {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: page.items.map((row) => (row.id === id ? { ...row, ...state } : row)),
      })),
    };
    queryClient.setQueryData<JournalPages>(
      key,
      reorderJournalWithPins(patched, shouldPreserveUnpinnedOrder(key)),
    );
  }
  for (const prefix of [counterpartyRelationsKeys.projectsByClientAll(), MEMBER_PROJECTS_PREFIX]) {
    const lists = queryClient.getQueriesData<Paginated<ProjectListItem>>({ queryKey: prefix });
    for (const [key, data] of lists) {
      if (!data) continue;
      queryClient.setQueryData<Paginated<ProjectListItem>>(key, {
        ...data,
        items: sortItemsWithPins(
          data.items.map((row) => (row.id === id ? { ...row, ...state } : row)),
          shouldPreserveUnpinnedOrder(key),
        ),
      });
    }
  }
  const detail = queryClient.getQueryData<ProjectDetail>(projectsKeys.detail(id));
  if (detail) {
    queryClient.setQueryData<ProjectDetail>(projectsKeys.detail(id), { ...detail, ...state });
  }
}

/** Считывает наиболее свежий снимок пина строки среди всех кэшей проектов (по `dataUpdatedAt`). */
function readPreviousPinState(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
): PinState | null {
  let best: { state: PinState; updatedAt: number } | null = null;
  const consider = (queryKey: readonly unknown[], state: PinState) => {
    const updatedAt = queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
    if (!best || updatedAt > best.updatedAt) {
      best = { state, updatedAt };
    }
  };
  const detailKey = projectsKeys.detail(id);
  const detail = queryClient.getQueryData<ProjectDetail>(detailKey);
  if (detail) {
    consider(detailKey, { isPinned: Boolean(detail.isPinned), pinnedAt: detail.pinnedAt ?? null });
  }
  const journals = queryClient.getQueriesData<JournalPages>({ queryKey: JOURNAL_PREFIX });
  for (const [key, data] of journals) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find((row) => row.id === id);
      if (found) {
        consider(key, { isPinned: Boolean(found.isPinned), pinnedAt: found.pinnedAt ?? null });
        break;
      }
    }
  }
  for (const prefix of [counterpartyRelationsKeys.projectsByClientAll(), MEMBER_PROJECTS_PREFIX]) {
    const lists = queryClient.getQueriesData<Paginated<ProjectListItem>>({ queryKey: prefix });
    for (const [key, data] of lists) {
      const found = data?.items.find((row) => row.id === id);
      if (found) {
        consider(key, { isPinned: Boolean(found.isPinned), pinnedAt: found.pinnedAt ?? null });
      }
    }
  }
  return best ? (best as { state: PinState }).state : null;
}

/**
 * Оптимистичное закрепление/открепление проекта вверху журнала («скрепка», I4):
 * - сериализует клики по одному проекту в FIFO-порядке (`enqueuePinRequest`);
 * - хранит исходное / последнее подтверждённое сервером состояние серии (`pinFlightsByProject`),
 *   чтобы двойные и тройные клики с ошибками не откатывались к «призрачному» оптимистичному пину;
 * - инвалидирует `detail` и списки только когда завершилась последняя активная мутация.
 */
export function useTogglePinProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: PIN_MUTATION_KEY,
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
      enqueuePinRequest(id, () =>
        api<void>(`/projects/${id}/pin`, { method: pinned ? 'POST' : 'DELETE' }),
      ),
    onMutate: async ({ id, pinned }) => {
      const existingFlight = pinFlightsByProject.get(id);
      if (existingFlight) {
        existingFlight.count += 1;
      } else {
        pinFlightsByProject.set(id, { count: 1, baseline: readPreviousPinState(queryClient, id) });
      }
      await Promise.all([
        queryClient.cancelQueries({ queryKey: JOURNAL_PREFIX }),
        queryClient.cancelQueries({ queryKey: counterpartyRelationsKeys.projectsByClientAll() }),
        queryClient.cancelQueries({ queryKey: MEMBER_PROJECTS_PREFIX }),
        queryClient.cancelQueries({ queryKey: projectsKeys.detail(id) }),
      ]);
      const pinnedAt = pinned ? new Date().toISOString() : null;
      patchProjectPinInCaches(queryClient, id, { isPinned: pinned, pinnedAt });
      return { id, pinned, pinnedAt };
    },
    onSuccess: (_data, _vars, context) => {
      const flight = context ? pinFlightsByProject.get(context.id) : undefined;
      if (flight && context) {
        flight.baseline = { isPinned: context.pinned, pinnedAt: context.pinnedAt };
      }
    },
    onError: (error, _vars, context) => {
      toastApiError(error);
      if (!context) return;
      const flight = pinFlightsByProject.get(context.id);
      // Откатываем к подтверждённому baseline только на последней мутации серии:
      // пока в очереди есть более свежие клики, их оптимистичное состояние не перетираем.
      if (flight && flight.count === 1 && flight.baseline) {
        patchProjectPinInCaches(queryClient, context.id, flight.baseline);
      }
    },
    onSettled: (_data, _error, vars) => {
      const flight = pinFlightsByProject.get(vars.id);
      if (!flight || flight.count <= 1) {
        pinFlightsByProject.delete(vars.id);
        void queryClient.invalidateQueries({ queryKey: projectsKeys.detail(vars.id) });
      } else {
        flight.count -= 1;
      }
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
