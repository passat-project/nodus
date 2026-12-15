import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import type { SentMessageInfo, Transporter } from 'nodemailer';
import { PinoLogger } from 'nestjs-pino';
import type { MailDeliveryStatus } from '@nodus/contracts';

import type { SystemMailer, SystemMailMessage } from '../ports/system-mailer.port.js';
import { CORE_MAIL_CONFIG, type CoreMailConfig } from './core-mail.config.js';
import {
  applyNonProdRedirect,
  classifySmtpError,
  extractSmtpErrorMeta,
  sanitizeMailHeader,
  SmtpClientFactory,
  SYSTEM_SMTP_TIMEOUTS,
} from './smtp-client.factory.js';

/** Общий верхний предел ожидания отправки системного письма (10 с, #991). */
const DEFAULT_SEND_TIMEOUT_MS = 10_000;
/** Максимум одновременных SMTP-соединений к корпоративному серверу (защита от 421 Kerio). */
const MAX_CONCURRENT_SENDS = 5;
/** Потолок очереди ожидания в памяти (защита RAM при всплеске фоновых запросов). */
const MAX_QUEUED_SENDS = 50;
/** Опциональный DI-токен переопределения таймаута отправки (для unit-тестов). */
export const SYSTEM_MAIL_SEND_TIMEOUT_MS = Symbol('SYSTEM_MAIL_SEND_TIMEOUT_MS');

/** Элемент очереди ожидания слота SMTP-семафора. */
interface QueueWaiter {
  grant: () => void;
  abort: (err: Error) => void;
}

/** Извлекает домен получателя для безопасного логирования без полного PII и токенов. */
function recipientDomainOf(email: string): string {
  const at = email.lastIndexOf('@');
  return at >= 0 ? email.slice(at + 1).toLowerCase() : 'unknown';
}

/** Преобразует элементы `info.accepted`/`info.rejected` nodemailer к списку строк. */
function normalizeAddressList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object' && 'address' in item) {
      return String((item as { address: unknown }).address);
    }
    return String(item);
  });
}

/**
 * Реализация порта `SYSTEM_MAILER` поверх служебного робот-ящика (`SYSTEM_MAIL_*`, #991).
 *
 * Гарантии безопасности (ADR-0054 §8):
 * - сырые токены, ссылки, HTML/text и пароли SMTP НИКОГДА не попадают в логи Pino;
 * - вне прода письма физически не уходят без `MAIL_TEST_REDIRECT` или `MAIL_SMTP_ALLOW_REAL=true`;
 * - отказ/таймаут SMTP не бросает исключение наружу, а возвращает `MailDeliveryStatus`.
 */
@Injectable()
export class SystemMailerService implements SystemMailer, OnModuleDestroy {
  private transporter: Transporter | null = null;
  private readonly sendTimeoutMs: number;
  private inFlight = 0;
  private readonly waitQueue: QueueWaiter[] = [];

  constructor(
    @Inject(CORE_MAIL_CONFIG) private readonly config: CoreMailConfig,
    private readonly smtpFactory: SmtpClientFactory,
    private readonly logger: PinoLogger,
    @Optional() @Inject(SYSTEM_MAIL_SEND_TIMEOUT_MS) sendTimeoutMs?: number,
  ) {
    this.logger.setContext(SystemMailerService.name);
    this.sendTimeoutMs = sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS;
  }

  isAvailable(): boolean {
    return this.config.isSystemAvailable;
  }

  publicUrl(): string | null {
    return this.config.appPublicUrl;
  }

