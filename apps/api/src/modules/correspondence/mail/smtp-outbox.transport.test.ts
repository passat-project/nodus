import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SmtpOutboxTransport, type SmtpOutboxJob } from './smtp-outbox.transport.js';
import { MailReceptionConfig } from './mail-reception.config.js';

const sendMail = vi.fn();

vi.mock('ioredis', () => {
  const FakeRedis = class {
    // Совместим с watchRedisClient из createRedisClient/duplicateRedisClient (DATA-13).
    on(): this {
      return this;
    }
    duplicate() {
      return new FakeRedis() as never;
    }
    disconnect(): void {
      return undefined;
    }
  };
  return { Redis: FakeRedis };
});
vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  const FakeQueue = class {
    add = vi.fn();
    close = vi.fn();
    upsertJobScheduler = vi.fn();
  };
  const FakeWorker = class {};
  return { ...actual, Queue: FakeQueue, Worker: FakeWorker };
});
vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(() => ({ sendMail, close: () => undefined })),
  },
}));

process.env.REDIS_URL = 'redis://test';

const JOB: SmtpOutboxJob = {
  letterId: '11111111-1111-4111-8111-111111111111',
  to: ['info@partner.by'],
  subject: 'Оферта',
  text: 'Текст',
  attachmentFileIds: [],
};

function makeTransport() {
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const transport = new SmtpOutboxTransport(
    new MailReceptionConfig({
      MAIL_SMTP_HOST: 'smtp.test',
      MAIL_SMTP_USER: 'u',
      MAIL_SMTP_PASSWORD: 'p',
      MAIL_FROM_ADDRESS: 'chancery@passat.by',
      MAIL_SMTP_ALLOW_REAL: 'true',
    }),
    { run: async (cb: (tx: unknown) => Promise<void>) => cb({}) } as never,
    {
      emit: async (_tx: unknown, type: string, payload: Record<string, unknown>) => {
        events.push({ type, payload });
      },
    } as never,
    {
      get: async () => null,
    } as never,
    { setContext() {}, info() {}, warn() {}, error() {} } as never,
  );
  const send = (transport as unknown as { send: (job: unknown) => Promise<unknown> }).send.bind(
    transport,
  );
  const job = {
    data: JOB,
    attemptsMade: 0,
  };
  return { transport, send, job, events };
}

