import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { AuthUser, SearchHint, SearchMode, SearchRequest } from '@nodus/contracts';

import { PrismaService } from '../../core/database/prisma.service.js';

/** Значение колонки `search_queries.hint`: штатные подсказки ответа + технические маркеры `timeout` (#1774) и `layout_switched` (#1807). */
export type SearchAnalyticsHint = SearchHint | 'timeout' | 'layout_switched';

/** Разбирает границу периода (`YYYY-MM-DD` или полный ISO-момент из UI-фильтра) в валидную `Date` или `null`. */
function parseAnalyticsDate(raw?: string): Date | null {
  if (!raw) return null;
  const parsed = raw.includes('T') ? new Date(raw) : new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Аналитика поиска (#952, Р13): один заход на `GET /search`, запись
 * best-effort после ответа — ошибка журнала не ломает выдачу. Клики не
 * пишутся (нужен `queryId`+мутация, отдельная задача); экрана аналитики нет,
 * чтение — только БД, текст запроса в логи не попадает (персонально
 * чувствительный), хранение 90 дней и чистка — README модуля.
 */
@Injectable()
export class SearchAnalyticsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SearchAnalyticsRepository.name);
  }

  /** Не ждём: ответ пользователю уже сформирован; пишет режим (`mode`), `tookMs` и `hint` (вкл. `timeout`) без утечки в логи. */
  record(
    actor: AuthUser,
    request: SearchRequest,
    result: { total: number; tookMs: number; hint: SearchAnalyticsHint | null; mode: SearchMode },
  ): void {
    this.prisma.searchQuery
      .create({
        data: {
          actorId: actor.id,
          query: request.q,
          types: [...(request.types ?? [])],
          projectId: request.projectId ?? null,
          periodFrom: parseAnalyticsDate(request.from),
          periodTo: parseAnalyticsDate(request.to),
          resultCount: result.total,
          tookMs: result.tookMs,
          mode: result.mode,
          hint: result.hint,
        },
      })
      .catch((error: unknown) => {
        this.logger.warn({ err: error, actorId: actor.id }, 'Search analytics write failed');
      });
  }
}
