import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  OUTGOING_FIELD_IDS,
  type AuthUser,
} from '@nodus/contracts';

import {
  LettersOutgoingService,
  roundParticipantIdsFromCustomFields,
} from './letters-outgoing.service.js';

const USER: AuthUser = {
  id: 'u-author',
  email: 'author@nodus.by',
  displayName: 'Автор',
  permissions: [],
};

/** Создаёт экземпляр `LettersOutgoingService` со всеми замоканными зависимостями. */
function makeService() {
  const repo = {
    create: vi.fn(),
    findDetailById: vi.fn(),
    participants: vi.fn().mockResolvedValue([]),
    replaceParticipants: vi.fn(),
  };
  const relations = { linkRelation: vi.fn() };
  const query = { detail: vi.fn().mockResolvedValue({ id: 'l-created' }) };
  const validator = { assertProjectAllowsType: vi.fn() };
  const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn() };
  const catalog = {
    resolveTypeByCode: vi.fn().mockResolvedValue({ id: 't-out' }),
    resolveType: vi.fn().mockResolvedValue({
      id: 't-out',
      workflowId: 'wf-out',
      direction: 'outgoing',
      creationForm: null,
    }),
    liveStages: vi
      .fn()
      .mockResolvedValue([
        { id: 'st-draft', code: 'draft', systemState: 'backlog', outcome: null, isInitial: true },
      ]),
  };
  const counterparties = {
    activeRef: vi.fn().mockResolvedValue({ id: 'cp-1', name: 'ООО Заказчик' }),
    activeContact: vi.fn().mockResolvedValue({ id: 'ct-1', fullName: 'Иван' }),
  };
  const projects = {
    assertProjectAttachable: vi.fn(),
    assertTaskProjectVisible: vi.fn(),
    refsFor: vi
      .fn()
      .mockImplementation((_user, ids: string[]) =>
        Promise.resolve(ids.map((id) => ({ id, name: 'Проект' }))),
      ),
  };
  const customFields = {
    prepareCreate: vi.fn().mockImplementation(({ input }) => Promise.resolve(input)),
  };

  const service = new LettersOutgoingService(
    repo as never,
    relations as never,
    query as never,
    validator as never,
    txRunner as never,
    eventBus as never,
    catalog as never,
    counterparties as never,
    projects as never,
    customFields as never,
  );

  return {
    service,
    repo,
    relations,
    query,
    validator,
    eventBus,
    catalog,
    counterparties,
    projects,
    customFields,
  };
}

describe('LettersOutgoingService (#464)', () => {
  it('roundParticipantIdsFromCustomFields дедуплицирует согласующих и подписантов', () => {
    expect(
      roundParticipantIdsFromCustomFields({
        [OUTGOING_FIELD_IDS.approvers]: ['u-1', 'u-2'],
        [OUTGOING_FIELD_IDS.signers]: ['u-2', 'u-3'],
      }),
    ).toEqual(['u-1', 'u-2', 'u-3']);
    expect(roundParticipantIdsFromCustomFields(null)).toEqual([]);
  });

  it('создаёт ответ на зарегистрированное конфиденциальное входящее, наследуя поля и связь reply_to', async () => {
    const s = makeService();
    s.repo.findDetailById.mockResolvedValue({
      id: 'in-1',
      direction: 'incoming',
      deletedAt: null,
      registeredAt: new Date('2026-12-01'),
      confidential: true,
      createdBy: 'u-other',
      addresseeId: 'u-author',
      registrarId: 'u-reg',
      counterpartyId: 'cp-1',
      signerId: 'ct-1',
      projectId: 'pr-1',
      theirNumber: '15/А',
      theirDate: new Date('2026-11-30'),
      regNumber: 'Вх-2026/1',
      regDate: new Date('2026-12-01'),
      subject: 'Вопрос по проекту',
      systemState: 'active',
    });

    await s.service.create(USER, {
      replyToLetterId: 'in-1',
      confidential: false,
      customFields: { [OUTGOING_FIELD_IDS.signers]: ['u-dir'] },
    });

    expect(s.repo.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        direction: 'outgoing',
        counterpartyId: 'cp-1',
        signerId: 'ct-1',
        projectId: 'pr-1',
        confidential: true,
        subject: 'На № 15/А от 2026-11-30. Вопрос по проекту',
      }),
    );
    expect(s.relations.linkRelation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ relatedLetterId: 'in-1', kind: 'reply_to' }),
    );
    expect(s.repo.replaceParticipants).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      'round',
      ['u-dir'],
    );
    expect(s.eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
      expect.objectContaining({ direction: 'outgoing', source: 'manual' }),
      expect.anything(),
    );
  });

  it('отклоняет ответ на незарегистрированное входящее с LETTER_RELATION_INVALID', async () => {
    const s = makeService();
    s.repo.findDetailById.mockResolvedValue({
      id: 'in-unreg',
      direction: 'incoming',
      deletedAt: null,
      registeredAt: null,
      confidential: false,
      createdBy: 'u-reg',
      addresseeId: null,
      registrarId: null,
      systemState: 'backlog',
    });
    const registrar: AuthUser = { ...USER, permissions: ['correspondence.register'] };

    await expect(
      s.service.create(registrar, { replyToLetterId: 'in-unreg' }),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_RELATION_INVALID });
  });

  it('отклоняет не-исходящий тип процесса и контакт чужого корреспондента', async () => {
    const s = makeService();
    s.catalog.resolveType.mockResolvedValueOnce({
      id: 't-in',
      workflowId: 'wf-in',
      direction: 'incoming',
      creationForm: null,
    });
    await expect(s.service.create(USER, { typeId: 't-in' })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    s.counterparties.activeContact.mockResolvedValueOnce(null);
    await expect(
      s.service.create(USER, { counterpartyId: 'cp-1', signerId: 'ct-foreign' }),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_REGISTRATION_INVALID });
  });
});
