import { CORRESPONDENCE_EVENTS, type LetterRelationKind } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type {
  LetterAudienceService,
  LetterEventRouting,
} from '../events/letter-audience.service.js';
import type { LettersRepository } from './letters.repository.js';

/**
 * Ограничивает маршрутизацию зеркального WS-события второй стороны видимостью
 * исходного письма (#1454): конфиденциальное письмо и черновик исходящего
 * не шлют broadcast в PRESENCE_ROOM, даже если вторая сторона открыта всем.
 */
export function scopeCounterpartRouting(
  sourceRouting: LetterEventRouting,
  otherRouting: LetterEventRouting,
): LetterEventRouting | null {
  if (sourceRouting.realtimeBroadcast) return otherRouting;
  const sourceIds = sourceRouting.audience ?? [];
  if (sourceIds.length === 0) return null;
  if (otherRouting.realtimeBroadcast) return { audience: [...sourceIds] };
  const otherSet = new Set(otherRouting.audience ?? []);
  const intersection = sourceIds.filter((id) => otherSet.has(id));
  return intersection.length > 0 ? { audience: intersection } : null;
}

/** Публикует события изменения связи для исходного письма и затронутых смежных писем. */
export async function emitLetterRelationEvents(
  deps: {
    repo: LettersRepository;
    eventBus: EventBus;
    audience?: LetterAudienceService;
  },
  tx: TransactionClient,
  args: {
    actorId: string;
    letterId: string;
    relatedLetterId: string;
    kind: LetterRelationKind;
    action: 'linked' | 'replaced' | 'unlinked';
    routing: LetterEventRouting;
    counterparts: readonly { id: string; action: 'linked' | 'replaced' | 'unlinked' }[];
  },
): Promise<void> {
  await deps.eventBus.emit(
    tx,
    CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
    {
      letterId: args.letterId,
      relatedLetterId: args.relatedLetterId,
      kind: args.kind,
      action: args.action,
      ...args.routing,
    },
    { actorId: args.actorId, aggregateType: 'letter', aggregateId: args.letterId },
  );
  for (const item of args.counterparts) {
    const other = await deps.repo.findDetailById(item.id, tx);
    if (!other || other.deletedAt !== null) continue;
    const otherRouting = deps.audience
      ? scopeCounterpartRouting(args.routing, await deps.audience.routingFor(other, tx))
      : {};
    if (!otherRouting) continue;
    await deps.eventBus.emit(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
      {
        letterId: item.id,
        relatedLetterId: args.letterId,
        kind: args.kind,
        action: item.action,
        counterpart: true,
        ...otherRouting,
      },
      { actorId: args.actorId, aggregateType: 'letter', aggregateId: item.id },
    );
  }
}
