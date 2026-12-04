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
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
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
    await deps.validator.assertSecretProjectMembers?.(
      effectiveProjectId,
      [
        nextAddressee,
        fresh.executorId,
        fresh.resolverId,
        ...roundParticipantIdsFromCustomFields(nextCfForCheck),
      ],
      tx,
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
