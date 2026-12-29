import { lookup as dnsLookup } from 'node:dns';
import { Agent as HttpsAgent } from 'node:https';
import type { LookupOneOptions } from 'node:dns';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as webpush from 'web-push';
import {
  ErrorCode,
  isWebPushExcludedKind,
  type PushSubscriptionSummary,
  type PushVapidConfig,
  type UpsertPushSubscriptionBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { NotificationsRepository, type NotificationRow } from './notifications.repository.js';
import { NotificationsService } from './notifications.service.js';
import {
  buildDeclarativePushPayload,
  isPublicRoutableIp,
  isSafePushEndpoint,
} from './web-push-payload.js';
import { WEB_PUSH_TTL_SECONDS } from './web-push.constants.js';
import { WebPushPrivacyService } from './web-push-privacy.service.js';
import { WebPushRepository, type PushSubscriptionRecord } from './web-push.repository.js';

/** Токен переопределения функции отправки Web Push (для юнит-тестов без сети). */
export const WEB_PUSH_SENDER = Symbol('WEB_PUSH_SENDER');

/** Минимальный интерфейс отправки одного push-запроса (совместим с `web-push`). */
export type WebPushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: { TTL: number; urgency: 'high' | 'normal'; timeout: number; agent?: HttpsAgent },
) => Promise<unknown>;

/** Таймаут HTTP-запроса до push-сервиса (мс), чтобы медленный хост не держал воркер. */
const PUSH_TIMEOUT_MS = 10_000;
/** HTTP-коды протухшей или отозванной подписки, которую нужно удалить из БД (RFC 8030). */
const GONE_STATUS_CODES = new Set([404, 410]);
/** Значения `WEB_PUSH_ENABLED`, трактуемые как true (единообразно с `z.stringbool()` в `env.schema.ts`). */
const TRUTHY_ENV_VALUES = new Set(['true', '1', 'yes', 'on']);

export interface WebPushRuntimeConfig {
  enabled: boolean;
  publicKey: string | null;
  privateKey: string | null;
  subject: string | null;
  publicOrigin?: string;
}

/** Читает конфигурацию Web Push из `process.env` (при `WEB_PUSH_ENABLED` ≠ truthy — тишина, I11). */
export function readWebPushRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): WebPushRuntimeConfig {
  const rawEnabled = (env.WEB_PUSH_ENABLED ?? '').trim().toLowerCase();
  const enabled = TRUTHY_ENV_VALUES.has(rawEnabled);
  const publicKey = env.WEB_PUSH_VAPID_PUBLIC_KEY?.trim() || null;
  const privateKey = env.WEB_PUSH_VAPID_PRIVATE_KEY?.trim() || null;
  const subject = env.WEB_PUSH_VAPID_SUBJECT?.trim() || null;
  const publicOrigin = env.WEB_PUSH_PUBLIC_ORIGIN?.trim() || undefined;
  const ready = enabled && Boolean(publicKey) && Boolean(privateKey) && Boolean(subject);
  return { enabled: ready, publicKey: ready ? publicKey : null, privateKey, subject, publicOrigin };
}

/**
 * Создаёт `https.Agent` с DNS-проверкой IP перед TCP-подключением (защита от DNS rebinding, ADR-0064):
 * любой приватный, локальный, NAT64/6to4 или multicast IP отклоняется до установки сокета.
 */
export function createSafePushHttpsAgent(): HttpsAgent {
  return new HttpsAgent({
    keepAlive: true,
    maxSockets: 16,
    lookup(hostname, options, callback) {
      const opts = (typeof options === 'number' ? { family: options } : options) as
        (LookupOneOptions & { all?: boolean }) | undefined;
      dnsLookup(hostname, { ...opts, all: true }, (err, addresses) => {
        if (err) {
          callback(err, '', 4);
          return;
        }
        const safe = addresses.filter((entry) => isPublicRoutableIp(entry.address));
        if (safe.length === 0 || safe.length !== addresses.length) {
          callback(new Error('ERR_UNSAFE_PUSH_IP'), '', 4);
          return;
        }
        if (opts?.all) {
          (callback as unknown as (e: null, a: typeof safe) => void)(null, safe);
          return;
        }
        const first = safe[0]!;
        callback(null, first.address, first.family);
      });
    },
  });
}

