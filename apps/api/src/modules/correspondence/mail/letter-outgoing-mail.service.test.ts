import { describe, expect, it, vi } from 'vitest';

import { LetterOutgoingMailService } from './letter-outgoing-mail.service.js';

/** Создаёт экземпляр `LetterOutgoingMailService` со всеми замоканными портами. */
function makeService(overrides: { smtpStub?: boolean; envReady?: boolean } = {}) {
  const letters = {
    findDetailById: vi.fn(),
    attachments: vi.fn().mockResolvedValue([
      { id: 'att-main', fileId: 'f-main', role: 'main' },
      { id: 'att-scan', fileId: 'f-scan', role: 'signed_scan' },
    ]),
    replyTo: vi.fn().mockResolvedValue(null),
    lock: vi.fn(),
    update: vi.fn(),
  };
  const transport = {
    envReady: overrides.envReady ?? true,
    enqueue: vi.fn().mockResolvedValue(undefined),
  };
  const flags = { isEnabled: vi.fn().mockResolvedValue(true) };
  const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const config = { smtpStub: overrides.smtpStub ?? false };
  const dictionaries = { activeItemByCode: vi.fn().mockResolvedValue({ id: 'dict-email' }) };
  const catalog = {
    liveStages: vi.fn().mockResolvedValue([
      { id: 'st-ready', code: 'ready_to_send' },
      { id: 'st-sending', code: 'sending' },
      { id: 'st-sent', code: 'sent' },
    ]),
  };
  const engine = { execute: vi.fn().mockResolvedValue(undefined) };
  const logger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn() };

  const service = new LetterOutgoingMailService(
    letters as never,
    transport as never,
    flags as never,
    txRunner as never,
    config as never,
    dictionaries as never,
    catalog as never,
    engine as never,
    logger as never,
  );
  return { service, letters, transport, flags, dictionaries, catalog, engine };
}

describe('LetterOutgoingMailService (#464)', () => {
  it('canSend учитывает stub-режим, готовность SMTP и фичефлаг mail-reception', async () => {
    expect(await makeService({ smtpStub: true, envReady: false }).service.canSend()).toBe(true);
    expect(await makeService({ smtpStub: false, envReady: false }).service.canSend()).toBe(false);

    const ctx = makeService({ smtpStub: false, envReady: true });
    expect(await ctx.service.canSend()).toBe(true);
    ctx.flags.isEnabled.mockResolvedValueOnce(false);
    expect(await ctx.service.canSend()).toBe(false);
  });

  it('enqueueForLetter ставит заголовки In-Reply-To/References при ответе на почтовое входящее', async () => {
    const ctx = makeService({ smtpStub: true });
    ctx.letters.findDetailById
      .mockResolvedValueOnce({ id: 'l-out', deletedAt: null })
      .mockResolvedValueOnce({
        id: 'l-in',
        mailMessageId: '<in-1@client.by>',
        mailReferences: ['<root@client.by>'],
      });
    ctx.letters.replyTo.mockResolvedValueOnce({ id: 'l-in' });

    await ctx.service.enqueueForLetter('l-out', 'u-reg', {
      to: ['client@example.by'],
      cc: ['copy@example.by'],
      subject: 'Исх-2026/5',
      body: 'Направляем ответ',
      attachmentIds: ['att-scan', 'att-main'],
    });

    expect(ctx.transport.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        letterId: 'l-out',
        to: ['client@example.by'],
        cc: ['copy@example.by'],
        attachmentFileIds: ['f-scan', 'f-main'],
        preferPdfFileIds: ['f-main'],
        headers: {
          'In-Reply-To': '<in-1@client.by>',
          References: '<root@client.by> <in-1@client.by>',
        },
      }),
      expect.stringMatching(/^letter-send-l-out-/),
    );
  });

  it('onSent записывает mailMessageId/sentAt/sendMethodId и переводит в «Отправлено»', async () => {
    const ctx = makeService({ smtpStub: true });
    ctx.letters.findDetailById.mockResolvedValue({
      id: 'l-out',
      deletedAt: null,
      workflowId: 'wf-out',
      stageId: 'st-sending',
      registrarId: 'u-reg',
      createdBy: 'u-author',
    });

    await ctx.service.onSent(
      {
        letterId: 'l-out',
        actorId: 'u-reg',
        to: ['a@b.by'],
        subject: 'S',
        text: 'T',
        attachmentFileIds: [],
      },
      { messageId: '<sent-1@nodus.by>', accepted: ['a@b.by'], rejected: [] },
    );

    expect(ctx.letters.update).toHaveBeenCalledWith(
      expect.anything(),
      'l-out',
      expect.objectContaining({
        mailMessageId: '<sent-1@nodus.by>',
        sendMethodId: 'dict-email',
        sendError: null,
      }),
    );
    expect(ctx.engine.execute).toHaveBeenCalledWith(
      expect.anything(),
      'l-out',
      'letter',
      { id: 'u-reg', permissions: [] },
      { stageId: 'st-sent' },
      { automation: { depth: 1, runSteps: false } },
    );
  });

  it('onFailed сохраняет ошибку и возвращает письмо в «Готово к отправке»', async () => {
    const ctx = makeService({ smtpStub: true });
    ctx.letters.findDetailById.mockResolvedValue({
      id: 'l-out',
      deletedAt: null,
      workflowId: 'wf-out',
      stageId: 'st-sending',
      registrarId: 'u-reg',
      createdBy: 'u-author',
    });

    await ctx.service.onFailed(
      {
        letterId: 'l-out',
        actorId: 'u-reg',
        to: ['a@b.by'],
        subject: 'S',
        text: 'T',
        attachmentFileIds: [],
      },
      '550 Mailbox full',
    );

    expect(ctx.letters.update).toHaveBeenCalledWith(expect.anything(), 'l-out', {
      sendError: '550 Mailbox full',
    });
    expect(ctx.engine.execute).toHaveBeenCalledWith(
      expect.anything(),
      'l-out',
      'letter',
      { id: 'u-reg', permissions: [] },
      { stageId: 'st-ready' },
      { automation: { depth: 1, runSteps: false } },
    );
  });
});
