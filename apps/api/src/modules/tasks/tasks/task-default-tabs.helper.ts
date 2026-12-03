import type { AuthUser, PinnedCardTab } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { filterVisibleDefaultTabs } from '../../../core/lists/card-default-tabs.helper.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { SavedViewReader } from '../../views/ports/saved-view-reader.port.js';
import type { RelationsRepository } from '../activity/relations.repository.js';

/** Зависимости серверного резолва закреплённых вкладок карточки задачи (#637). */
export interface TaskDefaultTabsDeps {
  relations?: RelationsRepository;
  registries?: RegistryReader;
  savedViews?: SavedViewReader;
}

/**
 * Фильтрует закреплённые типом вкладки карточки задачи по правам источников и контексту (#637):
 * - рамки «Этот проект» / «Эта папка» отсекаются, если у задачи нет проекта или папки;
 * - «Чат связанной задачи» показывается только если есть хотя бы одна видимая связанная задача
 *   указанного вида связи (чтение связей выполняется лениво и максимум 1 раз).
 */
export async function resolveTaskDefaultTabs(
  tabs: readonly PinnedCardTab[],
  task: { id: string; projectId: string | null; nodeId: string | null },
  user: AuthUser,
  visibleWhere: Prisma.TaskWhereInput,
  deps: TaskDefaultTabsDeps,
): Promise<PinnedCardTab[]> {
  if (tabs.length === 0) return [];
  let visibleRelationKinds: Set<string> | null = null;
  const loadVisibleRelationKinds = async (): Promise<Set<string>> => {
    if (visibleRelationKinds) return visibleRelationKinds;
    if (!deps.relations) {
      visibleRelationKinds = new Set();
      return visibleRelationKinds;
    }
    const [outgoing, incoming] = await Promise.all([
      deps.relations.listOutgoing(task.id, visibleWhere),
      deps.relations.listIncoming(task.id, visibleWhere),
    ]);
    visibleRelationKinds = new Set([
      ...outgoing.map((rel) => rel.kind),
      ...incoming.map((rel) => rel.kind),
    ]);
    return visibleRelationKinds;
  };
  return filterVisibleDefaultTabs(tabs, 'task', user, {
    context: {
      hasProject: Boolean(task.projectId),
      hasFolder: Boolean(task.nodeId),
    },
    canViewRegistry: deps.registries
      ? (registryId, actor) => deps.registries!.canViewRegistry(registryId, actor)
      : undefined,
    canViewSavedView: deps.savedViews
      ? (viewId, actor) => deps.savedViews!.canView(viewId, actor)
      : undefined,
    hasVisibleRelatedTask: async (kind) => (await loadVisibleRelationKinds()).has(kind),
  });
}
