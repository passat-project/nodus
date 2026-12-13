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
  Permission,
  createResourceTypeBodySchema,
  listResourceTypesQuerySchema,
  listResourceTypesResponseSchema,
  resourceTypeSchema,
  updateResourceTypeBodySchema,
  type AuthUser,
  type CreateResourceTypeBody,
  type ListResourceTypesQuery,
  type ListResourceTypesResponse,
  type ResourceType,
  type UpdateResourceTypeBody,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ResourceTypesService } from './resource-types.service.js';

const idParamSchema = z.uuid();

/**
 * Контроллер типов ресурсов (`/api/v1/resources/types`, #470, Р7):
 * - `GET /resources/types` доступен всем авторизованным для работы Ганта;
 * - мутации (`POST`/`PATCH`/`archive`/`restore`) защищены `WORKFLOW_MANAGE`.
 */
@ApiTags('calendar-resources')
@ApiBearerAuth()
@RequireFeature('calendar')
@Controller('resources/types')
export class ResourceTypesController {
  constructor(private readonly service: ResourceTypesService) {}

  @Get()
  @ApiOperation({ summary: 'Список типов ресурсов компании с вычисленными правами пользователя' })
  @ApiOkResponse({ standardSchema: listResourceTypesResponseSchema })
  @ApiErrors(401, 404)
  list(
    @Query({
      schema: listResourceTypesQuerySchema,
      pipes: [new ZodValidationPipe(listResourceTypesQuerySchema)],
    })
    query: ListResourceTypesQuery,
    @GetUser() actor: AuthUser,
  ): Promise<ListResourceTypesResponse> {
    return this.service.list(actor, query.includeArchived ?? false);
  }

  @Post()
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'resource_type.create', entity: 'resource_type' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Создать новый тип ресурса в Автоматизации' })
  @ApiCreatedResponse({ standardSchema: resourceTypeSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  create(
    @Body(new ZodValidationPipe(createResourceTypeBodySchema)) body: CreateResourceTypeBody,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceType> {
    return this.service.create(actor, body);
  }

  @Patch(':id')
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'resource_type.update', entity: 'resource_type' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Обновить правила, форму бронирования или права типа ресурса' })
  @ApiOkResponse({ standardSchema: resourceTypeSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateResourceTypeBodySchema)) body: UpdateResourceTypeBody,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceType> {
    return this.service.update(actor, id, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'resource_type.archive', entity: 'resource_type' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Перенести тип ресурса в архив (при отсутствии активных ресурсов)' })
  @ApiOkResponse({ standardSchema: resourceTypeSchema })
  @ApiErrors(401, 403, 404, 409)
  archive(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceType> {
    return this.service.archive(actor, id);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'resource_type.restore', entity: 'resource_type' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Восстановить тип ресурса из архива' })
  @ApiOkResponse({ standardSchema: resourceTypeSchema })
  @ApiErrors(401, 403, 404, 409)
  restore(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceType> {
    return this.service.restore(actor, id);
  }
}
