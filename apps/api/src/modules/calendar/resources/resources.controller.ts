import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  archiveResourceBodySchema,
  createResourceBodySchema,
  listResourcesQuerySchema,
  listResourcesResponseSchema,
  resourceSchema,
  updateResourceBodySchema,
  type ArchiveResourceBody,
  type AuthUser,
  type CreateResourceBody,
  type ListResourcesQuery,
  type ListResourcesResponse,
  type Resource,
  type UpdateResourceBody,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ResourcesService } from './resources.service.js';

const idParamSchema = z.uuid();

/**
 * Контроллер каталога конкретных ресурсов (`/api/v1/resources`, #470, Р7).
 * Чтение доступно всем авторизованным; мутации проверяют per-type право `manageResources`
 * или глобальное право `calendar.manage_all` внутри `ResourcesService` (I8).
 */
@ApiTags('calendar-resources')
@ApiBearerAuth()
@RequireFeature('calendar')
@Controller('resources')
export class ResourcesController {
  constructor(private readonly service: ResourcesService) {}

  @Get()
  @ApiOperation({ summary: 'Список ресурсов компании с текущей доступностью' })
  @ApiOkResponse({ standardSchema: listResourcesResponseSchema })
  @ApiErrors(400, 401, 404)
  list(
    @Query({
      schema: listResourcesQuerySchema,
      pipes: [new ZodValidationPipe(listResourcesQuerySchema)],
    })
    query: ListResourcesQuery,
    @GetUser() actor: AuthUser,
  ): Promise<ListResourcesResponse> {
    return this.service.list(actor, query);
  }

  @Post()
  @Audit({ action: 'resource.create', entity: 'resource' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Добавить ресурс компании в каталог' })
  @ApiCreatedResponse({ standardSchema: resourceSchema })
  @ApiErrors(400, 401, 403, 404, 422)
  create(
    @Body(new ZodValidationPipe(createResourceBodySchema)) body: CreateResourceBody,
    @GetUser() actor: AuthUser,
  ): Promise<Resource> {
    return this.service.create(actor, body);
  }

  @Patch(':id')
  @Audit({ action: 'resource.update', entity: 'resource' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Редактировать паспорт ресурса (вкл. переупаковку пула quantity)' })
  @ApiOkResponse({ standardSchema: resourceSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateResourceBodySchema)) body: UpdateResourceBody,
    @GetUser() actor: AuthUser,
  ): Promise<Resource> {
    return this.service.update(actor, id, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @Audit({ action: 'resource.archive', entity: 'resource' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Архивировать ресурс (с опциональной отменой активных/будущих броней)' })
  @ApiOkResponse({ standardSchema: resourceSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  archive(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(archiveResourceBodySchema)) body: ArchiveResourceBody,
    @GetUser() actor: AuthUser,
  ): Promise<Resource> {
    return this.service.archive(actor, id, body.cancelFutureBookings ?? false);
  }
}
