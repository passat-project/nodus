import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  OUTGOING_FIELD_IDS,
  Permission,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { LetterDetailRow } from '../letters/letter-row.js';
import { LetterOutgoingFormApplier } from './letter-outgoing-form.applier.js';

/** Базовая строка исходящего письма для тестов `LetterOutgoingFormApplier`. */
function makeLetter(overrides: Partial<LetterDetailRow> = {}): LetterDetailRow {
  return {
    id: 'l-1',
    direction: 'outgoing',
    regNumber: 'Исх-2026/7',
    registeredAt: new Date('2026-12-01'),
    signedById: null,
    signedAt: null,
    signMethod: 'paper',
    sentAt: null,
    sendMethodId: null,
    sentToEmails: null,
    customFields: {},
    ...overrides,
  } as unknown as LetterDetailRow;
}

/** Создаёт экземпляр `LetterOutgoingFormApplier` с моками портов. */
function makeApplier() {
  const letters = {
    findDetailById: vi.fn(),
    replaceParticipants: vi.fn().mockResolvedValue({ added: ['u-a'], removed: [] }),
    update: vi.fn(),
    attachments: vi.fn().mockResolvedValue([
      { id: 'att-main', fileId: 'f-main', role: 'main' },
      { id: 'att-scan', fileId: 'f-scan', role: 'signed_scan' },
    ]),
  };
  const eventBus = { emit: vi.fn() };
  const outgoingMail = { canSend: vi.fn().mockResolvedValue(true) };
  const profiles = { filterActiveUserIds: vi.fn().mockResolvedValue(['u-dir']) };
  const dictionaries = {
    dictionaryIdByCode: vi.fn().mockResolvedValue('dict-delivery'),
    activeItemRef: vi.fn().mockResolvedValue({ id: 'm-1', name: 'Нарочным' }),
  };
  const files = {
    refs: vi.fn().mockResolvedValue([{ id: 'f-scan', size: 1024 }]),
  };
  const projects = {
    assertMembersAllowed: vi.fn().mockResolvedValue(void 0),
  };
  const press = {
    syncRemoved: vi.fn().mockResolvedValue(void 0),
    syncAdded: vi.fn().mockResolvedValue(void 0),
  };

  const applier = new LetterOutgoingFormApplier(
    letters as never,
    eventBus as never,
    outgoingMail as never,
    profiles as never,
    dictionaries as never,
    files as never,
    undefined,
    projects as never,
    press as never,
  );
  return {
    applier,
    letters,
    eventBus,
    outgoingMail,
    profiles,
    dictionaries,
    files,
    projects,
    press,
  };
}

