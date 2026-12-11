import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  backlinksCountQuerySchema,
  backlinksCountSchema,
  backlinksPageSchema,
  listBacklinksQuerySchema,
  type AuthUser,
  type BacklinksCount,
  type BacklinksCountQuery,
  type BacklinksPage,
  type ListBacklinksQuery,
} from '@nodus/contracts';

import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { BacklinksService } from './backlinks.service.js';

/**
 * API «Обратные ссылки» (`GET /api/v1/chat/backlinks/count` и `GET /api/v1/chat/backlinks`, #1395):
 * возвращает сообщения, в которых упомянута целевая сущность (`task | letter | project | project_node`),
 * с двойным замком приватности в сервисе (видимость цели → 404 без оракула + SQL pre-filter по
 * читаемым беседам зрителя). Маршруты без `@RequirePermissions` зафиксированы в `rbac-inventory.reasons.ts`.
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/backlinks')
export class BacklinksController {
  constructor(private readonly backlinks: BacklinksService) {}

  @Get('count')
  @ApiOperation({ summary: 'Количество видимых зрителю обратных ссылок на сущность' })
  @ApiOkResponse({ standardSchema: backlinksCountSchema })
  @ApiErrors(400, 401, 404)
  count(
    @GetUser() user: AuthUser,
    @Query({
      schema: backlinksCountQuerySchema,
      pipes: [new ZodValidationPipe(backlinksCountQuerySchema)],
    })
    query: BacklinksCountQuery,
  ): Promise<BacklinksCount> {
    return this.backlinks.count(user, query.entityKind, query.entityId);
  }

  @Get()
  @ApiOperation({ summary: 'Курсорный список видимых зрителю обратных ссылок на сущность' })
  @ApiOkResponse({ standardSchema: backlinksPageSchema })
  @ApiErrors(400, 401, 404)
  list(
    @GetUser() user: AuthUser,
    @Query({
      schema: listBacklinksQuerySchema,
      pipes: [new ZodValidationPipe(listBacklinksQuerySchema)],
    })
    query: ListBacklinksQuery,
  ): Promise<BacklinksPage> {
    return this.backlinks.list(user, query);
  }
}
