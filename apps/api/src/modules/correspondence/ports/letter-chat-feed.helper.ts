import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { LetterFeedMeta, LetterStoragePrivacyState } from './letter-chat-reader.port.js';

/** Батчево загружает состояние приватности писем для классификации вложений чата в «Хранилище» (#1709). */
export async function loadLetterPrivacyStates(
  letters: {
    visibilityRows(
      ids: readonly string[],
      tx?: TransactionClient,
    ): Promise<
      Array<{
        id: string;
        confidential: boolean;
        registeredAt: Date | null;
        deletedAt: Date | null;
        projectId: string | null;
      }>
    >;
  },
  ids: readonly string[],
  tx?: TransactionClient,
): Promise<Map<string, LetterStoragePrivacyState>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = tx ? await letters.visibilityRows(unique, tx) : await letters.visibilityRows(unique);
  return new Map(
    rows.map((r) => [
      r.id,
      {
        confidential: r.confidential,
        registeredAt: r.registeredAt,
        deletedAt: r.deletedAt,
        projectId: r.projectId,
      },
    ]),
  );
}

/** Загружает метаданные пачки писем для карточек общей «Ленты» проекта (#456). */
export async function loadLetterFeedMeta(
  client: Pick<TransactionClient, 'letter' | 'workflowStage'>,
  letterIds: readonly string[],
): Promise<LetterFeedMeta[]> {
  const unique = [...new Set(letterIds)];
  if (unique.length === 0) return [];
  const rows = await client.letter.findMany({
    where: { id: { in: unique }, deletedAt: null },
    select: {
      id: true,
      regNumber: true,
      subject: true,
      stageId: true,
      systemState: true,
      confidential: true,
      registeredAt: true,
    },
  });
  const stageIds = [...new Set(rows.map((r) => r.stageId))];
  const stages =
    stageIds.length > 0
      ? await client.workflowStage.findMany({
          where: { id: { in: stageIds } },
          select: { id: true, name: true },
        })
      : [];
  const stageMap = new Map(stages.map((s) => [s.id, s.name]));
  return rows.map((r) => ({
    id: r.id,
    regNumber: r.regNumber,
    subject: r.subject,
    statusName: stageMap.get(r.stageId) ?? null,
    closed: r.systemState === 'closed',
    confidential: r.confidential,
    registered: r.registeredAt !== null,
  }));
}

/**
 * Транзакционное добавление участника проекта наблюдателем (`role: 'observer'`)
 * в открытое зарегистрированное неконфиденциальное письмо под `FOR UPDATE` (#456, #1711).
 */
