import { describe, expect, it, vi } from 'vitest';

import { LetterDtoMapper } from './letter-dto.mapper.js';

/** Карточка письма (#463): «от кого ждут кнопку» — ссылки держателей. */

const LETTER = '46300000-0000-4000-8000-000000000801';
const TYPE = '46300000-0000-4000-8000-000000000802';
const STAGE = '46300000-0000-4000-8000-000000000803';
const AWAITING = '46300000-0000-4000-8000-000000000804';
const ACTOR = '46300000-0000-4000-8000-000000000805';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: LETTER,
    typeId: TYPE,
    workflowId: 'wf-letter',
    stageId: STAGE,
    systemState: 'active',
    direction: 'incoming',
    regNumber: 'Вх-2026/1',
    regDate: new Date('2026-12-01T00:00:00Z'),
    registeredAt: new Date('2026-12-01T09:00:00Z'),
    receivedAt: new Date('2026-12-01T08:00:00Z'),
    source: 'manual',
    subject: 'Письмо',
    counterpartyId: null,
    theirNumber: null,
    theirDate: null,
    receiptMethodId: null,
    projectId: null,
    addresseeId: null,
    executorId: null,
    resolverId: null,
    responseDeadline: null,
    confidential: false,
    customFields: {},
    signerId: null,
    registrarId: null,
    resolution: null,
    resolvedAt: null,
    mailMessageId: null,
    mailParseIssue: false,
    mailStorageIncomplete: false,
    mailBodyPdfIssue: false,
    mailFromAddress: null,
    mailFromName: null,
    mailInReplyTo: null,
    mailReferences: null,
    createdBy: ACTOR,
    deletedAt: null,
    ...overrides,
  };
}

function setup(knownUsers: string[] = [AWAITING]) {
  const profiles = {
    findRefs: vi.fn(async (ids: string[]) =>
      ids
        .filter((id) => knownUsers.includes(id))
        .map((id) => ({ id, displayName: `Имя ${id}`, avatarUrl: null })),
    ),
  };
  const mapper = new LetterDtoMapper(
    { stagesByIds: vi.fn(async () => []), typeRefs: vi.fn(async () => []) } as never,
    { refs: vi.fn(async () => []), contactRefs: vi.fn(async () => []) } as never,
    profiles as never,
    { itemRefs: vi.fn(async () => []) } as never,
    { refs: vi.fn(async () => []) } as never,
    { refs: vi.fn(async () => []) } as never,
    { stateFor: vi.fn(async () => new Map()) } as never,
    { refsFor: vi.fn(async () => []) } as never,
    {} as never,
  );
  return { mapper, profiles };
}

const access = { canEdit: false, canDeleteSpam: false, canJoin: false, isParticipant: true };

function detailOf(
  mapper: LetterDtoMapper,
  awaiting: string[],
  overrides: Record<string, unknown> = {},
) {
  return mapper.toDetail(
    row(overrides) as never,
    [],
    access,
    { id: ACTOR, permissions: [] },
    {
      replyTo: null,
      replySuggestion: null,
      counterpartySuggestion: null,
      attachedRefs: [],
      participants: [],
      awaiting,
      projectLocked: false,
    },
  );
}

describe('LetterDtoMapper: держатели «требует моего действия» (#463)', () => {
  it('awaiting — ссылки сотрудников из проекции', async () => {
    const { mapper, profiles } = setup();
    const detail = await detailOf(mapper, [AWAITING]);
    expect(detail.awaiting).toEqual([
      { id: AWAITING, displayName: `Имя ${AWAITING}`, avatarUrl: null },
    ]);
    expect(profiles.findRefs).toHaveBeenCalledWith([AWAITING]);
  });

  it('неизвестный сотрудник ссылкой не становится; без держателей — пусто', async () => {
    const { mapper } = setup([]);
    expect((await detailOf(mapper, [AWAITING])).awaiting).toEqual([]);
    expect((await detailOf(mapper, [])).awaiting).toEqual([]);
  });
});

describe('LetterDtoMapper: подпись резолюции (#463)', () => {
  it('resolvedAt — ISO-момент; без резолюции — null', async () => {
    const { mapper } = setup();
    const resolved = await detailOf(mapper, [], {
      resolvedAt: new Date('2026-12-07T12:00:00.000Z'),
    });
    expect(resolved.resolvedAt).toBe('2026-12-07T12:00:00.000Z');
    expect((await detailOf(mapper, [])).resolvedAt).toBeNull();
  });
});
