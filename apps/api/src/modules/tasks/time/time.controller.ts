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
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  cursorQuerySchema,
  paginatedSchema,
  runningTimerSchema,
  timeEntryCreateBodySchema,
  timeEntriesSummaryQuerySchema,
  timeEntriesSummarySchema,
  timeEntryHistoryItemSchema,
  timeEntryHistoryQuerySchema,
  timeEntrySchema,
  timeEntryUpdateBodySchema,
  type AuthUser,
  type CursorQuery,
  type Paginated,
  type RunningTimer,
  type TimeEntriesSummary,
  type TimeEntriesSummaryQuery,
  type TimeEntry,
  type TimeEntryCreateBody,
  type TimeEntryHistoryItem,
  type TimeEntryHistoryQuery,
  type TimeEntryUpdateBody,
} from '@nodus/contracts';

import { Audit, AUDIT_SKIP_KEY } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { TimeEntryEditService } from './time-entry-edit.service.js';
import { TimeService } from './time.service.js';

const uuid = new ZodValidationPipe(z.uuid());

/** Трудозатраты задач: ручные записи и таймер (I14). */
@ApiTags('tasks')
@ApiBearerAuth()
@RequireFeature('tasks')
@Controller('tasks')
export class TimeController {
  constructor(
    private readonly time: TimeService,
    private readonly edit: TimeEntryEditService,
  ) {}

  @Get('timer')
  @ApiOperation({ summary: 'Идущий таймер текущего пользователя (null — не идёт)' })
  @ApiOkResponse({ standardSchema: runningTimerSchema.nullable() })
  @ApiErrors(401)
  current(@GetUser() user: AuthUser): Promise<RunningTimer | null> {
    return this.time.current(user);
  }

  @Get('time-entries/summary')
  @ApiOperation({
    summary: 'Сводка трудозатрат сотрудника за период с разбивкой по задачам (#1855)',
  })
  @ApiOkResponse({ standardSchema: timeEntriesSummarySchema })
  @ApiErrors(400, 401, 403)
  summary(
    @GetUser() user: AuthUser,
    @Query({
      schema: timeEntriesSummaryQuerySchema,
      pipes: [new ZodValidationPipe(timeEntriesSummaryQuerySchema)],
    })
    q: TimeEntriesSummaryQuery,
  ): Promise<TimeEntriesSummary> {
    return this.time.summary(user, q);
  }

  @Post('timer/stop')
  @HttpCode(204)
  @Audit({ action: 'task.timer_stop', entity: 'task' })
  @ApiOperation({ summary: 'Остановить свой таймер (минуты пишутся в задачу)' })
  @ApiErrors(401, 409)
  @ApiIdempotencyKey()
  stop(@GetUser() user: AuthUser): Promise<void> {
    return this.time.stop(user);
  }

  @Post('timer/pause')
  @HttpCode(200)
  @Audit({ action: 'task.timer_pause', entity: 'time_entry' })
  @ApiOperation({
    summary:
      'Приостановить свой таймер (#1049); повторная пауза — текущее состояние без нового события',
  })
  @ApiOkResponse({ standardSchema: runningTimerSchema })
  @ApiErrors(401, 409)
  @ApiIdempotencyKey()
  async pause(@GetUser() user: AuthUser, @Req() request: FastifyRequest): Promise<RunningTimer> {
    const { timer, changed } = await this.time.pause(user);
    // Семантический no-op: состояние не изменилось — ни события, ни аудита.
    if (!changed)
      (request as FastifyRequest & { [AUDIT_SKIP_KEY]?: boolean })[AUDIT_SKIP_KEY] = true;
    return timer;
  }

  @Post('timer/resume')
  @HttpCode(200)
  @Audit({ action: 'task.timer_resume', entity: 'time_entry' })
  @ApiOperation({
    summary:
      'Продолжить свой таймер после паузы (#1049); повтор — текущее состояние без нового события',
  })
  @ApiOkResponse({ standardSchema: runningTimerSchema })
  @ApiErrors(401, 409)
  @ApiIdempotencyKey()
  async resume(@GetUser() user: AuthUser, @Req() request: FastifyRequest): Promise<RunningTimer> {
    const { timer, changed } = await this.time.resume(user);
    if (!changed)
      (request as FastifyRequest & { [AUDIT_SKIP_KEY]?: boolean })[AUDIT_SKIP_KEY] = true;
    return timer;
  }

