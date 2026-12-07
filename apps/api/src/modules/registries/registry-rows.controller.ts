import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  annulRegistryRowBodySchema,
  createRegistryRowBodySchema,
  listRegistryRowsQuerySchema,
  listResultSchema,
  registryRowLookupQuerySchema,
  registryRowLookupResponseSchema,
  registryRowSchema,
  updateRegistryRowBodySchema,
  type AnnulRegistryRowBody,
  type AuthUser,
  type CreateRegistryRowBody,
  type ListRegistryRowsQuery,
  type RegistryRowLookupQuery,
  type UpdateRegistryRowBody,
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
 * права (`view`/`create`/`edit`/`delete`) и контекстная видимость проверяются
 * per-registry внутри `RegistryRowsQueryService` и `RegistryRowsService`
 * (строки в `rbac-inventory.registries.ts`).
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
  @ApiOperation({ summary: 'Изменить колонки строки реестра' })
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

  @Delete(':rowId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Audit({ action: 'registry.row_delete', entity: 'registry_row' })
  @ApiOperation({ summary: 'Удалить строку реестра' })
  @ApiParam({ name: 'registryId', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'rowId', schema: { type: 'string', format: 'uuid' } })
  @ApiNoContentResponse()
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async deleteRow(
    @GetUser() user: AuthUser,
    @Param('registryId', new ZodValidationPipe(idParamSchema)) registryId: string,
    @Param('rowId', new ZodValidationPipe(idParamSchema)) rowId: string,
  ): Promise<void> {
    await this.service.deleteRow(user, registryId, rowId);
  }

  @Post(':rowId/annul')
  @HttpCode(HttpStatus.OK)
  @Audit({ action: 'registry.row_annul', entity: 'registry_row' })
  @ApiOperation({ summary: 'Аннулировать строку реестра с указанием причины' })
  @ApiParam({ name: 'registryId', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({ name: 'rowId', schema: { type: 'string', format: 'uuid' } })
  @ApiOkResponse({ standardSchema: registryRowSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  annulRow(
    @GetUser() user: AuthUser,
    @Param('registryId', new ZodValidationPipe(idParamSchema)) registryId: string,
    @Param('rowId', new ZodValidationPipe(idParamSchema)) rowId: string,
    @Body({
      schema: annulRegistryRowBodySchema,
      pipes: [new ZodValidationPipe(annulRegistryRowBodySchema)],
    })
    body: AnnulRegistryRowBody,
  ) {
    return this.service.annulRow(user, registryId, rowId, body);
  }
}
