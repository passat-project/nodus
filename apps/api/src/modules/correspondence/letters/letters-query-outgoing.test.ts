import { describe, expect, it, vi } from 'vitest';
import { OUTGOING_FIELD_IDS, type AuthUser } from '@nodus/contracts';

import { LettersQueryService } from './letters-query.service.js';

const USER: AuthUser = {
  id: 'u-author',
  email: 'author@nodus.by',
  displayName: 'Автор',
  permissions: [],
};

/** Создаёт `LettersQueryService` с моками зависимостей для проверки исходящего сценария #464. */
function makeService() {
  const row = {
    id: 'l-out',
    typeId: 't-out',
    workflowId: 'wf-out',
    stageId: 'st-draft',
    systemState: 'backlog',
    stageOutcome: null,
    direction: 'outgoing',
    createdBy: 'u-author',
    registeredAt: null,
    receivedAt: new Date('2026-12-01T10:00:00.000Z'),
    deletedAt: null,
    confidential: false,
    registrarId: null,
    addresseeId: null,
    executorId: null,
    resolverId: null,
    signedById: null,
    subject: 'Исходящее',
    mailFromAddress: null,
    customFields: {},
  };
  const repo = {
    list: vi.fn().mockResolvedValue([row]),
    attachmentCounts: vi.fn().mockResolvedValue(new Map([['l-out', 1]])),
    viewedLetterIds: vi.fn().mockResolvedValue(new Set(['l-out'])),
    replyTos: vi.fn().mockResolvedValue(new Map()),
    findDetailById: vi.fn().mockResolvedValue(row),
    participants: vi.fn().mockResolvedValue([]),
    attachments: vi.fn().mockResolvedValue([]),
    replyTo: vi.fn().mockResolvedValue(null),
    markViewed: vi.fn().mockResolvedValue(undefined),
    visibilityRows: vi.fn().mockResolvedValue([
      {
        id: 'l-reply',
        direction: 'outgoing',
        systemState: 'active',
        createdBy: 'u-author',
        registeredAt: new Date('2026-12-01'),
        deletedAt: null,
        confidential: false,
        registrarId: 'u-reg',
        addresseeId: null,
        executorId: null,
        resolverId: null,
        signedById: 'u-dir',
      },
    ]),
    participantsOf: vi.fn().mockResolvedValue([]),
  };
  const attached = { attachedRefs: vi.fn().mockResolvedValue([]) };
  const mapper = {
    toListItems: vi.fn().mockResolvedValue([{ id: 'l-out' }]),
    toDetail: vi
      .fn()
      .mockImplementation((_r, _a, _acc, _u, extra) => Promise.resolve({ id: 'l-out', ...extra })),
  };
  const threading = { suggestionBySubject: vi.fn().mockResolvedValue(null) };
  const counterparties = { searchIds: vi.fn().mockResolvedValue([]), findContactsByEmail: vi.fn() };
  const membership = { holdersOf: vi.fn().mockResolvedValue([]) };
  const profiles = {
    filterActiveUserIds: vi.fn().mockResolvedValue(['u-dir']),
    findRefs: vi
      .fn()
      .mockResolvedValue([{ id: 'u-dir', displayName: 'Директор', avatarUrl: null }]),
  };
  const formulas = { stateFor: vi.fn().mockResolvedValue(new Map()) };
  const origins = { countCreatedFrom: vi.fn().mockResolvedValue(0) };
  const holders = { holdersOf: vi.fn().mockResolvedValue(new Map([['l-out', ['u-author']]])) };
  const press = { viewForRecord: vi.fn().mockResolvedValue(null) };
  const relations = {
    registeredRepliesOf: vi
      .fn()
      .mockResolvedValue(
        new Map([
          [
            'l-out',
            [{ id: 'l-reply', regNumber: 'Исх-2026/1', direction: 'outgoing', subject: 'Ответ' }],
          ],
        ]),
      ),
  };
  const customFields = {
    definitions: vi
      .fn()
      .mockResolvedValue([{ id: OUTGOING_FIELD_IDS.companySigners, companyValue: ['u-dir'] }]),
  };
  const outgoingMail = { canSend: vi.fn().mockResolvedValue(true) };

  const service = new LettersQueryService(
    repo as never,
    attached as never,
    mapper as never,
    threading as never,
    counterparties as never,
    membership as never,
    profiles as never,
    formulas as never,
    origins as never,
    holders as never,
    press as never,
    relations as never,
    customFields as never,
    outgoingMail as never,
  );
  return { service, repo, mapper, relations, customFields, outgoingMail };
}

describe('LettersQueryService — исходящие и ответы (#464)', () => {
  it('list(box=outgoing) гидрирует видимые ответы repliesByLetter', async () => {
    const ctx = makeService();
    const res = await ctx.service.list(USER, { box: 'outgoing', limit: 20 });
    expect(res.items).toHaveLength(1);
    expect(ctx.mapper.toListItems).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      USER,
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        repliesByLetter: expect.any(Map),
      }),
    );
  });

  it('detail() для исходящего передаёт defaultSigners из компании, mailSendConfigured и replies', async () => {
    const ctx = makeService();
    const res = (await ctx.service.detail(USER, 'l-out')) as unknown as {
      mailSendConfigured: boolean;
      defaultSigners: { id: string }[];
      replies: { id: string }[];
    };
    expect(res.mailSendConfigured).toBe(true);
    expect(res.defaultSigners).toEqual([{ id: 'u-dir', displayName: 'Директор', avatarUrl: null }]);
    expect(res.replies).toHaveLength(1);
  });
});
