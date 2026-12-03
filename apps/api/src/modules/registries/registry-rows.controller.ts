import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  createRegistryRowBodySchema,
  listRegistryRowsQuerySchema,
  listResultSchema,
  registryRowLookupQuerySchema,
  registryRowLookupResponseSchema,
  registryRowSchema,
  updateRegistryRowBodySchema,
  voidRegistryRowBodySchema,
  type AuthUser,
  type CreateRegistryRowBody,
  type ListRegistryRowsQuery,
  type RegistryRowLookupQuery,
  type UpdateRegistryRowBody,
  type VoidRegistryRowBody,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { RegistryRowsQueryService } from './registry-rows-query.service.js';
import { RegistryRowsService } from './registry-rows.service.js';

const idParamSchema = z.uuid();

/**
 * HTTP-контроллер строк реестра (#636):
 * права (`view`/`create`/`edit`/`void`) и контекстная видимость проверяются
 * per-registry внутри `RegistryRowsQueryService` и `RegistryRowsService`
 * (строки в `rbac-inventory.reasons.ts`).
 */
@ApiTags('registries')
@ApiBearerAuth()
@RequireFeature('registries')
@Controller('registries/:registryId/rows')
export class RegistryRowsController {
  constructor(
    private readonly query: RegistryRowsQueryService,
    private readonly service: RegistryRowsService,
  ) {}

  @Get('lookup')
  @ApiOperation({ summary: 'Поиск видимых строк реестра для выпадающего списка поля-ссылки' })
  @ApiParam({ name: 'registryId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registryRowLookupResponseSchema })
  @ApiErrors(400, 401, 404)
  lookup(
    @GetUser() user: AuthUser,
    @Param('registryId', new ZodValidationPipe(idParamSchema)) registryId: string,
    @Query({
      schema: registryRowLookupQuerySchema,
      pipes: [new ZodValidationPipe(registryRowLookupQuerySchema)],
    })
    query: RegistryRowLookupQuery,
  ) {
    return this.query.lookup(user, registryId, query);
  }

  @Get()
  @ApiOperation({
    summary: 'Список строк реестра с серверным фильтром, сортировкой, группировкой и итогами',
  })
  @ApiParam({ name: 'registryId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: listResultSchema(registryRowSchema) })
  @ApiErrors(400, 401, 404, 422)
  list(
    @GetUser() user: AuthUser,
    @Param('registryId', new ZodValidationPipe(idParamSchema)) registryId: string,
    @Query({
      schema: listRegistryRowsQuerySchema,
      pipes: [new ZodValidationPipe(listRegistryRowsQuerySchema)],
    })
    query: ListRegistryRowsQuery,
  ) {
    return this.query.list(user, registryId, query);
  }

  @Get(':rowId')
  @ApiOperation({ summary: 'Получить одну строку реестра (с проверкой контекстной видимости)' })
  @ApiParam({ name: 'registryId', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'rowId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registryRowSchema })
  @ApiErrors(400, 401, 404)
  getById(
    @GetUser() user: AuthUser,
    @Param('registryId', new ZodValidationPipe(idParamSchema)) registryId: string,
    @Param('rowId', new ZodValidationPipe(idParamSchema)) rowId: string,
  ) {
    return this.query.getById(user, registryId, rowId);
  }

  @Post()
  @Audit({ action: 'registry.row_create', entity: 'registry_row' })
  @ApiOperation({ summary: 'Добавить строку в реестр вручную' })
  @ApiParam({ name: 'registryId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registryRowSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  create(
    @GetUser() user: AuthUser,
    @Param('registryId', new ZodValidationPipe(idParamSchema)) registryId: string,
    @Body({
      schema: createRegistryRowBodySchema,
      pipes: [new ZodValidationPipe(createRegistryRowBodySchema)],
    })
    body: CreateRegistryRowBody,
  ) {
    return this.service.create(user, registryId, body);
  }

  @Patch(':rowId')
  @Audit({ action: 'registry.row_update', entity: 'registry_row' })
  @ApiOperation({ summary: 'Изменить колонки строки реестра (запрещено в режиме appendOnly)' })
  @ApiParam({ name: 'registryId', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'rowId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registryRowSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  update(
    @GetUser() user: AuthUser,
    @Param('registryId', new ZodValidationPipe(idParamSchema)) registryId: string,
    @Param('rowId', new ZodValidationPipe(idParamSchema)) rowId: string,
    @Body({
      schema: updateRegistryRowBodySchema,
      pipes: [new ZodValidationPipe(updateRegistryRowBodySchema)],
    })
    body: UpdateRegistryRowBody,
  ) {
    return this.service.update(user, registryId, rowId, body);
  }

  @Post(':rowId/void')
  @HttpCode(200)
  @Audit({ action: 'registry.row_void', entity: 'registry_row' })
  @ApiOperation({ summary: 'Аннулировать строку реестра с обязательной причиной' })
  @ApiParam({ name: 'registryId', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'rowId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registryRowSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  voidRow(
    @GetUser() user: AuthUser,
    @Param('registryId', new ZodValidationPipe(idParamSchema)) registryId: string,
    @Param('rowId', new ZodValidationPipe(idParamSchema)) rowId: string,
    @Body({
      schema: voidRegistryRowBodySchema,
      pipes: [new ZodValidationPipe(voidRegistryRowBodySchema)],
    })
    body: VoidRegistryRowBody,
  ) {
    return this.service.voidRow(user, registryId, rowId, body);
  }
}
