import { fieldLocksOf, lockActorOf, lockDenialOf, TASK_EVENTS } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';

/**
 * Атомарно подключает участника проекта наблюдателем к открытой неконфиденциальной
 * задаче под каноническим порядком блокировок `project → task` (`FOR UPDATE`),
 * перепроверяя проект, его секретность, не-наблюдательскую роль в секретном проекте,
 * замки поля `observers` и `readOnlyFields` стадии, и публикует `task.participants_changed` (#456, #1711, W3-06).
 */
export async function joinTaskAsObserverTx(
  tx: TransactionClient,
  eventBus: EventBus | undefined,
  taskId: string,
  actorOrId: string | { id: string; permissions: readonly string[] },
  restrictedTypeIds: ReadonlySet<string>,
  expectedProjectId?: string,
  projects?: ProjectReader,
  catalog?: Pick<ProcessCatalogReader, 'stagesByIds'>,
): Promise<'joined' | 'already_member' | 'forbidden'> {
  const actor =
    typeof actorOrId === 'string'
      ? { id: actorOrId, permissions: [] as readonly string[] }
      : actorOrId;
  const actorId = actor.id;

  // Канонический порядок блокировок `project → task` (W3-06): лочим проект ДО `FOR UPDATE` задачи.
  let lockedProjectId: string | null = expectedProjectId ?? null;
  if (
    lockedProjectId === null &&
    projects &&
    typeof projects.lockProject === 'function' &&
    typeof tx.task?.findUnique === 'function'
  ) {
    const pre = await tx.task.findUnique({
      where: { id: taskId },
      select: { projectId: true },
    });
    lockedProjectId = pre?.projectId ?? null;
  }
  if (lockedProjectId && projects && typeof projects.lockProject === 'function') {
    await projects.lockProject(tx, lockedProjectId);
  }

  const [locked] = await tx.$queryRaw<
    {
      number: number;
      title: string;
      project_id: string | null;
      type_id: string;
      stage_id: string;
      creator_id: string;
      assignee_id: string;
      confidential: boolean;
      system_state: string;
      deleted_at: Date | null;
      field_locks: unknown;
    }[]
  >(Prisma.sql`
    SELECT number, title, project_id, type_id, stage_id, creator_id, assignee_id,
           confidential, system_state, deleted_at, field_locks
    FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE
  `);
  if (
    !locked ||
    locked.deleted_at !== null ||
    locked.confidential ||
    restrictedTypeIds.has(locked.type_id) ||
    (expectedProjectId !== undefined && locked.project_id !== expectedProjectId) ||
    (locked.project_id !== null &&
      lockedProjectId !== null &&
      locked.project_id !== lockedProjectId)
  ) {
    return 'forbidden';
  }
  // Защита от TOCTOU переноса/смены видимости проекта: под тем же `tx` проверяем секретность и членство.
  if (locked.project_id !== null) {
    if (!projects) return 'forbidden';
    const visibility = await projects.visibilityOf(locked.project_id, tx);
    if (visibility === null) return 'forbidden';
    if (visibility === 'secret') {
      const roles = await projects.rolesIn(actorId, [locked.project_id], tx);
      const memberRoles = roles[locked.project_id] ?? [];
      // Наблюдатель секретного проекта (read-only) не может вступать в задачи как участник (W3-06).
      if (!memberRoles.some((role) => role !== 'observer')) return 'forbidden';
    }
  }
  const participants = await tx.taskParticipant.findMany({
    where: { taskId },
    select: { userId: true },
  });
  const existing = participants.some((p) => p.userId === actorId);
  if (locked.creator_id === actorId || locked.assignee_id === actorId || existing) {
    return 'already_member';
  }
  if (locked.system_state === 'closed') return 'forbidden';
  // Проверяем замок поля `observers` и `readOnlyFields` текущей стадии (W3-06).
  const locks = fieldLocksOf(locked.field_locks);
  if (locks.observers !== undefined) {
    const denial = lockDenialOf(locks, ['observers'], lockActorOf(actor, locked.creator_id));
    if (denial) return 'forbidden';
  }
  if (catalog && typeof catalog.stagesByIds === 'function') {
    const [stage] = await catalog.stagesByIds([locked.stage_id], tx);
    if (stage?.readOnlyFields?.includes('observers')) return 'forbidden';
  }
  await tx.taskParticipant.upsert({
    where: { taskId_userId: { taskId, userId: actorId } },
    create: { taskId, userId: actorId, role: 'observer', muted: false },
    update: {},
  });
  if (eventBus) {
    const rawAudience = [
      ...new Set([
        locked.creator_id,
        locked.assignee_id,
        ...participants.map((p) => p.userId),
        actorId,
      ]),
    ];
    const audience = await filterActiveTaskAudience(
      projects,
      {
        projectId: locked.project_id,
        systemState: locked.system_state,
        creatorId: locked.creator_id,
        assigneeId: locked.assignee_id,
        participants: [...participants, { userId: actorId }],
      },
      rawAudience,
      tx,
    );
    await eventBus.emit(
      tx,
      TASK_EVENTS.PARTICIPANTS_CHANGED,
      {
        taskId,
        number: locked.number,
        title: locked.title,
        projectId: locked.project_id,
        audience,
        added: [{ userId: actorId, role: 'observer' as const }],
        removed: [],
      },
      { actorId, aggregateType: 'task', aggregateId: taskId },
    );
  }
  return 'joined';
}

