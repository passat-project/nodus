import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  OUTGOING_FIELD_IDS,
  sameCustomFieldValue,
  type AuthUser,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { TaskOriginReader } from '../../tasks/ports/task-origin-reader.port.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  canRegisterLetters,
  canViewLetter,
  hasConfidentialRegistrarAccess,
} from '../access/letter-access.js';
import { isLetterHiddenBySecretProject } from '../access/letter-secret-project-access.js';
import type { LetterAudienceService } from '../events/letter-audience.service.js';
import type { LetterFieldsValidator } from './letter-fields.validator.js';
import type { LetterFieldsWriter } from './letter-fields.writer.js';
import { roundParticipantIdsFromCustomFields } from './letters-outgoing.service.js';
import type { LettersRepository } from './letters.repository.js';

type LetterDetailRow = NonNullable<Awaited<ReturnType<LettersRepository['findDetailById']>>>;

/**
 * Синхронизирует участников раунда (`role: 'round'`) и открытый коллективный сбор
 * при изменении согласующих или подписантов исходящего письма (#464, BIZ-05).
 * Вынесено из `letters-mutation.service.ts` по правилу I5 (≤ 300 строк).
 */
export async function syncOutgoingRoundParticipants(
  deps: {
    repo: LettersRepository;
    eventBus: EventBus;
    press?: WorkflowPress;
    audience?: LetterAudienceService;
  },
  tx: TransactionClient,
  user: AuthUser,
  letterId: string,
  fresh: LetterDetailRow,
  updatedForRouting: Parameters<LetterAudienceService['routingFor']>[0],
  changedFieldIds: readonly string[],
  nextCustomFields: Record<string, unknown>,
): Promise<void> {
  if (
    fresh.direction !== 'outgoing' ||
    (!changedFieldIds.includes(OUTGOING_FIELD_IDS.approvers) &&
      !changedFieldIds.includes(OUTGOING_FIELD_IDS.signers))
  ) {
    return;
  }
  const diff = await deps.repo.replaceParticipants(
    tx,
    letterId,
    'round',
    roundParticipantIdsFromCustomFields(nextCustomFields),
  );
  if (diff.added.length === 0 && diff.removed.length === 0) return;
  if (deps.press) {
    for (const userId of diff.added) {
      await deps.press.syncAdded(tx, 'letter', letterId, userId);
    }
    if (diff.removed.length > 0) {
      await deps.press.syncRemoved(tx, 'letter', letterId, diff.removed, user);
    }
  }
  const partRouting = deps.audience
    ? await deps.audience.routingFor(updatedForRouting, tx, [...diff.added, ...diff.removed])
    : {};
  await deps.eventBus.emit(
    tx,
    CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
    { letterId, added: diff.added, removed: diff.removed, ...partRouting },
    { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
  );
}

/** Отправляет событие добавления участников письма с безопасной маршрутизацией (I5). */
export async function emitLetterParticipantsAdded(
  deps: { eventBus: EventBus; audience?: LetterAudienceService },
  tx: TransactionClient,
  actorId: string,
  letterId: string,
  fresh: LetterDetailRow | null,
  added: readonly string[],
  extra?: { role?: 'participant' | 'observer'; regNumber?: string | null; subject?: string | null },
): Promise<void> {
  const routing = deps.audience && fresh ? await deps.audience.routingFor(fresh, tx, added) : {};
  await deps.eventBus.emit(
    tx,
    CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
    {
      letterId,
      added,
      removed: [],
      ...(extra ?? {}),
      ...routing,
    },
    { actorId, aggregateType: 'letter', aggregateId: letterId },
  );
}

/**
 * Проверяет перед обновлением письма (I5):
 * 1) принадлежность участников секретному проекту (BIZ-06.1, решение A1);
 * 2) запрет ручной перезаписи формульных ячеек (#660).
 */
export async function assertLetterUpdateGuards(
  deps: { validator: LetterFieldsValidator; fields: LetterFieldsWriter },
  tx: TransactionClient,
  letterId: string,
  fresh: LetterDetailRow,
  data: Record<string, unknown>,
  requestedCustomFields: Record<string, unknown> | undefined,
  freshParticipants: readonly { userId: string }[] = [],
  actor?: { id: string; permissions: readonly string[] },
): Promise<void> {
  const effectiveProjectId =
    data.projectId !== undefined ? (data.projectId as string | null) : fresh.projectId;
  if (effectiveProjectId) {
    const nextCfForCheck = (data.customFields ?? fresh.customFields ?? {}) as Record<
      string,
      unknown
    >;
    const nextAddressee =
      data.addresseeId !== undefined ? (data.addresseeId as string | null) : fresh.addresseeId;
    // Полный круг участников письма, обязанных состоять в секретном проекте.
    await deps.validator.assertSecretProjectMembers?.(
      effectiveProjectId,
      [
        nextAddressee,
        fresh.executorId,
        fresh.resolverId,
        fresh.signedById,
        fresh.direction === 'outgoing' ? fresh.createdBy : null,
        ...freshParticipants.map((participant) => participant.userId),
        ...roundParticipantIdsFromCustomFields(nextCfForCheck),
      ],
      tx,
      actor,
    );
  }
  const requested = requestedCustomFields ?? {};
  const changedKeys =
    Object.keys(requested).length === 0
      ? []
      : Object.keys(requested).filter(
          (fieldId) =>
            !sameCustomFieldValue(
              (fresh.customFields as Record<string, unknown> | null)?.[fieldId],
              requested[fieldId],
            ),
        );
  const locked =
    changedKeys.length > 0
      ? await deps.fields.lockedFieldIds(tx, letterId, changedKeys)
      : new Set<string>();
  if (locked.size > 0) {
    throw new DomainException(
      ErrorCode.FORMULA_CELL_LOCKED,
      'Formula cell value is computed by its formula',
      { fields: [...locked] },
      422,
    );
  }
}

/**
 * Блокирует строку письма под `FOR UPDATE`, перечитывает свежую запись и участников,
 * проверяя отсутствие soft-delete и право просмотра `canViewLetter` (I5).
 */
export async function lockVisibleLetter(
  repo: LettersRepository,
  tx: TransactionClient,
  user: AuthUser,
  id: string,
  projects?: ProjectReader,
): Promise<{
  fresh: LetterDetailRow;
  participants: Awaited<ReturnType<LettersRepository['participants']>>;
  participantIds: Set<string>;
}> {
  await repo.lock(tx, id);
  const fresh = await repo.findDetailById(id, tx);
  if (
    !fresh ||
    fresh.deletedAt !== null ||
    (await isLetterHiddenBySecretProject(user, fresh.projectId, projects, tx))
  ) {
    throw DomainException.notFound('Letter not found');
  }
  const participants = await repo.participants(id, tx);
  const participantIds = new Set(participants.map((participant) => participant.userId));
  if (!canViewLetter(user, fresh, participantIds)) {
    throw DomainException.notFound('Letter not found');
  }
  return { fresh, participants, participantIds };
}

/**
 * Проверяет допустимость снятия грифа конфиденциальности на письме:
 * нельзя снимать на ответе к конфиденциальному письму и вне черновика без права регистрации (I5).
 */
export async function assertConfidentialRemovalAllowed(
  repo: LettersRepository,
  tx: TransactionClient,
  user: AuthUser,
  id: string,
  fresh: LetterDetailRow,
): Promise<void> {
  const isOutgoingDraft =
    fresh.direction === 'outgoing' &&
    fresh.systemState === 'backlog' &&
    fresh.registeredAt === null;
  if (
    !isOutgoingDraft &&
    !(canRegisterLetters(user) && hasConfidentialRegistrarAccess(user, fresh))
  ) {
    throw DomainException.forbidden('Only registrar can remove confidential flag');
  }
  if (fresh.direction === 'outgoing') {
    const replyRef = await repo.replyTo(id, tx);
    if (replyRef) {
      const parent = await repo.findDetailById(replyRef.id, tx);
      if (parent?.confidential) {
        throw DomainException.forbidden(
          'Cannot remove confidential flag from reply to confidential letter',
        );
      }
    }
  }
}

/** Проверяет членство сотрудника в секретном проекте письма при join без раскрытия факта секретности. */
export async function assertJoinableSecretProject(
  validator: LetterFieldsValidator,
  projectId: string | null,
  userId: string,
  tx: TransactionClient,
): Promise<void> {
  if (!projectId || !validator.assertSecretProjectMembers) return;
  try {
    await validator.assertSecretProjectMembers(projectId, [userId], tx);
  } catch (error) {
    if (error instanceof DomainException) {
      throw DomainException.notFound('Letter is not joinable');
    }
    throw error;
  }
}

/** Проверяет, что проект письма не заблокирован созданными из него поручениями. */
export async function assertProjectChangeAllowed(
  origins: TaskOriginReader | undefined,
  id: string,
  currentProjectId: string | null,
  nextProjectId: string | null | undefined,
  tx: TransactionClient,
): Promise<void> {
  if (nextProjectId === undefined || nextProjectId === currentProjectId || !origins) return;
  const assignments = await origins.countCreatedFrom({ kind: 'letter', id }, tx);
  if (assignments > 0) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Letter project is locked: assignments exist',
      { field: 'project' },
    );
  }
}

