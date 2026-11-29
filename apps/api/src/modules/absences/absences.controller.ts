import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  Permission,
  absenceHistoryQuerySchema,
  absenceListSchema,
  absenceManageScopeSchema,
  absenceSchema,
  createAbsenceBodySchema,
  createAbsenceResultSchema,
  currentAbsencesSchema,
  listAbsencesQuerySchema,
  updateAbsenceBodySchema,
  type Absence,
  type AbsenceList,
  type AbsenceManageScope,
  type AuthUser,
  type CreateAbsenceBody,
  type CreateAbsenceResult,
  type CurrentAbsences,
  type AbsenceHistoryEntry,
  type ListAbsencesQuery,
  type UpdateAbsenceBody,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesService } from './absences.service.js';

const idParamSchema = z.uuid();

/**
 * График отсутствий (`/api/v1/absences`, #1097, ADR-0057). Смотреть могут все
 * сотрудники (право справочника `directory.read`); вести — сам сотрудник
 * (своё), руководитель (подчинённых) и отдел кадров (всех): эти правила
 * зависят от записи и проверяются сервисом (I8). Модуль за флагом `absences`.
 */
@ApiTags('absences')
@ApiBearerAuth()
@RequireFeature('absences')
@Controller('absences')
export class AbsencesController {
  constructor(
    private readonly queries: AbsencesQueryService,
    private readonly absences: AbsencesService,
  ) {}

  @Get()
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'График: отсутствия, задевающие окно дат (срез целиком)' })
  @ApiOkResponse({ standardSchema: absenceListSchema })
  @ApiErrors(400, 401, 403)
  list(
    @Query({
      schema: listAbsencesQuerySchema,
      pipes: [new ZodValidationPipe(listAbsencesQuerySchema)],
    })
    query: ListAbsencesQuery,
    @GetUser() actor: AuthUser,
  ): Promise<AbsenceList> {
    return this.queries.list(query, actor);
  }

  // Статический сегмент объявлен раньше `:id`: Fastify матчит его первым.
  /** История изменений (#1097): кто, когда и что менял в отсутствиях. */
  @Get('history')
  history(@Query() query: unknown, @GetUser() actor: AuthUser): Promise<AbsenceHistoryEntry[]> {
    return this.queries.history(absenceHistoryQuerySchema.parse(query), actor);
  }

  @Get('current')
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Кого нет сегодня и кто уходит в ближайшие дни — для значков портала' })
  @ApiOkResponse({ standardSchema: currentAbsencesSchema })
  @ApiErrors(401, 403)
  current(@GetUser() actor: AuthUser): Promise<CurrentAbsences> {
    return this.queries.current(actor);
  }

  @Get('scope')
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Чьи отсутствия ведёт текущий сотрудник: всех или подчинённых' })
  @ApiOkResponse({ standardSchema: absenceManageScopeSchema })
  @ApiErrors(401, 403)
  scope(@GetUser() actor: AuthUser): Promise<AbsenceManageScope> {
    return this.queries.scope(actor);
  }

  @Post()
  @Audit({ action: 'absence.create', entity: 'absence' })
  @ApiOperation({ summary: 'Добавить отсутствие (себе или сотруднику — по правам)' })
  @ApiCreatedResponse({ standardSchema: createAbsenceResultSchema })
  @ApiErrors(400, 401, 403, 409, 422)
  @ApiIdempotencyKey()
  create(
    @Body({
      schema: createAbsenceBodySchema,
      pipes: [new ZodValidationPipe(createAbsenceBodySchema)],
    })
    dto: CreateAbsenceBody,
    @GetUser() actor: AuthUser,
  ): Promise<CreateAbsenceResult> {
    return this.absences.create(dto, actor);
  }

  @Patch(':id')
  @Audit({ action: 'absence.update', entity: 'absence' })
  @ApiOperation({ summary: 'Изменить отсутствие: даты, причину, статус, заместителя' })
  @ApiParam({
    name: 'id',
    description: 'UUID отсутствия',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({ standardSchema: absenceSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body({
      schema: updateAbsenceBodySchema,
      pipes: [new ZodValidationPipe(updateAbsenceBodySchema)],
    })
    dto: UpdateAbsenceBody,
    @GetUser() actor: AuthUser,
  ): Promise<Absence> {
    return this.absences.update(id, dto, actor);
  }

  @Delete(':id')
  @HttpCode(204)
  @Audit({ action: 'absence.delete', entity: 'absence' })
  @ApiOperation({ summary: 'Удалить отсутствие' })
  @ApiParam({
    name: 'id',
    description: 'UUID отсутствия',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiErrors(401, 403, 404)
  @ApiIdempotencyKey()
  async remove(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<void> {
    await this.absences.remove(id, actor);
  }
}
