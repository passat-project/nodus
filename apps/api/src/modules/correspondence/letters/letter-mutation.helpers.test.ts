import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, ErrorCode, OUTGOING_FIELD_IDS } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  assertConfidentialRemovalAllowed,
  assertJoinableSecretProject,
  assertLetterUpdateGuards,
  assertProjectChangeAllowed,
  emitLetterParticipantsAdded,
  syncOutgoingRoundParticipants,
} from './letter-mutation.helpers.js';

/**
 * Юнит-тесты хелперов мутации письма: синхронизация участников раунда (BIZ-05),
 * строгая проверка секретного проекта (BIZ-06.1) и блокировка формульных ячеек (#660).
 */
describe('letter-mutation.helpers (BIZ-05, BIZ-06.1)', () => {
  it('syncOutgoingRoundParticipants синхронизирует press и шлёт событие с маршрутизацией', async () => {
    const repo = {
      replaceParticipants: vi.fn(async () => ({ added: ['u2'], removed: ['u3'] })),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const press = {
      syncAdded: vi.fn(async () => undefined),
      syncRemoved: vi.fn(async () => undefined),
    };
    const audience = {
      routingFor: vi.fn(async () => ({ audience: ['u1', 'u2', 'u3'] })),
    };

    await syncOutgoingRoundParticipants(
      {
        repo: repo as never,
        eventBus: eventBus as never,
        press: press as never,
        audience: audience as never,
      },
      {} as never,
      { id: 'u1', permissions: [] } as never,
      'l-1',
      { direction: 'outgoing' } as never,
      {} as never,
      [OUTGOING_FIELD_IDS.approvers],
      { [OUTGOING_FIELD_IDS.approvers]: ['u2'] },
    );

    expect(press.syncAdded).toHaveBeenCalledWith({}, 'letter', 'l-1', 'u2');
    expect(press.syncRemoved).toHaveBeenCalledWith({}, 'letter', 'l-1', ['u3'], expect.anything());
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      expect.objectContaining({
        letterId: 'l-1',
        added: ['u2'],
        removed: ['u3'],
        audience: ['u1', 'u2', 'u3'],
      }),
      { actorId: 'u1', aggregateType: 'letter', aggregateId: 'l-1' },
    );
  });

  it('emitLetterParticipantsAdded добавляет безопасную маршрутизацию audience', async () => {
    const eventBus = { emit: vi.fn(async () => undefined) };
    const audience = { routingFor: vi.fn(async () => ({ audience: ['u1', 'u2'] })) };
    await emitLetterParticipantsAdded(
      { eventBus: eventBus as never, audience: audience as never },
      {} as never,
      'u1',
      'l-1',
      { id: 'l-1' } as never,
      ['u2'],
      { role: 'observer' },
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      expect.objectContaining({ role: 'observer', audience: ['u1', 'u2'] }),
      { actorId: 'u1', aggregateType: 'letter', aggregateId: 'l-1' },
    );
  });

  it('assertLetterUpdateGuards проверяет секретный проект и блокирует ручную правку формульного поля', async () => {
    const validator = { assertSecretProjectMembers: vi.fn(async () => undefined) };
    const fields = { lockedFieldIds: vi.fn(async () => new Set(['f-locked'])) };

    await expect(
      assertLetterUpdateGuards(
        { validator: validator as never, fields: fields as never },
        {} as never,
        'l-1',
        {
          projectId: 'p-sec',
          addresseeId: 'u-addr',
          executorId: 'u-exec',
          resolverId: 'u-res',
          customFields: { 'f-locked': 'old' },
        } as never,
        {},
        { 'f-locked': 'new' },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORMULA_CELL_LOCKED });
    expect(validator.assertSecretProjectMembers).toHaveBeenCalledTimes(1);
  });

  it('assertJoinableSecretProject маскирует отказ секретного проекта в 404 (W2-03)', async () => {
    const validator = {
      assertSecretProjectMembers: vi.fn(async () => {
        throw DomainException.forbidden('not a member');
      }),
    };
    await expect(
      assertJoinableSecretProject(validator as never, 'p-sec', 'u-out', {} as never),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('assertProjectChangeAllowed блокирует смену проекта при наличии поручений (W2-03)', async () => {
    const origins = { countCreatedFrom: vi.fn(async () => 2) };
    await expect(
      assertProjectChangeAllowed(origins as never, 'l-1', 'p-old', 'p-new', {} as never),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    // Если проект не меняется — проверка не мешает.
    await expect(
      assertProjectChangeAllowed(origins as never, 'l-1', 'p-old', 'p-old', {} as never),
    ).resolves.toBeUndefined();
  });

  it('assertConfidentialRemovalAllowed запрещает снятие грифа с ответа на конфиденциальное письмо', async () => {
    const repo = {
      replyTo: vi.fn(async () => ({ id: 'l-parent' })),
      findDetailById: vi.fn(async () => ({ id: 'l-parent', confidential: true })),
    };
    await expect(
      assertConfidentialRemovalAllowed(
        repo as never,
        {} as never,
        { id: 'u-1', permissions: [] } as never,
        'l-child',
        { direction: 'outgoing', systemState: 'backlog', registeredAt: null } as never,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });
});