/**
 * Превентивная проверка права вступить наблюдателем в открытую неконфиденциальную
 * задачу (`canJoin` для тихого чата и «Ленты», #1961): совпадает с гейтами
 * `joinTaskAsObserverTx` (закрытость, конфиденциальность, `restricted`-тип,
 * секретный проект без рабочей роли, замок `fieldLocks.observers`, `readOnlyFields` стадии).
 */
export async function canJoinTaskAsObserver(
  prisma: {
    task: {
      findUnique: (args: {
        where: { id: string };
        select: {
          projectId: true;
          typeId: true;
          stageId: true;
          creatorId: true;
          confidential: true;
          systemState: true;
          deletedAt: true;
          fieldLocks: true;
        };
      }) => Promise<{
        projectId: string | null;
        typeId: string;
        stageId: string;
        creatorId: string;
        confidential: boolean;
        systemState: string;
        deletedAt: Date | null;
        fieldLocks: unknown;
      } | null>;
    };
  },
  taskId: string,
  actor: { id: string; permissions: readonly string[] },
  restrictedTypeIds: ReadonlySet<string>,
  expectedProjectId?: string,
  projects?: ProjectReader,
  catalog?: Pick<ProcessCatalogReader, 'stagesByIds'>,
): Promise<boolean> {
  const row = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      projectId: true,
      typeId: true,
      stageId: true,
      creatorId: true,
      confidential: true,
      systemState: true,
      deletedAt: true,
      fieldLocks: true,
    },
  });
  if (
    !row ||
    row.deletedAt !== null ||
    row.confidential ||
    row.systemState === 'closed' ||
    restrictedTypeIds.has(row.typeId) ||
    (expectedProjectId !== undefined && row.projectId !== expectedProjectId)
  ) {
    return false;
  }
  if (row.projectId !== null) {
    if (!projects) return false;
    const visibility = await projects.visibilityOf(row.projectId);
    if (visibility === null) return false;
    if (visibility === 'secret') {
      const roles = await projects.rolesIn(actor.id, [row.projectId]);
      const memberRoles = roles[row.projectId] ?? [];
      if (!memberRoles.some((role) => role !== 'observer')) return false;
    }
  }
  const locks = fieldLocksOf(row.fieldLocks);
  if (locks.observers !== undefined) {
    const denial = lockDenialOf(locks, ['observers'], lockActorOf(actor, row.creatorId));
    if (denial) return false;
  }
  if (catalog && typeof catalog.stagesByIds === 'function') {
    const [stage] = await catalog.stagesByIds([row.stageId]);
    if (stage?.readOnlyFields?.includes('observers')) return false;
  }
  return true;
}
