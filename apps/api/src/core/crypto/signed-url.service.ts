import { createHmac, timingSafeEqual } from 'node:crypto';

import { Injectable, Optional } from '@nestjs/common';

import { contentResourceId } from './content-resource.js';

const DEFAULT_TTL_SECONDS = 86_400; // 24 ч
/** Короткий срок жизни подписанной ссылки для редактируемых документов, ONLYOFFICE и CSV (SEC-07). */
export const DOCUMENT_URL_TTL_SECONDS = 1_800; // 30 мин

/** Бакет округления exp (#150): по умолчанию 1 час (ссылка стабильна на
 *  рефечах, но не раздувает TTL приватных файлов). */
const EXP_BUCKET_SECONDS = 3_600;
/** Суточный бакет (24 ч, #1431) — явный opt-in строго для неизменяемых
 *  аватарок, стикеров и миниатюр, чтобы кэш браузера не сбрасывался каждый час. */
export const IMMUTABLE_MEDIA_BUCKET_SECONDS = 86_400;
/** Бакет округления для коротких документных ссылок (5 мин): ссылка стабильна на рефечах, но не раздувается. */
const SHORT_EXP_BUCKET_SECONDS = 300;

/**
 * Подпись ссылок отдачи файлов (ADR-0013): GET /files/:id/content открывается
 * из <img>/«скачать»/новой вкладки, которые не умеют Authorization-заголовок.
 * HMAC-SHA256(`${resourceId}:${exp}`) c STORAGE_URL_SECRET — короткая виза на
 * просмотр: права проверены при выдаче ссылки (лента сообщений требует членства),
 * подпись не является учётной записью и не даёт ничего, кроме этого файла.
 * Ресурс подписи — id файла (± версия, флаг office), см. `contentResourceId`.
 * TTL 24 ч: кэш браузера живёт сутки, рефечи ленты перевыпускают ссылки.
 */
@Injectable()
export class SignedUrlService {
  private readonly secret: string;
  private readonly ttlSeconds: number;

  /**
   * @Optional: параметр НЕ для DI (Nest иначе попытается его резолвить) —
   * значение подставляется дефолтом; тесты передают своё окружение явно.
   */
  constructor(@Optional() env: NodeJS.ProcessEnv = process.env) {
    const secret = env.STORAGE_URL_SECRET;
    if (!secret || secret.length < 32) {
      // Дублирует validateEnv для тестов, где сервис создаётся напрямую.
      throw new Error('STORAGE_URL_SECRET не задан (минимум 32 символа)');
    }
    this.secret = secret;
    const ttl = Number(env.STORAGE_URL_TTL_SECONDS ?? DEFAULT_TTL_SECONDS);
    this.ttlSeconds = Number.isFinite(ttl) && ttl >= 60 ? ttl : DEFAULT_TTL_SECONDS;
  }

  /** Относительный URL контента файла для DTO вложений (same-origin — без CORS).
   *  `office: true` — ветка нормализации UTF-8+BOM для ONLYOFFICE: флаг входит
   *  в подписываемый ресурс (#1007).
   *  `version` — закрепляет версию `?v=N` в подписи (SEC-07: старая ссылка не
   *  раскроет новые версии документа после исключения пользователя).
   *  `ttlSeconds` — укороченный срок жизни для документов/CSV (30 мин), тогда
   *  как медиа-кэш по умолчанию сохраняет 24 ч (ADR-0013).
   *  `bucketSeconds` — явный бакет округления `exp` (например, 24 ч для
   *  неизменяемых аватарок/стикеров/миниатюр; всегда ограничен `<= ttl`). */
  fileContentUrl(
    fileId: string,
    options: {
      office?: boolean;
      version?: number;
      ttlSeconds?: number;
      bucketSeconds?: number;
    } = {},
  ): string {
    const resourceId = contentResourceId(fileId, {
      version: options.version,
      office: options.office,
    });
    const { exp, sig } = this.sign(resourceId, options.ttlSeconds, options.bucketSeconds);
    const v = options.version !== undefined ? `v=${options.version}&` : '';
    const office = options.office ? '&office=1' : '';
    return `/api/v1/files/${fileId}/content?${v}exp=${exp}&sig=${sig}${office}`;
  }

  /** URL КОНКРЕТНОЙ версии (history просмотрщика, #138): ресурс подписи —
   * `${fileId}:v{N}`, с коротким документным TTL (SEC-07). */
  fileVersionUrl(fileId: string, version: number): string {
    const ttl = Math.min(this.ttlSeconds, DOCUMENT_URL_TTL_SECONDS);
    const { exp, sig } = this.sign(contentResourceId(fileId, { version }), ttl);
    return `/api/v1/files/${fileId}/content?v=${version}&exp=${exp}&sig=${sig}`;
  }

  /** URL производной файла (конвейер #139): подпись детерминирована от
   * (fileId, kind) — ссылка выдаётся в DTO без похода в БД; короткий
   * документный TTL (SEC-07). */
  fileDerivativeUrl(fileId: string, kind: 'pdf'): string {
    const ttl = Math.min(this.ttlSeconds, DOCUMENT_URL_TTL_SECONDS);
    const { exp, sig } = this.sign(`${fileId}:deriv:${kind}`, ttl);
    return `/api/v1/files/${fileId}/derivative/${kind}?exp=${exp}&sig=${sig}`;
  }

  sign(
    resourceId: string,
    overrideTtlSeconds?: number,
    overrideBucketSeconds?: number,
  ): { exp: number; sig: string } {
    // По умолчанию бакет 1 ч (не раздувает TTL приватных вложений и кастомный
    // STORAGE_URL_TTL_SECONDS). Суточный бакет (24 ч) включается только явным
    // `overrideBucketSeconds` для неизменяемых аватарок/стикеров/миниатюр и
    // всегда ограничен `<= ttl`. Короткий документный TTL (SEC-07) — 5-мин бакет.
    const ttl =
      overrideTtlSeconds !== undefined && overrideTtlSeconds >= 60
        ? Math.min(overrideTtlSeconds, this.ttlSeconds)
        : this.ttlSeconds;
    const requestedBucket =
      overrideBucketSeconds !== undefined && overrideBucketSeconds >= 60
        ? overrideBucketSeconds
        : EXP_BUCKET_SECONDS;
    const bucket =
      overrideTtlSeconds !== undefined && ttl < EXP_BUCKET_SECONDS
        ? Math.min(SHORT_EXP_BUCKET_SECONDS, ttl)
        : Math.min(requestedBucket, ttl);
    const exp = Math.ceil((Date.now() / 1000 + ttl) / bucket) * bucket;
    return { exp, sig: this.hmac(resourceId, exp) };
  }

  /** Подпись валидна и не истекла (сравнение константное по времени). */
  verify(resourceId: string, exp: number, sig: string): boolean {
    if (!Number.isSafeInteger(exp) || exp <= Math.floor(Date.now() / 1000)) {
      return false;
    }
    if (!/^[0-9a-f]{64}$/.test(sig)) return false;
    const expected = Buffer.from(this.hmac(resourceId, exp), 'hex');
    const given = Buffer.from(sig, 'hex');
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  private hmac(resourceId: string, exp: number): string {
    return createHmac('sha256', this.secret).update(`${resourceId}:${exp}`).digest('hex');
  }
}
