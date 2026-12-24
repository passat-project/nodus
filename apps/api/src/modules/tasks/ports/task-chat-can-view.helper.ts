import { Permission } from '@nodus/contracts';

import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { type ViewerResolver, visibleTasksWhere } from '../access/task-visibility.js';
import { loadSecretProjectIdsFailClosed } from '../attachments/task-attachments-privacy.helper.js';
import type { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Узкий `select` строки задачи для быстрой проверки видимости из чата (#1714). */
export const TASK_CHAT_CAN_VIEW_SELECT = {
  id: true,
  deletedAt: true,
  projectId: true,
  confidential: true,
  systemState: true,
  typeId: true,
  creatorId: true,
  assigneeId: true,
  participants: { select: { userId: true } },
} as const;

/** Узкий срез строки задачи, достаточный для fast-path видимости из чата (#1714). */
export interface TaskChatCanViewRow {
  id: string;
  deletedAt: Date | null;
  projectId: string | null;
  confidential: boolean;
  systemState: string;
  typeId: string;
  creatorId: string;
  assigneeId: string;
  participants: readonly { userId: string }[];
}

/** Актор-пользователь для батчевой проверки видимости задач из чата (#1714). */
export interface TaskChatCanViewActor {
  id: string;
  permissions: readonly string[];
}

/** Минимальные зависимости быстрого вычисления видимости пачки задач для чата (#1714). */
export interface ResolveTaskChatCanViewDeps {
  loadRows?: (taskIds: readonly string[]) => Promise<readonly TaskChatCanViewRow[]>;
  reads: Pick<TasksQueryRepository, 'visibleIds'>;
  viewers: Pick<ViewerResolver, 'resolve'>;
  projects?: Pick<ProjectReader, 'visibilityOf' | 'rolesIn'>;
}

/**
 * Вычисляет множество видимых пользователю задач из пачки `taskIds` без полного
 * скана проектов компании (#1714):
 * - читает одним запросом узкий срез задач по PK через `loadRows`;
 * - для уникальных `projectId` точечно и без 5-сек кэша проверяет `visibilityOf`
 *   и `rolesIn` (0-мс отзыв доступа при исключении из секретного проекта);
 * - учитывает контекст приватности облачного ИИ (`AiPrivacyContext`);
 * - даёт мгновенный fast-path для прямых участников и ранний отказ для
 *   конфиденциальных/секретных задач без вызова `ViewerResolver.resolve`;
 * - для оставшихся не-прямых кандидатов один раз использует обычный кэшированный
 *   `ViewerResolver.resolve(user)` и `reads.visibleIds`.
 */
export async function resolveVisibleTaskIdsForChat(
  deps: ResolveTaskChatCanViewDeps,
  taskIds: readonly string[],
  user: TaskChatCanViewActor,
): Promise<Set<string>> {
  const uniqueIds = [...new Set(taskIds)];
  const visible = new Set<string>();
  if (uniqueIds.length === 0) return visible;

  // Фолбэк для unit-моков без PrismaService: свежий scope проектов (0 мс отзыв).
  if (!deps.loadRows) {
    const viewer = await deps.viewers.resolve(user, { freshProjects: true });
    return new Set(await deps.reads.visibleIds(uniqueIds, visibleTasksWhere(viewer, 'all')));
  }

  // Узкий срез задач по PK без загрузки списков проектов и оргструктуры.
  const rows = await deps.loadRows(uniqueIds);
  const liveRows = rows.filter((row) => row.deletedAt === null);
  if (liveRows.length === 0) return visible;

  const excludeConfidential = AiPrivacyContext.shouldExcludeConfidential();
  const hasViewSecret = user.permissions.includes(Permission.PROJECT_VIEW_SECRET);

  // Точечно и без кэша читаем видимость только затронутых проектов (обычно 0 или 1).
  const projectIds = [
    ...new Set(liveRows.map((row) => row.projectId).filter((id): id is string => id !== null)),
  ];
  const visibilityByProject = new Map<string, 'open' | 'secret' | null>();
  let rolesByProject: Record<string, readonly string[]> = {};

  if (projectIds.length > 0 && deps.projects) {
    const entries = await Promise.all(
      projectIds.map(
        async (projectId) => [projectId, await deps.projects!.visibilityOf(projectId)] as const,
      ),
    );
    for (const [projectId, vis] of entries) {
      visibilityByProject.set(projectId, vis);
    }
    if (!excludeConfidential && !hasViewSecret) {
      const nonOpenProjectIds = projectIds.filter(
        (projectId) => visibilityByProject.get(projectId) !== 'open',
      );
      if (nonOpenProjectIds.length > 0) {
        rolesByProject = await deps.projects.rolesIn(user.id, nonOpenProjectIds);
      }
    }
  }

  // Кандидаты вне прямого участия, требующие полной проверки через `visibleTasksWhere`.
  const remaining: string[] = [];

  for (const row of liveRows) {
    const visibility =
      row.projectId !== null ? (visibilityByProject.get(row.projectId) ?? null) : null;

    // Контекст облачного ИИ: конфиденциальные задачи и не-открытые проекты запрещены всегда.
    if (excludeConfidential) {
      if (row.confidential) continue;
      if (row.projectId !== null && visibility !== 'open') continue;
    }

    const isDirect =
      row.creatorId === user.id ||
      row.assigneeId === user.id ||
      row.participants.some((participant) => participant.userId === user.id);
    const hasProjectRole =
      row.projectId !== null && (rolesByProject[row.projectId]?.length ?? 0) > 0;

    if (isDirect) {
      if (row.projectId === null || visibility === 'open') {
        visible.add(row.id);
        continue;
      }
      // Секретный проект (или fail-closed `visibility === null`): активная задача
      // видна внешнему прямому участнику (#1794), закрытая — только с ролью или view_secret.
      if (
        hasProjectRole ||
        hasViewSecret ||
        (visibility === 'secret' && row.systemState !== 'closed')
      ) {
        visible.add(row.id);
      }
      continue;
    }

    // Не-прямой участник: конфиденциальные задачи и чужие секретные проекты отсекаем сразу.
    if (row.confidential) continue;
    if (row.projectId !== null && visibility !== 'open' && !hasProjectRole && !hasViewSecret) {
      continue;
    }
    remaining.push(row.id);
  }

  if (remaining.length > 0) {
    // Секретные проекты кандидатов уже проверены точечно без кэша, поэтому
    // достаточно одного обычного кэшированного `viewers.resolve(user)`.
    const viewer = await deps.viewers.resolve(user);
    const extraVisible = await deps.reads.visibleIds(remaining, visibleTasksWhere(viewer, 'all'));
    for (const id of extraVisible) {
      visible.add(id);
    }
  }

  return visible;
}

/**
 * Вычисляет id конфиденциальных, удалённых, отсутствующих задач или задач
 * секретных проектов из пачки (fail-closed, ADR-0050, #1251, #1264, #1709).
 */
export async function resolveConfidentialTaskIdsForChat(
  reads: Pick<TasksQueryRepository, 'findConfidentialIds' | 'findNonConfidentialWithProject'>,
  projects: ProjectReader | undefined,
  taskIds: readonly string[],
  tx?: TransactionClient,
): Promise<Set<string>> {
  const unique = [...new Set(taskIds)];
  if (unique.length === 0) return new Set();
  if (typeof reads.findNonConfidentialWithProject !== 'function') {
    return tx ? reads.findConfidentialIds(unique, tx) : reads.findConfidentialIds(unique);
  }
  const nonConf = await reads.findNonConfidentialWithProject(unique, tx);
  const secretProjectIds = await loadSecretProjectIdsFailClosed(
    projects,
    nonConf.map((row) => row.projectId),
    tx,
  );
  const allowedIds = new Set(
    nonConf
      .filter((row) => row.projectId === null || !secretProjectIds.has(row.projectId))
      .map((row) => row.id),
  );
  return new Set(unique.filter((id) => !allowedIds.has(id)));
}