describe('SmtpOutboxTransport: повторы и провалы (#56, Р7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendMail.mockReset();
  });

  it('успех: messageId/accepted/rejected — для записи Message-ID (#464)', async () => {
    const { send, job } = makeTransport();
    sendMail.mockResolvedValue({
      messageId: '<abc@passat.by>',
      accepted: ['info@partner.by'],
      rejected: [],
    });
    const result = (await send(job)) as { messageId: string; accepted: string[] };
    expect(result.messageId).toBe('<abc@passat.by>');
    expect(result.accepted).toEqual(['info@partner.by']);
  });

  it('4xx/сеть: без события — повтор по расписанию BullMQ', async () => {
    const { send, job, events } = makeTransport();
    sendMail.mockRejectedValue(Object.assign(new Error('greylist'), { responseCode: 421 }));
    await expect(send(job)).rejects.toThrow('greylist');
    expect(events).toEqual([]);
  });

  it('5xx: событие letter_send_failed сразу, задание без повторов (UnrecoverableError)', async () => {
    const { send, job, events } = makeTransport();
    sendMail.mockRejectedValue(Object.assign(new Error('reject'), { responseCode: 554 }));
    // Не исходная 5xx-ошибка, а штатный «без повторов» BullMQ — воркер
    // остановит попытки, повторных событий не будет.
    await expect(send(job)).rejects.toThrow('SMTP 5xx — без повторов');
    const failed = events.find((event) => event.type === 'correspondence.letter_send_failed');
    expect(failed?.payload.letterId).toBe(JOB.letterId);
    expect(failed?.payload.error).toBe('reject');
  });

  it('MailReceptionConfig.useSafeStub (#464 security): в test/dev заглушка включена по умолчанию', () => {
    expect(new MailReceptionConfig({ NODE_ENV: 'test' }).useSafeStub).toBe(true);
    expect(new MailReceptionConfig({ NODE_ENV: 'development' }).useSafeStub).toBe(true);
    expect(
      new MailReceptionConfig({ NODE_ENV: 'test', MAIL_SMTP_ALLOW_REAL: 'true' }).useSafeStub,
    ).toBe(false);
    expect(
      new MailReceptionConfig({ NODE_ENV: 'development', MAIL_TEST_REDIRECT: 'qa@passat.by' })
        .useSafeStub,
    ).toBe(false);
    expect(new MailReceptionConfig({ NODE_ENV: 'production' }).useSafeStub).toBe(false);
    expect(
      new MailReceptionConfig({ NODE_ENV: 'production', MAIL_SMTP_MODE: 'stub' }).useSafeStub,
    ).toBe(true);
  });

  it('useSafeStub (#464): имитирует отправку без nodemailer и вызывает callbacks.onSent', async () => {
    const onSent = vi.fn().mockResolvedValue(undefined);
    const transport = new SmtpOutboxTransport(
      new MailReceptionConfig({ NODE_ENV: 'test' }),
      { run: async (cb: (tx: unknown) => Promise<void>) => cb({}) } as never,
      { emit: vi.fn() } as never,
      {
        get: vi.fn(),
        getDerivative: vi.fn().mockResolvedValue({
          name: 'letter.pdf',
          mime: 'application/pdf',
          size: 4,
          stream: Readable.from([Buffer.from('%PDF')]),
        }),
      } as never,
      { setContext() {}, info() {}, warn() {}, error() {} } as never,
      { onSent, onFailed: vi.fn() },
    );
    const send = (transport as unknown as { send: (j: unknown) => Promise<unknown> }).send.bind(
      transport,
    );
    const res = (await send({
      data: {
        ...JOB,
        cc: ['copy@partner.by'],
        attachmentFileIds: ['f-1'],
        preferPdfFileIds: ['f-1'],
      },
      attemptsMade: 0,
    })) as { messageId: string; accepted: string[] };

    expect(sendMail).not.toHaveBeenCalled();
    expect(res.messageId).toMatch(/^<stub-.*@nodus\.local>$/);
    expect(res.accepted).toEqual(['info@partner.by', 'copy@partner.by']);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it('MAIL_TEST_REDIRECT (#464): перенаправляет реальную отправку в тестовый ящик и помечает тему', async () => {
    sendMail.mockResolvedValue({
      messageId: '<redir@passat.by>',
      accepted: ['qa@passat.by'],
      rejected: [],
    });
    const transport = new SmtpOutboxTransport(
      new MailReceptionConfig({
        NODE_ENV: 'development',
        MAIL_SMTP_HOST: 'smtp.test',
        MAIL_SMTP_USER: 'u',
        MAIL_SMTP_PASSWORD: 'p',
        MAIL_FROM_ADDRESS: 'chancery@passat.by',
        MAIL_TEST_REDIRECT: 'qa@passat.by',
      }),
      { run: async (cb: (tx: unknown) => Promise<void>) => cb({}) } as never,
      { emit: vi.fn() } as never,
      { get: vi.fn() } as never,
      { setContext() {}, info() {}, warn() {}, error() {} } as never,
    );
    const send = (transport as unknown as { send: (j: unknown) => Promise<unknown> }).send.bind(
      transport,
    );
    await send({ data: { ...JOB, cc: ['secret@partner.by'] }, attemptsMade: 0 });

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ['qa@passat.by'],
        subject: '[TEST → info@partner.by] Оферта',
      }),
    );
    expect(sendMail.mock.calls[0]![0]).not.toHaveProperty('cc');
  });
});