export async function joinLetterAsObserverTx(
  tx: TransactionClient,
  letterId: string,
  userId: string,
  eventBus?: EventBus,
  expectedProjectId?: string,
  projects?: Pick<ProjectReader, 'visibilityOf' | 'rolesIn'>,
): Promise<'joined' | 'already_member' | 'forbidden'> {
  const [locked] = await tx.$queryRaw<
    {
      reg_number: string | null;
      subject: string | null;
      project_id: string | null;
      confidential: boolean;
      system_state: string;
      registered_at: Date | null;
      deleted_at: Date | null;
      addressee_id: string | null;
      executor_id: string | null;
      resolver_id: string | null;
      created_by: string;
    }[]
  >(Prisma.sql`
    SELECT reg_number, subject, project_id, confidential, system_state, registered_at, deleted_at,
           addressee_id, executor_id, resolver_id, created_by
    FROM letters WHERE id = ${letterId}::uuid FOR UPDATE
  `);
  if (
    !locked ||
    locked.deleted_at !== null ||
    locked.confidential ||
    locked.registered_at === null ||
    locked.system_state === 'closed' ||
    (expectedProjectId !== undefined && locked.project_id !== expectedProjectId)
  ) {
    return 'forbidden';
  }
  // Защита от TOCTOU переноса/смены видимости проекта: под тем же `tx` проверяем секретность и членство.
  if (locked.project_id !== null) {
    if (!projects) return 'forbidden';
    const visibility = await projects.visibilityOf(locked.project_id, tx);
    if (visibility === null) return 'forbidden';
    if (visibility === 'secret') {
      const roles = await projects.rolesIn(userId, [locked.project_id], tx);
      if ((roles[locked.project_id]?.length ?? 0) === 0) return 'forbidden';
    }
  }
  const participants = await tx.letterParticipant.findMany({
    where: { letterId },
    select: { userId: true },
  });
  const existing = participants.some((p) => p.userId === userId);
  if (
    locked.addressee_id === userId ||
    locked.executor_id === userId ||
    locked.resolver_id === userId ||
    locked.created_by === userId ||
    existing
  ) {
    return 'already_member';
  }
  await tx.letterParticipant.upsert({
    where: { letterId_userId_role: { letterId, userId, role: 'observer' } },
    create: { letterId, userId, role: 'observer' },
    update: {},
  });
  if (eventBus) {
    const audience = [
      ...new Set(
        [
          locked.addressee_id,
          locked.executor_id,
          locked.resolver_id,
          locked.created_by,
          ...participants.map((p) => p.userId),
          userId,
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    await eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      {
        letterId,
        added: [userId],
        removed: [],
        role: 'observer' as const,
        regNumber: locked.reg_number,
        subject: locked.subject,
        audience,
      },
      { actorId: userId, aggregateType: 'letter', aggregateId: letterId },
    );
  }
  return 'joined';
}

/** Отфильтровывает из оставшихся писем те, что принадлежат секретным проектам (fail-closed при отсутствии `projects`). */
async function denyByProjectVisibility(
  unique: readonly string[],
  byId: ReadonlyMap<string, { projectId: string | null }>,
  denied: Set<string>,
  projectIds: readonly string[],
  projects?: ProjectReader,
  tx?: TransactionClient,
): Promise<Set<string>> {
  if (projectIds.length === 0) return denied;
  if (!projects) {
    for (const id of unique) {
      if (!denied.has(id) && byId.get(id)?.projectId) denied.add(id);
    }
    return denied;
  }
  const states = await projects.knowledgeStates([...new Set(projectIds)], tx);
  for (const id of unique) {
    const pid = denied.has(id) ? null : (byId.get(id)?.projectId ?? null);
    if (pid && states.get(pid)?.visibility !== 'open') denied.add(id);
  }
  return denied;
}

/** Определяет id конфиденциальных, удалённых, отсутствующих писем или писем секретных проектов (ADR-0050, #1709). */
export async function resolveTextDeniedLetterIds(
  letters: {
    visibilityRows(
      ids: readonly string[],
      tx?: TransactionClient,
    ): Promise<
      Array<{ id: string; confidential: boolean; deletedAt: Date | null; projectId: string | null }>
    >;
  },
  ids: readonly string[],
  projects?: ProjectReader,
  tx?: TransactionClient,
): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const rows = tx ? await letters.visibilityRows(unique, tx) : await letters.visibilityRows(unique);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const denied = new Set<string>();
  const projectIds: string[] = [];
  for (const id of unique) {
    const row = byId.get(id);
    if (!row || row.deletedAt !== null || row.confidential) denied.add(id);
    else if (row.projectId) projectIds.push(row.projectId);
  }
  return denyByProjectVisibility(unique, byId, denied, projectIds, projects, tx);
}

/** Собирает членов беседы письма без дублей: чистые наблюдатели входят с `muted: true` (#463, #440). */
export function buildLetterRosterMembers(
  activeIds: readonly (string | null | undefined)[],
  participants: readonly { userId: string; role: string }[],
): { userId: string; muted: boolean }[] {
  const members = new Map<string, boolean>();
  for (const userId of activeIds) {
    if (userId) members.set(userId, false);
  }
  for (const item of participants) {
    const prev = members.get(item.userId);
    const isObserver = item.role === 'observer';
    if (prev === undefined) members.set(item.userId, isObserver);
    else if (!isObserver) members.set(item.userId, false);
  }
  return [...members].map(([userId, muted]) => ({ userId, muted }));
}

/** Фильтрует состав беседы письма по активным сотрудникам (#1711). */
export async function filterLetterRosterActive(
  roster: { ownerId: string; ownerActive?: boolean; members: { userId: string; muted: boolean }[] },
  userProfiles?: { filterActiveUserIds(ids: readonly string[]): Promise<string[]> },
): Promise<{
  ownerId: string;
  ownerActive?: boolean;
  members: { userId: string; muted: boolean }[];
}> {
  if (!userProfiles) return roster;
  const allIds = [...new Set([roster.ownerId, ...roster.members.map((m) => m.userId)])];
  if (allIds.length === 0) return roster;
  const activeSet = new Set(await userProfiles.filterActiveUserIds(allIds));
  return {
    ownerId: roster.ownerId,
    ownerActive: activeSet.has(roster.ownerId),
    members: roster.members.filter((m) => activeSet.has(m.userId)),
  };
}

/**
 * Определяет письма, недоступные не-участникам в «Ленте» и «Витрине» проекта за один
 * запрос `visibilityRows` (конфиденциальные, незарегистрированные, удалённые и секретные проекты, #1711).
 */
export async function resolveNonPublicLetterIds(
  letters: {
    visibilityRows(
      ids: readonly string[],
      tx?: TransactionClient,
    ): Promise<
      Array<{
        id: string;
        confidential: boolean;
        registeredAt: Date | null;
        deletedAt: Date | null;
        projectId: string | null;
      }>
    >;
  },
  ids: readonly string[],
  projects?: ProjectReader,
  tx?: TransactionClient,
): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const rows = tx ? await letters.visibilityRows(unique, tx) : await letters.visibilityRows(unique);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const denied = new Set<string>();
  const projectIds: string[] = [];
  for (const id of unique) {
    const row = byId.get(id);
    if (!row || row.deletedAt !== null || row.confidential || row.registeredAt === null) {
      denied.add(id);
    } else if (row.projectId) {
      projectIds.push(row.projectId);
    }
  }
  return denyByProjectVisibility(unique, byId, denied, projectIds, projects, tx);
}