/** Извлекает HTTP-код из ошибки библиотеки `web-push`. */
function extractPushStatusCode(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return null;
  const code = (error as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' ? code : null;
}

/** Проверяет, вызвана ли ошибка битым криптоключом подписки (такую запись нужно удалить). */
function isInvalidKeyError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /p256dh|auth|public key|point is not on curve|invalid key/i.test(error.message);
}

/** Допустимый формат UUID для идентификатора сессии Web Push. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Нормализует `sessionId` из access-JWT к нижнему регистру UUID либо `null`. */
function normalizeSessionId(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return UUID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Безопасное имя хоста endpoint для логов (без токена пути подписки). */
function endpointHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return 'unknown';
  }
}

/**
 * Сервис Web Push уведомлений (#1283, ADR-0064):
 * - строго уважает `WEB_PUSH_ENABLED=false` (I11: ноль внешних запросов без настройки VAPID);
 * - защищает от SSRF (`isSafePushEndpoint` allowlist + DNS-rebinding `https.Agent`) и IDOR;
 * - маскирует содержимое конфиденциальных писем и секретных проектов (`WebPushPrivacyService`);
 * - отправляет в стандарте Declarative Web Push (`web_push: 8030`) с `Urgency: high` для
 *   важных/высоких приоритетов и автоматически удаляет мёртвые подписки (`404`/`410`).
 */
@Injectable()
export class WebPushService {
  private readonly logger = new Logger(WebPushService.name);
  private readonly config: WebPushRuntimeConfig;
  private readonly sender: WebPushSender;
  private readonly httpsAgent: HttpsAgent;

  constructor(
    private readonly pushRepo: WebPushRepository,
    private readonly notificationsRepo: NotificationsRepository,
    private readonly notificationsService: NotificationsService,
    @Optional() private readonly privacy?: WebPushPrivacyService,
    @Optional() @Inject(WEB_PUSH_SENDER) customSender?: WebPushSender,
  ) {
    this.config = readWebPushRuntimeConfig();
    this.httpsAgent = createSafePushHttpsAgent();
    if (
      this.config.enabled &&
      this.config.subject &&
      this.config.publicKey &&
      this.config.privateKey
    ) {
      webpush.setVapidDetails(this.config.subject, this.config.publicKey, this.config.privateKey);
    }
    this.sender =
      customSender ?? ((sub, payload, options) => webpush.sendNotification(sub, payload, options));
  }

  /** Включён ли Web Push на сервере с валидными VAPID-ключами. */
  isConfigured(): boolean {
    return this.config.enabled;
  }

  /** Публичная конфигурация для браузера (без приватного ключа). */
  getPublicConfig(): PushVapidConfig {
    return {
      enabled: this.config.enabled,
      publicKey: this.config.publicKey,
    };
  }

  /** Список подключённых устройств пользователя без секретных ключей и полных endpoint. */
  async listSubscriptions(userId: string): Promise<PushSubscriptionSummary[]> {
    const rows = await this.pushRepo.listByUserId(userId);
    return rows.map((row) => ({
      id: row.id,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  /** Регистрирует или обновляет подписку браузера на push-уведомления с привязкой к сессии. */
  async upsertSubscription(
    userId: string,
    body: UpsertPushSubscriptionBody,
    sessionId?: string | null,
  ): Promise<PushSubscriptionSummary> {
    if (!this.config.enabled) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Web Push отключён на сервере');
    }
    if (!isSafePushEndpoint(body.endpoint)) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Недопустимый адрес push-сервиса (разрешены только официальные HTTPS-провайдеры)',
      );
    }
    const saved = await this.pushRepo.upsert(userId, {
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      userAgent: body.userAgent?.trim() || null,
      sessionId: normalizeSessionId(sessionId),
    });
    return {
      id: saved.id,
      userAgent: saved.userAgent,
      createdAt: saved.createdAt.toISOString(),
      updatedAt: saved.updatedAt.toISOString(),
    };
  }

  /** Удаляет подписку текущего устройства по `endpoint` (отключение в настройках / logout). */
  async deleteSubscription(userId: string, endpoint: string): Promise<{ deleted: number }> {
    const deleted = await this.pushRepo.deleteByEndpoint(userId, endpoint);
    return { deleted };
  }

  /** Удаляет подписку устройства по `id` строго у её владельца (удалённый отзыв устройства). */
  async deleteSubscriptionById(userId: string, id: string): Promise<{ deleted: number }> {
    const deleted = await this.pushRepo.deleteById(userId, id);
    if (deleted === 0) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Подписка устройства не найдена');
    }
    return { deleted };
  }

