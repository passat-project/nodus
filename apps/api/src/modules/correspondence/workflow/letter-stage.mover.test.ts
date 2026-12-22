import { CORRESPONDENCE_EVENTS, ErrorCode } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LetterStageMover } from './letter-stage.mover.js';

const LETTER = '00000000-0000-4000-8000-000000000411';
const SERIES = '00000000-0000-4000-8000-000000000412';
const ACTOR = '00000000-0000-4000-8000-000000000413';
const STAGE = '00000000-0000-4000-8000-000000000414';

function letter(overrides: Record<string, unknown> = {}) {
  return {
    id: LETTER,
    typeId: 'type',
    workflowId: 'wf',
    stageId: 'stage-new',
    systemState: 'backlog',
    direction: 'incoming',
    regNumber: null,
    registeredAt: null,
    counterpartyId: 'cp',
    signerId: null,
    addresseeId: 'addr',
    projectId: null,
    ...overrides,
  } as never;
}

const target = {
  id: STAGE,
  code: 'on_resolution',
  name: 'На резолюции',
  systemState: 'active',
  outcome: null,
};

const numbering = {
  seriesId: SERIES,
  year: 2026,
  seq: 118,
  display: 'Вх-2026/118',
  assignedAt: new Date('2026-10-27T08:00:00.000Z'),
};

function setup() {
  const letters = {
    update: vi.fn(async () => void 0),
    fileIds: vi.fn(async () => ['file-1']),
    attachments: vi.fn(async () => [] as { fileId: string }[]),
  };
  const eventBus = { emit: vi.fn(async () => void 0) };
  const mover = new LetterStageMover(letters as never, eventBus as never);
  return { mover, letters, eventBus };
}

