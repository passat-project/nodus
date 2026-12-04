import { CORRESPONDENCE_EVENTS, OUTGOING_FIELD_IDS, type AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import type { LetterAudienceService } from '../events/letter-audience.service.js';
import { roundParticipantIdsFromCustomFields } from './letters-outgoing.service.js';
import type { LetterDetailRow, LettersRepository } from './letters.repository.js';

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