  /** Отзывает все push-подписки сотрудника (деактивация, `logout-all`, смена/сброс пароля). */
  async revokeAllForUser(userId: string): Promise<number> {
    return this.pushRepo.deleteAllByUserId(userId);
  }

  /** Отзывает push-подписки конкретной сессии (удалённый отзыв, logout или reuse-событие). */
  async revokeForSession(userId: string, sessionId: string): Promise<number> {
    const normalized = normalizeSessionId(sessionId);
    if (!normalized) return 0;
    return this.pushRepo.deleteBySessionId(userId, normalized);
  }

  /** Отзывает push-подписки списка отозванных сессий (при `allowReauth: true` — и legacy-строки без `sessionId`). */
  async revokeForSessions(
    userId: string,
    sessionIds: readonly string[],
    includeLegacyNull = true,
  ): Promise<number> {
    const normalized = sessionIds
      .map((id) => normalizeSessionId(id))
      .filter((id): id is string => id !== null);
    return this.pushRepo.deleteBySessionIds(userId, normalized, includeLegacyNull);
  }

  /**
   * Отправляет Web Push по живой строке журнала уведомлений (вызывается из `WebPushWorker`).
   * Никогда не бросает исключение наружу, чтобы сбой отдельного push-провайдера не ломал воркер.
   */
  async sendForNotification(row: NotificationRow, attempt: number): Promise<void> {
    if (!this.config.enabled) return;
    // Фоновый low-приоритет и исключённые типы (правки #1624, «скоро срок» #1676) не будят телефон.
    if (row.priority === 'low' || isWebPushExcludedKind(row.kind)) return;

    const allowed = await this.notificationsService.shouldDeliver(
      row.user_id,
      row.priority,
      undefined,
      { kind: row.kind, sourceType: row.source_type },
    );
    if (!allowed) return;

    const subscriptions = await this.pushRepo.listByUserId(row.user_id);
    if (subscriptions.length === 0) return;

    const [summary, actor, masked] = await Promise.all([
      this.notificationsService.summary(row.user_id),
      row.actor_id ? this.notificationsService.actorRef(row.actor_id) : Promise.resolve(null),
      // Fail-closed (ADR-0064): если сервис приватности не внедрён, содержимое маскируется.
      this.privacy ? this.privacy.shouldMask(row) : Promise.resolve(true),
    ]);

    const payloadJson = JSON.stringify(
      buildDeclarativePushPayload({
        row,
        actorName: actor?.displayName ?? null,
        actorAvatarUrl: actor?.avatarUrl ?? null,
        badgeCount: summary.attention,
        publicOrigin: this.config.publicOrigin,
        masked,
      }),
    );

    const urgency: 'high' | 'normal' =
      row.priority === 'urgent' || row.priority === 'high' ? 'high' : 'normal';

    const { delivered, staleIds } = await this.deliverToAll(subscriptions, payloadJson, urgency);

    if (staleIds.length > 0) {
      await this.pushRepo.deleteByIds(staleIds);
    }
    if (delivered > 0) {
      await this.notificationsRepo.recordDelivery(row.id, 'push', attempt);
    }
  }

  /** Параллельная отправка на все устройства пользователя с отловом протухших 404/410 и битых ключей. */
  private async deliverToAll(
    subscriptions: PushSubscriptionRecord[],
    payloadJson: string,
    urgency: 'high' | 'normal',
  ): Promise<{ delivered: number; staleIds: string[] }> {
    const staleIds: string[] = [];
    let delivered = 0;

    await Promise.allSettled(
      subscriptions.map(async (sub) => {
        if (!isSafePushEndpoint(sub.endpoint)) {
          staleIds.push(sub.id);
          return;
        }
        try {
          await this.sender(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payloadJson,
            {
              TTL: WEB_PUSH_TTL_SECONDS,
              urgency,
              timeout: PUSH_TIMEOUT_MS,
              agent: this.httpsAgent,
            },
          );
          delivered += 1;
        } catch (error) {
          const status = extractPushStatusCode(error);
          if ((status !== null && GONE_STATUS_CODES.has(status)) || isInvalidKeyError(error)) {
            staleIds.push(sub.id);
            return;
          }
          this.logger.warn(
            `Web Push не доставлен (host=${endpointHost(sub.endpoint)}, status=${status ?? 'network'})`,
          );
        }
      }),
    );

    return { delivered, staleIds };
  }
}