  async send(message: SystemMailMessage): Promise<MailDeliveryStatus> {
    if (!this.config.isSystemAvailable) {
      return { status: 'not_configured' };
    }

    const recipientDomain = recipientDomainOf(message.to);
    if (this.config.useSafeStub) {
      this.logger.warn(
        { profile: 'system', kind: message.kind, recipientDomain },
        'Системная почта в безопасном stub-режиме: отправка имитирована без выхода в сеть',
      );
      return { status: 'stub' };
    }

    const smtp = this.config.systemSmtp;
    const fromAddress = this.config.systemFromAddress;
    if (!smtp || !fromAddress) {
      return { status: 'not_configured' };
    }

    const routed = applyNonProdRedirect({
      isProduction: this.config.isProduction,
      testRedirectTo: this.config.testRedirectTo,
      to: [message.to],
      subject: message.subject,
    });
    if (routed.to.length === 0) {
      return { status: 'failed', reasonCode: 'smtp_rejected' };
    }

    const deadline = Date.now() + this.sendTimeoutMs;
    let slotAcquired = false;
    let slotDelegated = false;
    try {
      await this.acquireSlot(deadline);
      slotAcquired = true;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw this.makeTimeoutError('System mail send timeout');
      }

      const transporter = this.getTransporter(smtp);
      const sendPromise = transporter.sendMail({
        from: {
          name: sanitizeMailHeader(this.config.systemFromName),
          address: sanitizeMailHeader(fromAddress),
        },
        ...(this.config.systemReplyTo
          ? { replyTo: sanitizeMailHeader(this.config.systemReplyTo) }
          : {}),
        to: routed.to,
        subject: routed.subject,
        text: message.text,
        html: message.html,
      }) as Promise<SentMessageInfo>;
      // Слот освобождается строго при фактическом завершении сокета sendMail, а не по
      // withTimeout: иначе зависшие сокеты вызвали бы каскад новых TCP/TLS-соединений к SMTP.
      slotDelegated = true;
      void sendPromise
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => {
          this.releaseSlot();
        });

      const info = await this.withTimeout(sendPromise, remainingMs);
      const accepted = normalizeAddressList(info?.accepted);
      const rejected = normalizeAddressList(info?.rejected);
      if (rejected.length > 0 && accepted.length === 0) {
        this.logger.warn(
          { profile: 'system', kind: message.kind, recipientDomain, reasonCode: 'smtp_rejected' },
          'Системное письмо отклонено SMTP-сервером',
        );
        return { status: 'failed', reasonCode: 'smtp_rejected' };
      }

      this.logger.info(
        { profile: 'system', kind: message.kind, recipientDomain },
        'Системное письмо отправлено',
      );
      return { status: 'sent' };
    } catch (error) {
      const reasonCode = classifySmtpError(error);
      const meta = extractSmtpErrorMeta(error);
      // Никогда не передаём raw `err` — он может нести SMTP-транскрипт или секреты.
      this.logger.error(
        {
          profile: 'system',
          kind: message.kind,
          recipientDomain,
          reasonCode,
          ...meta,
        },
        'Ошибка отправки системного письма',
      );
      return { status: 'failed', reasonCode };
    } finally {
      if (slotAcquired && !slotDelegated) this.releaseSlot();
    }
  }

  private getTransporter(smtp: NonNullable<CoreMailConfig['systemSmtp']>): Transporter {
    this.transporter ??= this.smtpFactory.createTransport(smtp, SYSTEM_SMTP_TIMEOUTS);
    return this.transporter;
  }

  /** Создаёт типизированную ошибку таймаута отправки системной почты. */
  private makeTimeoutError(message: string): Error {
    const err = new Error(message);
    err.name = 'SystemMailTimeoutError';
    return err;
  }

  /**
   * Захватывает слот параллельной SMTP-отправки с учётом общего дедлайна и потолка очереди.
   * Не даёт всплеску сбросов открыть десятки параллельных TLS-сессий к корпоративному серверу.
   */
  private acquireSlot(deadline: number): Promise<void> {
    if (this.inFlight < MAX_CONCURRENT_SENDS) {
      this.inFlight += 1;
      return Promise.resolve();
    }
    if (this.waitQueue.length >= MAX_QUEUED_SENDS) {
      return Promise.reject(this.makeTimeoutError('System mail queue is full'));
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return Promise.reject(this.makeTimeoutError('System mail queue timeout'));
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: QueueWaiter = {
        grant: () => {
          clearTimeout(timer);
          resolve();
        },
        abort: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        const idx = this.waitQueue.indexOf(waiter);
        if (idx >= 0) this.waitQueue.splice(idx, 1);
        reject(this.makeTimeoutError('System mail queue timeout'));
      }, remainingMs);
      this.waitQueue.push(waiter);
    });
  }

  /** Освобождает слот SMTP-семафора или передаёт его следующему ожидающему письму. */
  private releaseSlot(): void {
    const next = this.waitQueue.shift();
    if (next) {
      next.grant();
      return;
    }
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  /** Ограничивает суммарное время отправки письма сверху (защита от зависшего сокета). */
  private withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(this.makeTimeoutError('System mail send timeout'));
      }, timeoutMs);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  onModuleDestroy(): void {
    const shutdownErr = this.makeTimeoutError('System mail service destroyed');
    while (this.waitQueue.length > 0) {
      this.waitQueue.shift()?.abort(shutdownErr);
    }
    this.transporter?.close();
    this.transporter = null;
  }
}
