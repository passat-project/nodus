import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  Permission,
  putWorkCalendarYearBodySchema,
  workCalendarQuerySchema,
  workCalendarResponseSchema,
  workCalendarYearParamSchema,
  type AuthUser,
  type PutWorkCalendarYearBody,
  type WorkCalendarQuery,
  type WorkCalendarResponse,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { WorkCalendarService } from './work-calendar.service.js';

/**
 * Контроллер производственного календаря компании (`/api/v1/calendar/work-calendar`, #2061):
 * - `GET` доступен всем авторизованным (нужен Календарю, Гантам и дейтпикерам);
 * - `PUT /:year` защищён правом `calendar.manage_all` (I8) и пишет аудит + outbox-событие.
 */
@ApiTags('calendar-work-calendar')
@ApiBearerAuth()
@RequireFeature('calendar')
@Controller('calendar/work-calendar')
export class WorkCalendarController {
  constructor(private readonly service: WorkCalendarService) {}

  @Get()
  @ApiOperation({ summary: 'Производственный календарь компании за год или диапазон дат' })
  @ApiOkResponse({ standardSchema: workCalendarResponseSchema })
  @ApiErrors(400, 401, 404)
  list(
    @Query({
      schema: workCalendarQuerySchema,
      pipes: [new ZodValidationPipe(workCalendarQuerySchema)],
    })
    query: WorkCalendarQuery,
  ): Promise<WorkCalendarResponse> {
    return this.service.list(query);
  }

  @Put(':year')
  @RequirePermissions(Permission.CALENDAR_MANAGE_ALL)
  @Audit({ action: 'calendar.work_calendar_update', entity: 'work_calendar' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Сохранить производственный календарь компании за выбранный год' })
  @ApiParam({ name: 'year', description: 'Календарный год (2020–2100)' })
  @ApiOkResponse({ standardSchema: workCalendarResponseSchema })
  @ApiErrors(400, 401, 403, 404)
  replaceYear(
    @Param(new ZodValidationPipe(workCalendarYearParamSchema)) params: { year: number },
    @Body({
      schema: putWorkCalendarYearBodySchema,
      pipes: [new ZodValidationPipe(putWorkCalendarYearBodySchema)],
    })
    body: PutWorkCalendarYearBody,
    @GetUser() actor: AuthUser,
  ): Promise<WorkCalendarResponse> {
    return this.service.replaceYear(actor, params.year, body);
  }
}
