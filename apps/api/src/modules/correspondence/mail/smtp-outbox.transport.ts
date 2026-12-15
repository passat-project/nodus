import { randomUUID } from 'node:crypto';

import {
  Inject,
  Injectable,
  Optional,
  type InjectionToken,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { SentMessageInfo, Transporter } from 'nodemailer';
import { PinoLogger } from 'nestjs-pino';

import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  applyNonProdRedirect,
  CORRESPONDENCE_SMTP_TIMEOUTS,
  sanitizeMailHeader,
  sanitizeMailHeaders,
  SmtpClientFactory,
} from '../../../core/mail/smtp-client.factory.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { MAIL_RECEPTION_CONFIG, type MailReceptionConfig } from './mail-reception.config.js';

export const SMTP_OUTBOX_QUEUE = 'correspondence-mail-outbox';
/** Токен обратных вызовов после результата SMTP-отправки (#464). */
export const SMTP_OUTBOX_CALLBACKS: InjectionToken = 'SMTP_OUTBOX_CALLBACKS';
const PREFIX = 'nodus';
/** Вложение отправки: 50 МБ (сверх — провал, Р7). */
const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;
/** Повторы 4xx: 5 попыток, экспоненциально от 60 с. */
const SMTP_ATTEMPTS = 5;
const SMTP_BACKOFF_MS = 60_000;

/** Задание исходящей почты (#56, Р7; кладёт #464 — окно отправки). */
export interface SmtpOutboxJob {
  /** Карточка письма-источника (событие провала, запись Message-ID — #464). */
  letterId?: string;
  /** Инициатор отправки (для истории переходов подтверждения/возврата, #464). */
  actorId?: string;
  to: string[];
  /** Адресаты в копии (#464). */
  cc?: string[];
  subject: string;
  text: string;
  html?: string;
  /** Файлы письма (FILE_STORAGE) как вложения. */
  attachmentFileIds: string[];
  /** id офисных файлов, для которых предпочтительно приложить PDF-производную (#464). */
  preferPdfFileIds?: string[];
  /** Дополнительные заголовки конверта (References, In-Reply-To — #464). */
  headers?: Record<string, string>;
}

export interface SmtpSendResult {
  messageId: string;
  accepted: string[];
  rejected: string[];
}

/** Обратные вызовы исхода отправки для смены стадии исходящего письма (#464). */
export interface SmtpOutboxCallbacks {
  onSent(job: SmtpOutboxJob, result: SmtpSendResult): Promise<void>;
  onFailed(job: SmtpOutboxJob, errorMessage: string): Promise<void>;
}

/**
 * SMTP-транспорт с очередью и повторами (ADR-0035, Р7; #464): BullMQ
 * `correspondence-mail-outbox` (jobId-идемпотентность), nodemailer 587
 * STARTTLS (465 непригоден — диагностика 23.10), From — общий ящик.
 * Вне прода включается защита от отправки реальным контрагентам:
 * `MAIL_SMTP_MODE=stub`, либо переадресация на `MAIL_TEST_REDIRECT`.
 * 4xx/сеть — повторы ×5 (backoff 60 с ×2ⁿ); 5xx — провал сразу с событием
 * `correspondence.letter_send_failed` и возвратом в «Готово к отправке».
 */
