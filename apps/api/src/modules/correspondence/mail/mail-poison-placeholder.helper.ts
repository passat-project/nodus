import { randomUUID } from 'node:crypto';

import { CORRESPONDENCE_EVENTS, RECEIPT_METHOD_CODES, SystemDictionary } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { LetterAudienceService } from '../events/letter-audience.service.js';
import type { LettersRepository } from '../letters/letters.repository.js';

/** Создаёт письмо-заглушку с флагом `mailParseIssue` для проблемного UID,
 *  чтобы канцелярия видела факт поступления письма и не было тихой потери. */
export async function createPoisonLetterPlaceholder(
  deps: {
    repo: LettersRepository;
    txRunner: TransactionRunner;
    eventBus: EventBus;
    catalog: ProcessCatalogReader;
    dictionaries: DictionaryReader;
    audience?: LetterAudienceService;
    systemUserId: string;
  },
  uid: bigint,
  onLastUid: (tx: TransactionClient, uid: bigint) => Promise<void>,
): Promise<void> {
  const type = await deps.catalog.resolveTypeByCode('letter-incoming', { category: 'letter' });
  const stages = type ? await deps.catalog.liveStages(type.workflowId) : [];
  const initial = stages.find((stage) => stage.isInitial);
  const receipt = await deps.dictionaries.activeItemByCode(
    SystemDictionary.RECEIPT_METHOD,
    RECEIPT_METHOD_CODES.email,
  );
  await deps.txRunner.run(async (tx) => {
    if (type && initial) {
      const letterId = randomUUID();
      const subject = `Не удалось загрузить письмо (UID ${uid.toString()})`;
      await deps.repo.create(tx, {
        id: letterId,
        typeId: type.id,
        workflowId: type.workflowId,
        stageId: initial.id,
        systemState: initial.systemState,
        direction: 'incoming',
        source: 'mail',
        createdBy: deps.systemUserId,
        receivedAt: new Date(),
        subject,
        receiptMethodId: receipt?.id ?? null,
        mailParseIssue: true,
        mailStorageIncomplete: true,
      });
      const routing = deps.audience ? await deps.audience.registrarsRouting(tx) : {};
      await deps.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
        {
          letterId,
          typeId: type.id,
          direction: 'incoming',
          source: 'mail',
          subject,
          fileIds: [],
          ...routing,
        },
        { actorId: deps.systemUserId, aggregateType: 'letter', aggregateId: letterId },
      );
    }
    await onLastUid(tx, uid);
  });
}
