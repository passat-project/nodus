import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  Permission,
  createRegistryBodySchema,
  registryAccessSummarySchema,
  registrySchema,
  updateRegistryBodySchema,
  type AuthUser,
  type CreateRegistryBody,
  type UpdateRegistryBody,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { RegistriesService } from './registries.service.js';

const idParamSchema = z.uuid();
const listRegistriesQuerySchema = z
  .object({
    includeArchived: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();

/**
 * HTTP-контроллер реестров (#636):
 * чтение доступно любому сотруднику с правом хотя бы на один реестр (фильтрует сервис),
 * создание/настройка/архивация — только `workflow.manage`.
 */
@ApiTags('registries')
@ApiBearerAuth()
@RequireFeature('registries')
@Controller('registries')
export class RegistriesController {
  constructor(private readonly service: RegistriesService) {}

  @Get('access-summary')
  @ApiOperation({ summary: 'Есть ли у пользователя доступ хотя бы к одному реестру' })
  @ApiOkResponse({ standardSchema: registryAccessSummarySchema })
  @ApiErrors(401)
  accessSummary(@GetUser() user: AuthUser) {
    return this.service.accessSummary(user);
  }

  @Get()
  @ApiOperation({ summary: 'Список реестров, доступных текущему пользователю' })
  @ApiOkResponse({ standardSchema: z.array(registrySchema) })
  @ApiErrors(400, 401)
  list(
    @GetUser() user: AuthUser,
    @Query({
      schema: listRegistriesQuerySchema,
      pipes: [new ZodValidationPipe(listRegistriesQuerySchema)],
    })
    query: z.infer<typeof listRegistriesQuerySchema>,
  ) {
    return this.service.list(user, { includeArchived: query.includeArchived });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Карточка реестра (метаданные, права, форма строки)' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registrySchema })
  @ApiErrors(400, 401, 404)
  getById(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.getById(user, id);
  }

  @Post()
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'registry.create', entity: 'registry' })
  @ApiOperation({ summary: 'Создать реестр' })
  @ApiOkResponse({ standardSchema: registrySchema })
  @ApiErrors(400, 401, 403, 409)
  @ApiIdempotencyKey()
  create(
    @GetUser() user: AuthUser,
    @Body({
      schema: createRegistryBodySchema,
      pipes: [new ZodValidationPipe(createRegistryBodySchema)],
    })
    body: CreateRegistryBody,
  ) {
    return this.service.create(user, body);
  }

  @Patch(':id')
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'registry.update', entity: 'registry' })
  @ApiOperation({ summary: 'Изменить настройки реестра' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registrySchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  update(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body({
      schema: updateRegistryBodySchema,
      pipes: [new ZodValidationPipe(updateRegistryBodySchema)],
    })
    body: UpdateRegistryBody,
  ) {
    return this.service.update(user, id, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'registry.archive', entity: 'registry' })
  @ApiOperation({ summary: 'Архивировать реестр' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registrySchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  archive(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.archive(user, id);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'registry.restore', entity: 'registry' })
  @ApiOperation({ summary: 'Восстановить реестр из архива' })
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registrySchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  restore(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.service.restore(user, id);
  }
}
