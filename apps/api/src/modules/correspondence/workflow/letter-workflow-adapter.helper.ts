import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { WorkflowEntityStage } from '../../../core/ports/workflow-entity.port.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import type { LetterAudienceService } from '../events/letter-audience.service.js';
import type { LettersRepository } from '../letters/letters.repository.js';
import type { LetterStageMover } from './letter-stage.mover.js';

const MIGRATION_BATCH = 100;

/** Перенос писем архивированной стадии пачками с блокировкой каждой строки (DATA-08, #1151). */
export async function migrateLetterStage(
  deps: {
    txRunner: TransactionRunner;
    letters: LettersRepository;
    mover: LetterStageMover;
    press: WorkflowPress;
  },
  fromStageId: string,
  toStage: WorkflowEntityStage,
): Promise<number> {
  let moved = 0;
  let afterId: string | null = null;
  for (;;) {
    const batch = await deps.letters.byStagePage(fromStageId, afterId, MIGRATION_BATCH);
    if (batch.length === 0) return moved;
    for (const row of batch) {
      const movedRow = await deps.txRunner.run(async (tx) => {
        await deps.letters.lock(tx, row.id);
        const letter = await deps.letters.findDetailById(row.id, tx);
        if (!letter || letter.deletedAt != null || letter.stageId !== fromStageId) return false;
        await deps.mover.apply(tx, letter, toStage, null, {
          transitionId: null,
          cause: 'workflow_migration',
          transitionName: 'Перенос статуса',
        });
        await deps.press.ensureForStage(tx, 'letter', letter.id);
        return true;
      });
      if (movedRow) moved += 1;
    }
    afterId = batch[batch.length - 1]!.id;
    if (batch.length < MIGRATION_BATCH) return moved;
  }
}

/** Присвоение автономеров в кастомные поля письма в транзакции перехода (#630). */
export async function applyLetterNumbers(
  deps: {
    letters: LettersRepository;
    events: EventBus;
    audience?: LetterAudienceService;
  },
  tx: TransactionClient,
  letterId: string,
  actorId: string,
  numbers: Readonly<Record<string, string>>,
): Promise<void> {
  const letter = await deps.letters.findDetailById(letterId, tx);
  if (!letter || letter.deletedAt != null) return;
  const next = { ...((letter.customFields ?? {}) as Record<string, unknown>), ...numbers };
  await deps.letters.update(tx, letterId, { customFields: next as never });
  const changes = Object.entries(numbers).map(([fieldId, display]) => ({
    field: `cf.${fieldId}`,
    from: null,
    to: display,
  }));
  const routing = deps.audience ? await deps.audience.routingFor(letter, tx) : {};
  await deps.events.emit(
    tx,
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    { letterId, changes, ...routing },
    { actorId, aggregateType: 'letter', aggregateId: letterId },
  );
}
