import { Controller, Get, Headers, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import {
  searchRequestSchema,
  searchResponseSchema,
  type AuthUser,
  type SearchRequest,
  type SearchResponse,
} from '@nodus/contracts';

import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import {
  AI_SEARCH_PRIORITY_HEADER,
  type AiSearchInteractivePriority,
} from '../../core/ports/ai-search-priority-gate.port.js';
import { SearchService } from './search.service.js';

/**
 * Единый поиск по порталу (#952, #1252): `GET /api/v1/search`. Маршрут без
 * `@RequirePermissions` осознанно — доступ фильтруется видимостью каждого
 * источника в сервисе (pre-filter портами задач/чатов/проектов + формула
 * письма), запись в `rbac-inventory.reasons.ts`. Только чтение: идемпотентен
 * по природе, `Idempotency-Key` не нужен.
 *
 * При обрыве HTTP-соединения клиентом (закрытие Ctrl+K / быстрый ввод) сигнал
 * `AbortSignal` пробрасывается в `mode=semantic` для немедленной отмены GPU-инференса.
 */
@ApiTags('search')
@ApiBearerAuth()
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  @ApiOperation({
    summary: 'Поиск по порталу: задачи, письма, сообщения, проекты, база знаний, сотрудники',
  })
  @ApiOkResponse({ standardSchema: searchResponseSchema })
  @ApiErrors(400, 401, 504)
  find(
    @GetUser() user: AuthUser,
    @Query({ schema: searchRequestSchema, pipes: [new ZodValidationPipe(searchRequestSchema)] })
    query: SearchRequest,
    @Res({ passthrough: true }) reply?: FastifyReply,
    @Headers(AI_SEARCH_PRIORITY_HEADER) priorityHeader?: string,
  ): Promise<SearchResponse> {
    // Заголовок может только понизить приоритет GPU до `'assistant'`, никогда не повышает его (#1386).
    const priority: AiSearchInteractivePriority =
      priorityHeader === 'assistant' ? 'assistant' : 'user';
    if (!reply?.raw) {
      return this.search.search(user, query, undefined, priority);
    }
    const controller = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.on('close', onClose);
    return this.search.search(user, query, controller.signal, priority).finally(() => {
      reply.raw.off('close', onClose);
    });
  }
}