/**
 * Вычисляет итоговый гриф `confidential` при PATCH письма с учётом закрытого проекта (#2038):
 * привязка к закрытому проекту автоматически включает `confidential: true` и запрещает снятие.
 */
export async function resolveLetterUpdateConfidential(
  deps: { repo: LettersRepository; validator: LetterFieldsValidator },
  tx: TransactionClient,
  user: AuthUser,
  id: string,
  fresh: LetterDetailRow,
  effectiveProjectId: string | null,
  requestedConfidential: boolean | undefined,
): Promise<{ effectiveConfidential: boolean; confidentialChanged: boolean }> {
  const inSecretProject =
    effectiveProjectId && typeof deps.validator.isSecretProject === 'function'
      ? await deps.validator.isSecretProject(effectiveProjectId, tx)
      : false;
  if (inSecretProject && requestedConfidential === false) {
    throw DomainException.forbidden(
      'Cannot remove confidential flag from letter in secret project',
    );
  }
  const effectiveConfidential = inSecretProject
    ? true
    : (requestedConfidential ?? fresh.confidential);
  const confidentialChanged = effectiveConfidential !== fresh.confidential;
  if (confidentialChanged && effectiveConfidential === false) {
    await assertConfidentialRemovalAllowed(deps.repo, tx, user, id, fresh);
  }
  return { effectiveConfidential, confidentialChanged };
}
