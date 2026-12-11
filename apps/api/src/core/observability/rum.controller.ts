import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { rumBatchSchema, type AuthUser, type RumBatch } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { GetUser } from '../decorators/get-user.decorator.js';
import { ApiErrors } from '../openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../pipes/zod-validation.pipe.js';

/** Окно персонального антифлуд-лимита приёма RUM-батчей (1 минута). */
const RUM_RATE_WINDOW_MS = 60_000;
/** Максимум RUM-батчей от одного пользователя в минуту (защита от log-flooding). */
const RUM_MAX_BATCHES_PER_MINUTE = 30;
/** Верхний предел числа активных ключей в карте антифлуда (защита памяти). */
const MAX_RATE_BUCKETS = 2_000;
/** Сегменты маршрутов, за которыми могут идти одноразовые токены (#101, ADR-0054 §8). */
const TOKEN_ROUTE_PREFIX_RE = /^(\/(?:invite|reset|invitations|password-resets))\/[^/]+/i;
/** Длинные сегменты высокой энтропии (≥ 24 символов), подлежащие маскированию в логах. */
const LONG_OPAQUE_SEGMENT_RE = /\/[a-zA-Z0-9_-]{24,}(?=\/|$)/g;

/** Defense-in-depth: маскирует одноразовые токены и длинные непрозрачные сегменты перед записью в pino-лог. */
export function sanitizeRumRouteForLog(route: string): string {
  return route
    .replace(TOKEN_ROUTE_PREFIX_RE, '$1/:token')
    .replace(LONG_OPAQUE_SEGMENT_RE, '/:token');
}

interface RateBucket {
  count: number;
  resetAt: number;
}

/**
 * Self-hosted приёмник браузерных метрик реального опыта (RUM: INP, LCP, CLS, LOAF, #1432, I11).
 * Доступен только авторизованным сотрудникам (под глобальным `JwtAuthGuard`), не пишет в БД
 * и не зашумляет аудит — только структурированный pino-лог для последующей диагностики.
 */
@ApiTags('observability')
@ApiBearerAuth()
@Controller('observability')
export class RumController {
  private readonly rateBuckets = new Map<string, RateBucket>();

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(RumController.name);
  }

  /** Принимает компактный батч клиентских метрик Web Vitals и пишет их в структурированный лог. */
  @Post('rum')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Отправка браузерных метрик производительности (self-hosted RUM)' })
  @ApiNoContentResponse({ description: 'Метрики приняты' })
  @ApiErrors(400, 401)
  ingestRum(
    @GetUser() user: AuthUser,
    @Body({
      schema: rumBatchSchema,
      pipes: [new ZodValidationPipe(rumBatchSchema)],
    })
    batch: RumBatch,
  ): void {
    if (!this.allowUserBatch(user.id)) {
      return;
    }

    for (const metric of batch.metrics) {
      this.logger.info(
        {
          event: 'web_rum_metric',
          userId: user.id,
          metric: metric.name,
          value: Math.round(metric.value * 100) / 100,
          rating: metric.rating,
          route: sanitizeRumRouteForLog(metric.route),
          ...(metric.target ? { target: metric.target } : {}),
        },
        'Браузерная метрика производительности (RUM)',
      );
    }
  }

  /** Персональный in-memory лимитер батчей RUM для защиты логов от флуда. */
  private allowUserBatch(userId: string): boolean {
    const now = Date.now();
    if (this.rateBuckets.size >= MAX_RATE_BUCKETS) {
      for (const [key, bucket] of this.rateBuckets) {
        if (bucket.resetAt <= now) {
          this.rateBuckets.delete(key);
        }
      }
      if (this.rateBuckets.size >= MAX_RATE_BUCKETS) {
        this.rateBuckets.clear();
      }
    }

    const existing = this.rateBuckets.get(userId);
    if (!existing || existing.resetAt <= now) {
      this.rateBuckets.set(userId, { count: 1, resetAt: now + RUM_RATE_WINDOW_MS });
      return true;
    }
    if (existing.count >= RUM_MAX_BATCHES_PER_MINUTE) {
      return false;
    }
    existing.count += 1;
    return true;
  }
}