describe('LetterOutgoingFormApplier (#464)', () => {
  it('зеркалирует согласующих в round, проверяет секретный проект и вызывает press syncAdded до syncRemoved', async () => {
    const ctx = makeApplier();
    const letter = makeLetter({
      projectId: 'p-secret',
      customFields: { [OUTGOING_FIELD_IDS.approvers]: ['u-a'] } as never,
    });
    ctx.letters.findDetailById.mockResolvedValue(letter);
    ctx.letters.replaceParticipants.mockResolvedValueOnce({ added: ['u-a'], removed: ['u-old'] });
    const actor = { id: 'u-author', permissions: [] };

    await ctx.applier.apply({} as never, letter, actor, {}, {}, [OUTGOING_FIELD_IDS.approvers]);

    expect(ctx.projects.assertMembersAllowed).toHaveBeenCalledWith(
      'p-secret',
      ['u-a'],
      expect.anything(),
    );
    expect(ctx.letters.replaceParticipants).toHaveBeenCalledWith(
      expect.anything(),
      'l-1',
      'round',
      ['u-a'],
    );
    expect(ctx.press.syncAdded).toHaveBeenCalledWith(expect.anything(), 'letter', 'l-1', 'u-a');
    expect(ctx.press.syncRemoved).toHaveBeenCalledWith(
      expect.anything(),
      'letter',
      'l-1',
      ['u-old'],
      actor,
      undefined,
      { skipAutoComplete: true },
    );
    // Канонический порядок: сначала добавление новых, затем снятие старых (иначе раунд закроется до прихода замены).
    expect(ctx.press.syncAdded.mock.invocationCallOrder[0]).toBeLessThan(
      ctx.press.syncRemoved.mock.invocationCallOrder[0]!,
    );
    expect(ctx.eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      { letterId: 'l-1', added: ['u-a'], removed: ['u-old'] },
      expect.anything(),
    );
  });

  it('confirmActor: отклоняет esign, чужого подписанта без права регистрации и неактивного, записывает бумажную подпись', async () => {
    const ctx = makeApplier();
    const letter = makeLetter({ signMethod: null });
    const regActor = { id: 'u-reg', permissions: [Permission.CORRESPONDENCE_REGISTER] };

    await expect(
      ctx.applier.apply(
        {} as never,
        letter,
        regActor,
        { confirmActor: { method: 'esign' } } as TransitionFormInput,
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    // Без права регистрации нельзя указать чужого подписанта (403, security #464).
    await expect(
      ctx.applier.apply(
        {} as never,
        letter,
        { id: 'u-user', permissions: [] },
        { confirmActor: { method: 'paper', actorUserId: 'u-dir' } },
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // При завершении раунда (pressCompletion) нельзя подменять подписанта даже с правом регистрации.
    await expect(
      ctx.applier.apply(
        {} as never,
        letter,
        regActor,
        { confirmActor: { method: 'paper', actorUserId: 'u-dir' } },
        {},
        [],
        true,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Вне pressCompletion (кнопка «Подписано на бумаге») actorUserId обязателен.
    await expect(
      ctx.applier.apply(
        {} as never,
        letter,
        regActor,
        { confirmActor: { method: 'paper' } },
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    ctx.profiles.filterActiveUserIds.mockResolvedValueOnce([]);
    await expect(
      ctx.applier.apply(
        {} as never,
        letter,
        regActor,
        { confirmActor: { method: 'paper', actorUserId: 'u-gone' } },
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    const fields: Record<string, unknown> = {};
    await ctx.applier.apply(
      {} as never,
      letter,
      regActor,
      { confirmActor: { method: 'paper', actorUserId: 'u-dir' } },
      fields as never,
      [],
    );
    expect(ctx.letters.update).toHaveBeenCalledWith(
      expect.anything(),
      'l-1',
      expect.objectContaining({ signedById: 'u-dir', signMethod: 'paper' }),
    );
    expect(fields.signedById).toEqual({ from: null, to: 'u-dir' });
  });

  it('deliveryMail: проверяет регистрацию, почту, скан бумажной подписи и лимит 50 МБ', async () => {
    const ctx = makeApplier();
    const mailInput: TransitionFormInput = {
      deliveryMail: {
        to: ['client@example.by'],
        subject: 'Исх-2026/7',
        body: 'Текст',
        attachmentIds: ['att-scan'],
      },
    };

    await expect(
      ctx.applier.apply(
        {} as never,
        makeLetter({ registeredAt: null, regNumber: null }),
        { id: 'u-reg', permissions: [] },
        mailInput,
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_NOT_EDITABLE });

    ctx.outgoingMail.canSend.mockResolvedValueOnce(false);
    await expect(
      ctx.applier.apply(
        {} as never,
        makeLetter(),
        { id: 'u-reg', permissions: [] },
        mailInput,
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_MAIL_NOT_CONFIGURED });

    ctx.letters.attachments.mockResolvedValueOnce([
      { id: 'att-main', fileId: 'f-main', role: 'main' },
    ]);
    await expect(
      ctx.applier.apply(
        {} as never,
        makeLetter(),
        { id: 'u-reg', permissions: [] },
        mailInput,
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_SIGNED_SCAN_REQUIRED });

    ctx.files.refs.mockResolvedValueOnce([{ id: 'f-scan', size: 60 * 1024 * 1024 }]);
    await expect(
      ctx.applier.apply(
        {} as never,
        makeLetter(),
        { id: 'u-reg', permissions: [] },
        mailInput,
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    await ctx.applier.apply(
      {} as never,
      makeLetter(),
      { id: 'u-reg', permissions: [] },
      mailInput,
      {},
      [],
    );
    expect(ctx.letters.update).toHaveBeenCalledWith(
      expect.anything(),
      'l-1',
      expect.objectContaining({
        sentToEmails: { to: ['client@example.by'], cc: [] },
        sendError: null,
      }),
    );
  });

  it('deliveryOther: проверяет справочник delivery-method и записывает способ и дату', async () => {
    const ctx = makeApplier();
    ctx.dictionaries.activeItemRef.mockResolvedValueOnce(null);
    await expect(
      ctx.applier.apply(
        {} as never,
        makeLetter(),
        { id: 'u-reg', permissions: [] },
        { deliveryOther: { sendMethodId: 'bad', sentAt: '2026-12-01' } },
        {},
        [],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    await ctx.applier.apply(
      {} as never,
      makeLetter(),
      { id: 'u-reg', permissions: [] },
      { deliveryOther: { sendMethodId: 'm-1', sentAt: '2026-12-01', note: 'Курьером' } },
      {},
      [],
    );
    expect(ctx.letters.update).toHaveBeenCalledWith(
      expect.anything(),
      'l-1',
      expect.objectContaining({ sendMethodId: 'm-1', sendNote: 'Курьером', sendError: null }),
    );
  });
});
