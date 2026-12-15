import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  DIRECTORY_EVENTS,
  ErrorCode,
  type RequestPasswordResetDto,
  type RequestPasswordResetResponse,
} from '@nodus/contracts';

import { AuditRepository } from '../../core/audit/audit.repository.js';
import { PasswordService } from '../../core/crypto/password.service.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { renderSelfPasswordResetMail } from '../../core/mail/system-mail-templates.js';
import { SYSTEM_MAILER, type SystemMailer } from '../../core/ports/system-mailer.port.js';
import { InvitationsRepository } from './invitations.repository.js';
import { PasswordResetThrottleService } from './password-reset-throttle.service.js';

/** Срок жизни самостоятельной ссылки сброса пароля: 1 час (#1486, OWASP). */
export const SELF_RESET_TTL_MS = 60 * 60 * 1_000;
/** Минимальное время ответа 200 OK вне тестов для сглаживания timing side-channel. */
const DEFAULT_MIN_DURATION_MS = 100;
/** Опциональный DI-токен переопределения floor-тайминга (для тестов). */
export const PASSWORD_RESET_MIN_DURATION_MS = Symbol('PASSWORD_RESET_MIN_DURATION_MS');

/**
 * Самостоятельный сброс пароля по почте («Забыли пароль?», #1486, ADR-0054 O1).
 *
 * Гарантии безопасности:
 * - анти-enumeration: одинаковый `200 OK { accepted: true }` для `active`, `invited`,
 *   `deactivated`, несуществующего email и при срабатывании email-троттлинга;
 * - единая точка выхода с выравниванием времени (`minDurationMs`) поверх шагов 3–5;
 * - активные сессии, access-токены и WS НЕ разрываются при запросе (защита от DoS):
 *   эмитится `directory.user.password_reset_requested` без подписчиков отзыва;
 * - сырой токен живёт только в RAM процесса и отправляется в фоне после коммита.
 */
@Injectable()
export class PasswordResetRequestService implements OnModuleDestroy {
  /** Трекер фоновых отправок писем для чистого завершения в тестах и при остановке (Л1 C2). */
  private readonly pendingDeliveries = new Set<Promise<void>>();
  private readonly minDurationMs: number;

  constructor(
    private readonly invitations: InvitationsRepository,
    private readonly passwords: PasswordService,
    private readonly tx: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly audit: AuditRepository,
    private readonly throttle: PasswordResetThrottleService,
    @Inject(SYSTEM_MAILER) private readonly systemMailer: SystemMailer,
    private readonly logger: PinoLogger,
    @Optional() @Inject(PASSWORD_RESET_MIN_DURATION_MS) minDurationMs?: number,
  ) {
    this.logger.setContext(PasswordResetRequestService.name);
    this.minDurationMs =
      minDurationMs ?? (process.env.NODE_ENV === 'test' ? 0 : DEFAULT_MIN_DURATION_MS);
  }

  /** Обрабатывает публичный запрос сброса пароля с двухуровневым троттлингом и анти-enumeration. */
  async request(
    dto: RequestPasswordResetDto,
    meta: { ip: string; userAgent: string | null },
  ): Promise<RequestPasswordResetResponse> {
    // 1. Глобальная готовность системной почты (публично известна из GET /auth/capabilities).
    if (!this.systemMailer.isAvailable() || !this.systemMailer.publicUrl()) {
      throw new DomainException(
        ErrorCode.MAIL_NOT_CONFIGURED,
        'System mail is not configured for password reset',
      );
    }

    // 2. Жёсткий лимит по IP клиента (HTTP 429).
    if (!(await this.throttle.consumeIp(meta.ip))) {
      throw new DomainException(ErrorCode.RATE_LIMITED, 'Too many password reset requests');
    }

    // 3. Единая точка выхода с выравниванием времени (закрывает timing-оракул по email и статусу).
    const startedAt = Date.now();
    try {
      await this.processNeutralRequest(dto.email, meta);
    } finally {
      const elapsed = Date.now() - startedAt;
      const remaining = this.minDurationMs - elapsed;
      if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining));
      }
    }

    return { accepted: true };
  }

  /** Внутренний конвейер шагов 4–5 (всегда завершается без раскрытия существования учётки). */
  private async processNeutralRequest(
    rawEmail: string,
    meta: { ip: string; userAgent: string | null },
  ): Promise<void> {
    const email = rawEmail.trim().toLowerCase();

    // 4. Email-лимит (cooldown 120 с + 5/час) потребляется ДО проверки статуса юзера.
    if (!(await this.throttle.consumeEmail(email))) {
      return;
    }

    // 5. Выпуск 1-часового токена строго для `active` сотрудника.
    const user = await this.invitations.findUserByEmail(email);
    if (!user || user.status !== 'active') {
      return;
    }

    const issued = await this.tx.run(async (tx) => {
      const locked = await this.invitations.lockUser(user.id, tx);
      if (!locked || locked.status !== 'active') {
        return null;
      }
      await this.invitations.revokeActive(user.id, 'reset', tx);
      const token = this.passwords.generateSecureToken(32);
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const expiresAt = new Date(Date.now() + SELF_RESET_TTL_MS);
      await this.invitations.createToken(
        { userId: user.id, kind: 'reset', tokenHash, expiresAt, createdBy: null },
        tx,
      );
      await this.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.USER_PASSWORD_RESET_REQUESTED,
        { userId: user.id },
        { actorId: null, aggregateType: 'user', aggregateId: user.id },
      );
      return { token, expiresAt };
    });

    if (!issued) return;

    // Аудит пишется после коммита (сбой аудита не ломает выдачу ссылки и не раскрывает статус).
    try {
      await this.audit.append({
        actorId: null,
        action: 'directory.user.password_reset_requested',
        entityType: 'user',
        entityId: user.id,
        ip: meta.ip,
        userAgent: meta.userAgent ?? undefined,
        details: { path: '/api/v1/password-resets/request' },
      });
    } catch (error) {
      this.logger.warn(
        { err: error, userId: user.id },
        'Не удалось записать аудит запроса сброса пароля',
      );
    }

    // Фоновая отправка письма: время ответа HTTP не зависит от задержек SMTP.
    const baseUrl = this.systemMailer.publicUrl();
    if (!baseUrl) return;
    const rendered = renderSelfPasswordResetMail({
      recipientName: user.displayName,
      actionUrl: `${baseUrl}/reset/${issued.token}`,
      expiresAt: issued.expiresAt,
    });
    const delivery = this.systemMailer
      .send({
        kind: 'self_password_reset',
        to: user.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      })
      .then(() => undefined)
      .catch(() => undefined);

    this.pendingDeliveries.add(delivery);
    void delivery.finally(() => this.pendingDeliveries.delete(delivery));
  }

  /** Ожидает завершение всех фоновых отправок (для детерминированных тестов и shutdown). */
  async flushPendingDeliveries(): Promise<void> {
    if (this.pendingDeliveries.size === 0) return;
    await Promise.allSettled([...this.pendingDeliveries]);
  }

  async onModuleDestroy(): Promise<void> {
    await this.flushPendingDeliveries();
  }
}
