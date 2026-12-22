import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  PROJECT_EVENTS,
  SYSTEM_FIELD_IDS,
} from '@nodus/contracts';

import { CounterpartiesService } from './counterparties/counterparties.service.js';
import { CounterpartiesRepository } from './counterparties/counterparties.repository.js';
import {
  LetterRegisteredUsageHandler,
  LetterUpdatedUsageHandler,
} from './events/letter-usage.handler.js';
import {
  ProjectCreatedUsageHandler,
  ProjectUpdatedUsageHandler,
} from './events/project-usage.handler.js';

function makeEvent<T>(type: string, payload: T) {
  return { id: 'evt-1', type, payload, actorId: 'actor-1', occurredAt: new Date() } as never;
}

describe('CRM & Correspondence usage hardening (W14-07, W14-08, W14-09)', () => {
  it('W14-07: CounterpartiesService.remove блокирует удаление контрагента с черновиками/ссылками писем', async () => {
    const repo = {
      findById: vi.fn().mockResolvedValue({ id: 'cp-1', shortName: 'ООО Тест' }),
      hasUsages: vi.fn().mockResolvedValue(false),
      deleteWithContacts: vi.fn(),
    };
    const letterVisibility = {
      visibleLetterIds: vi.fn(),
      hasCounterpartyReferences: vi.fn().mockResolvedValue(true),
    };
    const logger = { setContext: vi.fn(), error: vi.fn() };
    const service = new CounterpartiesService(
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      logger as never,
      letterVisibility as never,
    );

    await expect(service.remove('cp-1', 'u-1')).rejects.toMatchObject({
      code: ErrorCode.CRM_COUNTERPARTY_IN_USE,
    });
    expect(repo.deleteWithContacts).not.toHaveBeenCalled();
  });

  it('W14-07: usage-хендлеры безопасно пропускают P2003 вместо бесконечных ретраев outbox', async () => {
    const fkError = Object.assign(new Error('FK failed'), { code: 'P2003' });
    const usages = {
      upsertLetter: vi.fn().mockRejectedValue(fkError),
      findLetter: vi.fn().mockResolvedValue(null),
      upsertProject: vi.fn().mockRejectedValue(fkError),
    };

    await expect(
      new LetterRegisteredUsageHandler(usages as never).handle(
        makeEvent(CORRESPONDENCE_EVENTS.LETTER_REGISTERED, {
          letterId: 'l-1',
          counterpartyId: 'cp-gone',
          signerId: null,
        }),
      ),
    ).resolves.toBeUndefined();

    await expect(
      new ProjectCreatedUsageHandler(usages as never).handle(
        makeEvent(PROJECT_EVENTS.CREATED, {
          projectId: 'p-1',
          clientId: 'cp-gone',
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it('W14-08: LetterUpdatedUsageHandler создаёт запись для зарегистрированного исходящего, а ProjectUpdatedUsageHandler читает customFieldChanges', async () => {
    const usages = {
      findLetter: vi.fn().mockResolvedValue(null),
      upsertLetter: vi.fn().mockResolvedValue(undefined),
      upsertProject: vi.fn().mockResolvedValue(undefined),
      deleteProject: vi.fn().mockResolvedValue(undefined),
    };

    await new LetterUpdatedUsageHandler(usages as never).handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'l-reg',
        changes: [{ field: 'counterpartyId', from: null, to: 'cp-1' }],
        counterpartyId: 'cp-1',
        signerId: null,
        registered: true,
      }),
    );
    expect(usages.upsertLetter).toHaveBeenCalledWith({
      sourceId: 'l-reg',
      counterpartyId: 'cp-1',
      contactId: null,
    });

    await new ProjectUpdatedUsageHandler(usages as never).handle(
      makeEvent(PROJECT_EVENTS.UPDATED, {
        projectId: 'p-wf',
        fields: [`cf.${SYSTEM_FIELD_IDS.projectClient}`],
        customFieldChanges: [{ fieldId: SYSTEM_FIELD_IDS.projectClient, from: null, to: 'cp-2' }],
      }),
    );
    expect(usages.upsertProject).toHaveBeenCalledWith({
      sourceId: 'p-wf',
      counterpartyId: 'cp-2',
    });
  });

  it('W14-09: CounterpartiesRepository.findSimilar использует COALESCE и прямой индексный запрос при пустом name', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repo = new CounterpartiesRepository({ $queryRaw: queryRaw } as never);

    await repo.findSimilar({ unp: '190000001', name: '', threshold: 0.3, limit: 5 });
    const sqlUnpOnly = String(queryRaw.mock.calls[0]?.[0]?.sql ?? '');
    expect(sqlUnpOnly).toContain('WHERE unp =');
    expect(sqlUnpOnly).not.toContain('word_similarity');

    await repo.findSimilar({ unp: null, name: 'пассат', threshold: 0.3, limit: 5 });
    const sqlByName = String(queryRaw.mock.calls[1]?.[0]?.sql ?? '');
    expect(sqlByName).toContain('COALESCE(');
  });
});