@Injectable()
export class SmtpOutboxTransport implements OnModuleInit, OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<SmtpOutboxJob>;
  private workerConnection?: Redis;
  private worker?: Worker<SmtpOutboxJob>;
  private transporter: Transporter | null = null;

  private readonly smtpClientFactory: SmtpClientFactory;

  constructor(
    @Inject(MAIL_RECEPTION_CONFIG) private readonly config: MailReceptionConfig,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly logger: PinoLogger,
    @Optional() @Inject(SMTP_OUTBOX_CALLBACKS) private readonly callbacks?: SmtpOutboxCallbacks,
    @Optional() smtpClientFactory?: SmtpClientFactory,
  ) {
    this.logger.setContext(SmtpOutboxTransport.name);
    this.smtpClientFactory = smtpClientFactory ?? new SmtpClientFactory();
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(url, 'api:bull:mail-outbox', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue<SmtpOutboxJob>(SMTP_OUTBOX_QUEUE, {
      connection: this.connection,
      prefix: PREFIX,
    });
  }

  /** Готов ли транспорт: рубильник (проверяет вызывающий) и env SMTP/stub. */
  get envReady(): boolean {
    return this.config.smtpReady;
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.workerConnection = createRedisClient(
      url,
      'api:bull:mail-outbox:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<SmtpOutboxJob>(SMTP_OUTBOX_QUEUE, (job) => this.send(job), {
      connection: this.workerConnection,
      prefix: PREFIX,
      concurrency: 1,
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка соединения воркера исходящей почты');
    });
    this.worker.on('failed', (job, error) => {
      // Для UnrecoverableError событие и колбэк уже вызваны внутри send().
      if (error instanceof UnrecoverableError) return;
      if (job && job.attemptsMade >= (job.opts.attempts ?? SMTP_ATTEMPTS)) {
        void this.reportFailure(job.data, error);
      }
    });
  }

  /** Идемпотентность — jobId: один и тот же ключ не создаёт вторую отправку. */
  async enqueue(job: SmtpOutboxJob, jobId: string = randomUUID()): Promise<void> {
    await this.queue.add('send', job, {
      jobId,
      attempts: SMTP_ATTEMPTS,
      backoff: { type: 'exponential', delay: SMTP_BACKOFF_MS },
      removeOnComplete: 20,
      removeOnFail: 100,
    });
  }

  private transport(): Transporter {
    if (!this.config.smtp) throw new Error('SMTP не настроен (MAIL_SMTP_*)');
    this.transporter ??= this.smtpClientFactory.createTransport(
      { ...this.config.smtp, requireTls: false },
      CORRESPONDENCE_SMTP_TIMEOUTS,
    );
    return this.transporter;
  }

  /** Отправка: файлы — stream→буфер (воркер фоновый), офисные при наличии
   *  PDF-производной уходят в PDF; 5xx — безнадёжно (событие сразу и discard
   *  без повторов), остальное — бросок на повтор BullMQ. */
  private async send(bullJob: Job<SmtpOutboxJob>): Promise<SmtpSendResult> {
    const job = bullJob.data;
    const attempt = bullJob.attemptsMade;
    try {
      const preferPdf = new Set(job.preferPdfFileIds ?? []);
      const attachments = [];
      let totalAttachmentBytes = 0;
      for (const fileId of job.attachmentFileIds) {
        const derivative = preferPdf.has(fileId)
          ? await this.storage.getDerivative?.(fileId, 'pdf')
          : null;
        const content = derivative ?? (await this.storage.get(fileId));
        if (!content) throw new Error(`Файл вложения не найден: ${fileId}`);
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        try {
          if (
            content.size > ATTACHMENT_MAX_BYTES ||
            totalAttachmentBytes + content.size > ATTACHMENT_MAX_BYTES
          ) {
            throw Object.assign(new Error(`Вложение больше ${ATTACHMENT_MAX_BYTES} байт`), {
              permanent: true,
            });
          }
          for await (const raw of content.stream) {
            const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
            totalBytes += buf.byteLength;
            totalAttachmentBytes += buf.byteLength;
            if (totalBytes > ATTACHMENT_MAX_BYTES || totalAttachmentBytes > ATTACHMENT_MAX_BYTES) {
              throw Object.assign(new Error(`Вложение больше ${ATTACHMENT_MAX_BYTES} байт`), {
                permanent: true,
              });
            }
            chunks.push(buf);
          }
        } finally {
          content.stream.destroy();
        }
        attachments.push({
          filename: sanitizeMailHeader(content.name),
          contentType: sanitizeMailHeader(content.mime),
          content: Buffer.concat(chunks),
        });
      }

      let result: SmtpSendResult;
      if (this.config.useSafeStub) {
        // Безопасная заглушка вне прода (#464): письмо не уходит наружу.
        const messageId = `<stub-${randomUUID()}@nodus.local>`;
        this.logger.warn(
          { letterId: job.letterId ?? null, to: job.to, cc: job.cc ?? [], messageId },
          'SMTP в безопасном stub-режиме: отправка имитирована без выхода в сеть',
        );
        result = { messageId, accepted: [...job.to, ...(job.cc ?? [])], rejected: [] };
      } else {
        const routed = applyNonProdRedirect({
          isProduction: this.config.isProduction,
          testRedirectTo: this.config.testRedirectTo,
          to: job.to,
          cc: job.cc,
          subject: job.subject,
        });
        const info = (await this.transport().sendMail({
          from: sanitizeMailHeader(this.config.fromAddress!),
          to: routed.to,
          ...(routed.cc ? { cc: routed.cc } : {}),
          subject: routed.subject,
          text: job.text,
          html: job.html,
          headers: sanitizeMailHeaders(job.headers),
          attachments,
        })) as SentMessageInfo;
        this.logger.info(
          { to: routed.to, messageId: info.messageId, attempt },
          'Исходящее отправлено',
        );
        result = {
          messageId: info.messageId,
          accepted: info.accepted?.map(String) ?? [],
          rejected: info.rejected?.map(String) ?? [],
        };
      }

      if (this.callbacks) {
        // DATA-11: email уже ушёл — повторяем запись в БД до 3 раз без повторной
        // отправки SMTP, чтобы транзиентный сбой БД не оставил письмо в «Отправляется».
        await this.runCallbackWithRetry(
          () => this.callbacks!.onSent(job, result),
          { letterId: job.letterId ?? null, messageId: result.messageId },
          'Ошибка пост-обработки отправки',
        );
      }
      return result;
    } catch (error) {
      const responseCode = (error as { responseCode?: number }).responseCode ?? 0;
      // 5xx — окончательный отказ сервера: повторы бессмысленны (Р7) —
      // событие провала сразу и в failed БЕЗ повторов штатным механизмом
      // BullMQ (UnrecoverableError; moveToFailed требует lock-токен задания
      // и с константой возвращает «Lock is not owned» — код-ревью #56).
      if (responseCode >= 500 || (error as { permanent?: boolean }).permanent) {
        await this.reportFailure(job, error);
        throw new UnrecoverableError('SMTP 5xx — без повторов');
      }
      throw error;
    }
  }

  /** Финальный провал — доменное событие и возврат письма в «Готово к отправке». */
  private async reportFailure(job: SmtpOutboxJob, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const trimmed = message.slice(0, 200);
    // Лог без содержимого письма (security-ревью #56): только адреса и контекст.
    this.logger.error(
      { err: error, letterId: job.letterId ?? null, to: job.to },
      'Исходящее не отправлено',
    );
    if (this.callbacks) {
      await this.runCallbackWithRetry(
        () => this.callbacks!.onFailed(job, trimmed),
        { letterId: job.letterId ?? null },
        'Ошибка возврата при провале SMTP',
      );
    }
    await this.txRunner
      .run(async (tx) => {
        await this.eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_SEND_FAILED,
          { letterId: job.letterId ?? null, error: trimmed },
          ...(job.letterId
            ? [{ aggregateType: 'letter' as const, aggregateId: job.letterId }]
            : []),
        );
      })
      .catch(() => undefined);
  }

  /**
   * Повторяет пост-обработку SMTP в БД до 3 раз с короткой паузой (DATA-11):
   * письмо уже ушло по сети, поэтому нельзя перезапускать само SMTP-задание,
   * но транзиентный сбой БД не должен оставлять письмо в «Отправляется».
   */
  private async runCallbackWithRetry(
    fn: () => Promise<void>,
    meta: Record<string, unknown>,
    message: string,
  ): Promise<void> {
    const delays = [0, 200, 600];
    let lastError: unknown;
    for (const delay of delays) {
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      try {
        await fn();
        return;
      } catch (err) {
        lastError = err;
      }
    }
    this.logger.error({ err: lastError, ...meta }, message);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue.close();
    this.transporter?.close();
    this.workerConnection?.disconnect();
    this.connection.disconnect();
  }
}