  @Patch('time-entries/:entryId')
  @HttpCode(200)
  @Audit({ action: 'task.time_update', entity: 'time_entry' })
  @ApiOperation({ summary: 'Отредактировать запись времени (автор или task.manage_any)' })
  @ApiOkResponse({ standardSchema: timeEntrySchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  async update(
    @GetUser() user: AuthUser,
    @Param('entryId', uuid) entryId: string,
    @Body({
      schema: timeEntryUpdateBodySchema,
      pipes: [new ZodValidationPipe(timeEntryUpdateBodySchema)],
    })
    body: TimeEntryUpdateBody,
    @Req() request: FastifyRequest,
  ): Promise<TimeEntry> {
    const { entry, changed } = await this.edit.update(user, entryId, body);
    // Семантический no-op: поля не изменились — гасим аудит (как в pause/resume).
    if (!changed) {
      (request as FastifyRequest & { [AUDIT_SKIP_KEY]?: boolean })[AUDIT_SKIP_KEY] = true;
    }
    return entry;
  }

  @Delete('time-entries/:entryId')
  @HttpCode(204)
  @Audit({ action: 'task.time_delete', entity: 'time_entry' })
  @ApiOperation({ summary: 'Удалить запись времени (автор или task.manage_any)' })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  remove(@GetUser() user: AuthUser, @Param('entryId', uuid) entryId: string): Promise<void> {
    return this.time.remove(user, entryId);
  }

  @Get(':id/time-entries/history')
  @ApiOperation({ summary: 'История изменений трудозатрат задачи (#1374)' })
  @ApiOkResponse({ standardSchema: z.array(timeEntryHistoryItemSchema) })
  @ApiErrors(400, 401, 404)
  history(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query({
      schema: timeEntryHistoryQuerySchema,
      pipes: [new ZodValidationPipe(timeEntryHistoryQuerySchema)],
    })
    q: TimeEntryHistoryQuery,
  ): Promise<TimeEntryHistoryItem[]> {
    return this.edit.history(user, id, q.entryId);
  }

  @Get(':id/time-entries')
  @ApiOperation({ summary: 'Записи времени задачи (свежие по дате работы первыми)' })
  @ApiOkResponse({ standardSchema: paginatedSchema(timeEntrySchema) })
  @ApiErrors(400, 401, 404)
  list(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query({ schema: cursorQuerySchema, pipes: [new ZodValidationPipe(cursorQuerySchema)] })
    q: CursorQuery,
  ): Promise<Paginated<TimeEntry>> {
    return this.time.list(user, id, q.cursor, q.limit);
  }

  @Post(':id/time-entries')
  @Audit({ action: 'task.time_log', entity: 'task' })
  @ApiOperation({ summary: 'Внести время вручную' })
  @ApiCreatedResponse({ standardSchema: timeEntrySchema })
  @ApiErrors(400, 401, 403, 404, 422)
  @ApiIdempotencyKey()
  add(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body({
      schema: timeEntryCreateBodySchema,
      pipes: [new ZodValidationPipe(timeEntryCreateBodySchema)],
    })
    body: TimeEntryCreateBody,
  ): Promise<TimeEntry> {
    return this.time.add(user, id, body);
  }

  @Post(':id/timer/start')
  @HttpCode(200)
  @Audit({ action: 'task.timer_start', entity: 'task' })
  @ApiOperation({ summary: 'Запустить таймер (идущий другой — останавливается)' })
  @ApiOkResponse({ standardSchema: runningTimerSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  start(@GetUser() user: AuthUser, @Param('id', uuid) id: string): Promise<RunningTimer> {
    return this.time.start(user, id);
  }
}
