import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  Permission,
  absenceCountersSchema,
  absenceHistoryEntrySchema,
  absenceHistoryQuerySchema,
  absenceListSchema,
  absenceManageScopeSchema,
  absenceRequestsQuerySchema,
  absenceRequestsResponseSchema,
  absenceSchema,
  absenceSettingsSchema,
  approveAbsenceBodySchema,
  approveAbsenceResultSchema,
  createAbsenceBodySchema,
  createAbsenceResultSchema,
  currentAbsencesSchema,
  listAbsencesQuerySchema,
  markAbsenceRequestsSeenBodySchema,
  rejectAbsenceBodySchema,
  updateAbsenceBodySchema,
  updateAbsenceSettingsBodySchema,
  type Absence,
  type AbsenceCounters,
  type AbsenceHistoryEntry,
  type AbsenceHistoryQuery,
  type AbsenceList,
  type AbsenceManageScope,
  type AbsenceRequestsQuery,
  type AbsenceRequestsResponse,
  type AbsenceSettings,
  type ApproveAbsenceBody,
  type ApproveAbsenceResult,
  type AuthUser,
  type CreateAbsenceBody,
  type CreateAbsenceResult,
  type CurrentAbsences,
  type ListAbsencesQuery,
  type MarkAbsenceRequestsSeenBody,
  type RejectAbsenceBody,
  type UpdateAbsenceBody,
  type UpdateAbsenceSettingsBody,
} from '@nodus/contracts';

import { Audit, AUDIT_SKIP_KEY } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { AbsencesApprovalService } from './absences-approval.service.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesRequestsService } from './absences-requests.service.js';
import { AbsencesSettingsService } from './absences-settings.service.js';
import { AbsencesService } from './absences.service.js';