describe('смена стадии письма (#55, Р1/Р3/Р5)', () => {
  it('регистрация включила «Конфиденциально» — letter_updated с fileIds', async () => {
    const { mover, eventBus } = setup();
    await mover.apply({} as never, letter(), target, ACTOR, {
      transitionId: 'tr',
      cause: 'transition',
      fieldChanges: { confidential: { from: false, to: true } },
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      expect.objectContaining({ confidential: true, fileIds: ['file-1'] }),
      expect.objectContaining({ aggregateType: 'letter', aggregateId: LETTER }),
    );
  });

  it('регистрация сняла «Конфиденциально» — letter_updated с fileIds для восстановления OCR (#1275)', async () => {
    const { mover, eventBus } = setup();
    await mover.apply({} as never, letter({ confidential: true }), target, ACTOR, {
      transitionId: 'tr',
      cause: 'transition',
      fieldChanges: { confidential: { from: true, to: false } },
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      expect.objectContaining({
        confidential: false,
        fileIds: ['file-1'],
        changes: [{ field: 'confidential', from: true, to: false }],
      }),
      expect.objectContaining({ aggregateType: 'letter', aggregateId: LETTER }),
    );
  });

  it('флаг не менялся — letter_updated не эмитится', async () => {
    const { mover, eventBus } = setup();
    await mover.apply({} as never, letter({ confidential: true }), target, ACTOR, {
      transitionId: 'tr',
      cause: 'transition',
      fieldChanges: { confidential: { from: true, to: true } },
    });
    expect(
      (eventBus.emit.mock.calls as unknown[][]).some(
        (call) => call[1] === CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      ),
    ).toBe(false);
  });

  it('регистрация: reg_* в той же транзакции, событие stage_changed и letter_registered', async () => {
    const { mover, letters, eventBus } = setup();
    letters.attachments.mockResolvedValueOnce([{ fileId: 'file-reg-1' }, { fileId: 'file-reg-1' }]);
    await mover.apply({} as never, letter(), target, ACTOR, {
      transitionId: 'tr',
      cause: 'transition',
      recordId: 'rec',
      transitionName: 'Зарегистрировать',
      fromStageName: 'Новое',
      numbering,
    });
    expect(letters.update).toHaveBeenCalledWith(
      expect.anything(),
      LETTER,
      expect.objectContaining({
        stageId: STAGE,
        systemState: 'active',
        regNumber: 'Вх-2026/118',
        regSeriesId: SERIES,
        regYear: 2026,
        regSeq: 118,
        registrarId: ACTOR,
      }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
      expect.objectContaining({ letterId: LETTER, toStageName: 'На резолюции' }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
      expect.objectContaining({
        letterId: LETTER,
        regNumber: 'Вх-2026/118',
        fileIds: ['file-reg-1'],
      }),
      expect.anything(),
    );
  });

  it('номер зарегистрированному письму — 409 LETTER_ALREADY_REGISTERED (страховка Р3)', async () => {
    const { mover, letters } = setup();
    await expect(
      mover.apply(
        {} as never,
        letter({ registeredAt: new Date(), regNumber: 'Вх-2026/1' }),
        target,
        ACTOR,
        {
          transitionId: 'tr',
          cause: 'transition',
          numbering,
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_ALREADY_REGISTERED });
    expect(letters.update).not.toHaveBeenCalled();
  });

  it('закрытие без регистрации: событие closed_unregistered по коду стадии', async () => {
    const { mover, eventBus } = setup();
    await mover.apply(
      {} as never,
      letter(),
      {
        ...target,
        code: 'not_registered',
        name: 'Не зарегистрировано',
        systemState: 'closed',
        outcome: 'cancelled',
      },
      ACTOR,
      {
        transitionId: 'tr',
        cause: 'transition',
        recordId: 'rec',
        transitionName: 'Закрыть без регистрации',
        fromStageName: 'Новое',
        comment: 'ошибочный скан',
      },
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
      { letterId: LETTER },
      expect.anything(),
    );
    const calls = eventBus.emit.mock.calls as unknown as unknown[][];
    expect(
      calls.filter((call) => call[1] === CORRESPONDENCE_EVENTS.LETTER_REGISTERED),
    ).toHaveLength(0);
  });

  it('выход исходящего из черновика проверяет наличие основного документа и готовность PDF (#464)', async () => {
    const letters = {
      update: vi.fn(async () => void 0),
      fileIds: vi.fn(async () => []),
      attachments: vi.fn(),
    };
    const eventBus = { emit: vi.fn(async () => void 0) };
    const files = { pdfStatus: vi.fn(), ensurePdfQueued: vi.fn(async () => void 0) };
    const mover = new LetterStageMover(letters as never, eventBus as never, files as never);

    letters.attachments.mockResolvedValueOnce([]);
    await expect(
      mover.apply(
        {} as never,
        letter({ direction: 'outgoing', systemState: 'backlog' }),
        target,
        ACTOR,
        {
          transitionId: 'tr',
          cause: 'transition',
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_DOCUMENT_REQUIRED });

    letters.attachments.mockResolvedValueOnce([{ id: 'a1', fileId: 'f-doc', role: 'main' }]);
    files.pdfStatus.mockResolvedValueOnce('pending');
    await expect(
      mover.apply(
        {} as never,
        letter({ direction: 'outgoing', systemState: 'backlog' }),
        target,
        ACTOR,
        {
          transitionId: 'tr',
          cause: 'transition',
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_PDF_NOT_READY });
    expect(files.ensurePdfQueued).toHaveBeenCalledWith('f-doc');
  });

  it('регистрация ответа и отправка исходящего эмитят LETTER_REGISTERED (с replyToResolverId) и LETTER_SENT (#464)', async () => {
    const letters = {
      update: vi.fn(async () => void 0),
      fileIds: vi.fn(async () => []),
      attachments: vi.fn(async () => []),
      replyTo: vi.fn(async () => ({ id: 'l-in' })),
      findDetailById: vi.fn(async (id: string) =>
        id === 'l-in'
          ? { id: 'l-in', resolverId: 'u-resolver' }
          : {
              id: LETTER,
              regNumber: 'Исх-2026/10',
              sentAt: new Date('2026-12-01T12:00:00.000Z'),
              sendMethodId: 'm-email',
              sentToEmails: { to: ['a@b.by'], cc: [] },
              mailMessageId: '<m@nodus.by>',
              createdBy: 'u-author',
            },
      ),
    };
    const eventBus = { emit: vi.fn(async () => void 0) };
    const mover = new LetterStageMover(letters as never, eventBus as never);

    await mover.apply(
      {} as never,
      letter({ direction: 'outgoing', systemState: 'active', addresseeId: null }),
      { ...target, code: 'ready_to_send', name: 'Готово к отправке' },
      ACTOR,
      {
        transitionId: 'tr',
        cause: 'transition',
        numbering: { ...numbering, display: 'Исх-2026/10' },
      },
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
      expect.objectContaining({
        direction: 'outgoing',
        replyToLetterId: 'l-in',
        replyToResolverId: 'u-resolver',
        fileIds: [],
      }),
      expect.anything(),
    );

    await mover.apply(
      {} as never,
      letter({ direction: 'outgoing', systemState: 'active', registeredAt: new Date() }),
      { ...target, code: 'sent', name: 'Отправлено', systemState: 'closed', outcome: 'success' },
      ACTOR,
      { transitionId: 'tr', cause: 'transition' },
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_SENT,
      expect.objectContaining({
        regNumber: 'Исх-2026/10',
        viaEmail: true,
        authorId: 'u-author',
      }),
      expect.anything(),
    );
  });
});
