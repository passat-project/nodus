import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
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
 * в открытое зарегистрированное неконфиденциальное письмо под `FOR UPDATE` (#456).
 */
export async function joinLetterAsObserverTx(
  tx: TransactionClient,
  letterId: string,
  userId: string,
  eventBus?: EventBus,
): Promise<'joined' | 'already_member' | 'forbidden'> {
  const [locked] = await tx.$queryRaw<
    {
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
    SELECT confidential, system_state, registered_at, deleted_at,
           addressee_id, executor_id, resolver_id, created_by
    FROM letters WHERE id = ${letterId}::uuid FOR UPDATE
  `);
  if (
    !locked ||
    locked.deleted_at !== null ||
    locked.confidential ||
    locked.registered_at === null ||
    locked.system_state === 'closed'
  ) {
    return 'forbidden';
  }
  const existing = await tx.letterParticipant.findFirst({
    where: { letterId, userId },
    select: { userId: true },
  });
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
    await eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      { letterId, addedUserIds: [userId], removedUserIds: [] },
      { actorId: userId, aggregateType: 'letter', aggregateId: letterId },
    );
  }
  return 'joined';
}