const idParamSchema = z.uuid();
const ABSENCE_ID_PARAM = {
  name: 'id',
  description: 'UUID отсутствия',
  schema: { type: 'string', format: 'uuid' },
} as const;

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
    private readonly requestsService: AbsencesRequestsService,
    private readonly approvalService: AbsencesApprovalService,
    private readonly settingsService: AbsencesSettingsService,
  ) {}

  @Get()
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'График: отсутствия, задевающие окно дат (срез целиком)' })
  @ApiOkResponse({ standardSchema: absenceListSchema })
  @ApiErrors(400, 401, 403, 404, 422)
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
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({
    summary: 'История изменений отсутствий: снимки «до/после» по видимым сотрудникам',
  })
  @ApiOkResponse({ standardSchema: z.array(absenceHistoryEntrySchema) })
  @ApiErrors(400, 401, 403)
  history(
    @Query({
      schema: absenceHistoryQuerySchema,
      pipes: [new ZodValidationPipe(absenceHistoryQuerySchema)],
    })
    query: AbsenceHistoryQuery,
    @GetUser() actor: AuthUser,
  ): Promise<AbsenceHistoryEntry[]> {
    return this.queries.history(query, actor);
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

  /** Список заявок на отсутствия для вкладок «Входящие» и «Мои» (#1485). */
  @Get('requests')
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Список заявок на отсутствия: вкладки «Входящие» и «Мои»' })
  @ApiOkResponse({ standardSchema: absenceRequestsResponseSchema })
  @ApiErrors(400, 401, 403)
  requests(
    @Query({
      schema: absenceRequestsQuerySchema,
      pipes: [new ZodValidationPipe(absenceRequestsQuerySchema)],
    })
    query: AbsenceRequestsQuery,
    @GetUser() actor: AuthUser,
  ): Promise<AbsenceRequestsResponse> {
    return this.requestsService.list(query, actor);
  }

  /** 4-уровневые счётчики модуля «Отсутствия» (`inbox`, `mine`, `buckets`, #1485). */
  @Get('counters')
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Счётчики заявок «Входящие» и «Мои» по уровням важности' })
  @ApiOkResponse({ standardSchema: absenceCountersSchema })
  @ApiErrors(401, 403)
  counters(@GetUser() actor: AuthUser): Promise<AbsenceCounters> {
    return this.requestsService.counters(actor);
  }

  /** Отметка просмотра сотрудником своих заявок и решений по ним (#1485). */
  @Post('requests/seen')
  @HttpCode(204)
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Отметить заявки и решения просмотренными текущим сотрудником' })
  @ApiErrors(400, 401, 403)
  @ApiIdempotencyKey()
  async markRequestsSeen(
    @Body({
      schema: markAbsenceRequestsSeenBodySchema,
      pipes: [new ZodValidationPipe(markAbsenceRequestsSeenBodySchema)],
    })
    dto: MarkAbsenceRequestsSeenBody,
    @GetUser() actor: AuthUser,
  ): Promise<void> {
    await this.requestsService.markSeen(dto, actor);
  }

  /** Текущие настройки порогов напоминаний модуля «Отсутствия» (#1485). */
  @Get('settings')
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Настройки сроков согласования и напоминаний по причинам' })
  @ApiOkResponse({ standardSchema: absenceSettingsSchema })
  @ApiErrors(401, 403)
  getSettings(): Promise<AbsenceSettings> {
    return this.settingsService.get();
  }

  /** Обновление настроек напоминаний (`absence.manage` или `absence.approve` в сервисе, #1485). */
  @Patch('settings')
  @Audit({ action: 'absence.settings_update', entity: 'absence_settings' })
  @ApiOperation({ summary: 'Изменить настройки сроков согласования и напоминаний' })
  @ApiOkResponse({ standardSchema: absenceSettingsSchema })
  @ApiErrors(400, 401, 403, 422)
  @ApiIdempotencyKey()
  updateSettings(
    @Body({
      schema: updateAbsenceSettingsBodySchema,
      pipes: [new ZodValidationPipe(updateAbsenceSettingsBodySchema)],
    })
    dto: UpdateAbsenceSettingsBody,
    @GetUser() actor: AuthUser,
  ): Promise<AbsenceSettings> {
    return this.settingsService.update(dto, actor);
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
  @ApiParam(ABSENCE_ID_PARAM)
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
    @Req() request: FastifyRequest,
  ): Promise<Absence> {
    return this.absences.update(id, dto, actor, {
      onNoop: () => {
        // Семантический no-op (поля не изменились) не должен писать ложную запись аудита.
        (request as FastifyRequest & { [AUDIT_SKIP_KEY]?: boolean })[AUDIT_SKIP_KEY] = true;
      },
    });
  }

  /** Одобрить плановую заявку (`planned -> confirmed`) со сдвигом отпусков по ст. 171 ТК РБ (#1485). */
  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions(Permission.ABSENCE_APPROVE)
  @Audit({ action: 'absence.approve', entity: 'absence' })
  @ApiOperation({ summary: 'Одобрить заявку на отсутствие' })
  @ApiParam(ABSENCE_ID_PARAM)
  @ApiOkResponse({ standardSchema: approveAbsenceResultSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  approve(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body({
      schema: approveAbsenceBodySchema,
      pipes: [new ZodValidationPipe(approveAbsenceBodySchema)],
    })
    dto: ApproveAbsenceBody,
    @GetUser() actor: AuthUser,
  ): Promise<ApproveAbsenceResult> {
    return this.approvalService.approve(id, dto, actor);
  }

  /** Отклонить плановую заявку (`planned -> rejected`) с обязательной причиной (#1485). */
  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions(Permission.ABSENCE_APPROVE)
  @Audit({ action: 'absence.reject', entity: 'absence' })
  @ApiOperation({ summary: 'Отклонить заявку на отсутствие с указанием причины' })
  @ApiParam(ABSENCE_ID_PARAM)
  @ApiOkResponse({ standardSchema: absenceSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  reject(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body({
      schema: rejectAbsenceBodySchema,
      pipes: [new ZodValidationPipe(rejectAbsenceBodySchema)],
    })
    dto: RejectAbsenceBody,
    @GetUser() actor: AuthUser,
  ): Promise<Absence> {
    return this.approvalService.reject(id, dto, actor);
  }

  @Delete(':id')
  @HttpCode(204)
  @Audit({ action: 'absence.delete', entity: 'absence' })
  @ApiOperation({ summary: 'Удалить отсутствие' })
  @ApiParam(ABSENCE_ID_PARAM)
  @ApiErrors(401, 403, 404)
  @ApiIdempotencyKey()
  async remove(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<void> {
    await this.absences.remove(id, actor);
  }
}
