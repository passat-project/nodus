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
  calendarBirthdaysSchema,
  calendarCountersSchema,
  calendarDeadlinesSchema,
  calendarInvitationsResponseSchema,
  calendarWindowSchema,
  cancelMeetingBodySchema,
  conversationListItemSchema,
  createMeetingBodySchema,
  listMeetingsQuerySchema,
  listMeetingsResponseSchema,
  meetingAvailabilityBodySchema,
  meetingAvailabilitySchema,
  meetingChatBodySchema,
  meetingDetailQuerySchema,
  meetingDetailSchema,
  meetingSchema,
  respondMeetingBodySchema,
  updateMeetingBodySchema,
  type AuthUser,
  type CalendarBirthdays,
  type CalendarCounters,
  type CalendarDeadlines,
  type CalendarInvitationsResponse,
  type CalendarWindow,
  type CancelMeetingBody,
  type ConversationListItem,
  type CreateMeetingBody,
  type ListMeetingsQuery,
  type ListMeetingsResponse,
  type Meeting,
  type MeetingAvailability,
  type MeetingAvailabilityBody,
  type MeetingChatBody,
  type MeetingDetail,
  type RespondMeetingBody,
  type UpdateMeetingBody,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { CalendarCountersService } from '../counters/calendar-counters.service.js';
import { AvailabilityService } from './availability.service.js';
import { MeetingUpdateService } from './meeting-update.service.js';
import { MeetingsQueryService } from './meetings-query.service.js';
import { MeetingsService } from './meetings.service.js';

const idParamSchema = z.uuid();
const cancelResponseSchema = z.object({ ok: z.literal(true) }).strict();

/**
 * Контроллер встреч календаря, занятости и опциональных слоёв (`/api/v1/calendar/*`, #471).
 * Доступ и приватность проверяются внутри сервисов (участие, `visibility`, `calendar.company_events`,
 * `calendar.manage_all`, `directory.read`); все маршруты внесены в `rbac-inventory.calendar.ts`.
 */
@ApiTags('calendar-meetings')
@ApiBearerAuth()
@RequireFeature('calendar')
@Controller('calendar')
export class MeetingsController {
  constructor(
    private readonly meetings: MeetingsService,
    private readonly updates: MeetingUpdateService,
    private readonly query: MeetingsQueryService,
    private readonly availability: AvailabilityService,
    private readonly counters: CalendarCountersService,
  ) {}

  @Get('counters')
  @ApiOperation({ summary: 'Единые 4-уровневые счётчики модуля Календарь (приглашения и заявки)' })
  @ApiOkResponse({ standardSchema: calendarCountersSchema })
  @ApiErrors(401)
  getCounters(@GetUser() actor: AuthUser): Promise<CalendarCounters> {
    return this.counters.getCounters(actor);
  }

  @Get('invitations')
  @ApiOperation({
    summary: 'Список будущих неотвеченных приглашений на встречи (1 строка на серию)',
  })
  @ApiOkResponse({ standardSchema: calendarInvitationsResponseSchema })
  @ApiErrors(401)
  listInvitations(@GetUser() actor: AuthUser): Promise<CalendarInvitationsResponse> {
    return this.counters.listInvitations(actor);
  }

  @Get('events')
  @ApiOperation({ summary: 'Список встреч в окне [from, to] (сетка и курсорный список)' })
  @ApiOkResponse({ standardSchema: listMeetingsResponseSchema })
  @ApiErrors(400, 401, 404, 422)
  list(
    @Query({
      schema: listMeetingsQuerySchema,
      pipes: [new ZodValidationPipe(listMeetingsQuerySchema)],
    })
    query: ListMeetingsQuery,
    @GetUser() actor: AuthUser,
  ): Promise<ListMeetingsResponse> {
    return this.query.list(actor, query);
  }

  @Post('events')
  @Audit({ action: 'calendar_event.create', entity: 'calendar_event' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Создать одиночную или повторяющуюся встречу с ресурсами' })
  @ApiCreatedResponse({ standardSchema: meetingSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  create(
    @Body(new ZodValidationPipe(createMeetingBodySchema)) body: CreateMeetingBody,
    @GetUser() actor: AuthUser,
  ): Promise<Meeting> {
    return this.meetings.create(actor, body);
  }

  @Post('availability')
  @HttpCode(200)
  @ApiOperation({ summary: 'Занятость участников, отсутствий, ресурсов и свободные окна' })
  @ApiOkResponse({ standardSchema: meetingAvailabilitySchema })
  @ApiErrors(400, 401)
  checkAvailability(
    @Body(new ZodValidationPipe(meetingAvailabilityBodySchema)) body: MeetingAvailabilityBody,
    @GetUser() actor: AuthUser,
  ): Promise<MeetingAvailability> {
    return this.availability.check(actor, body);
  }

  @Get('layers/task-deadlines')
  @ApiOperation({ summary: 'Опциональный слой крайних сроков открытых задач сотрудника' })
  @ApiOkResponse({ standardSchema: calendarDeadlinesSchema })
  @ApiErrors(400, 401)
  taskDeadlines(
    @Query({
      schema: calendarWindowSchema,
      pipes: [new ZodValidationPipe(calendarWindowSchema)],
    })
    window: CalendarWindow,
    @GetUser() actor: AuthUser,
  ): Promise<CalendarDeadlines> {
    return this.query.taskDeadlines(actor, window);
  }

  @Get('layers/birthdays')
  @ApiOperation({ summary: 'Опциональный слой дней рождения сотрудников (без года рождения)' })
  @ApiOkResponse({ standardSchema: calendarBirthdaysSchema })
  @ApiErrors(400, 401)
  birthdays(
    @Query({
      schema: calendarWindowSchema,
      pipes: [new ZodValidationPipe(calendarWindowSchema)],
    })
    window: CalendarWindow,
    @GetUser() actor: AuthUser,
  ): Promise<CalendarBirthdays> {
    return this.query.birthdays(actor, window);
  }

  @Get('events/:id')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Получить карточку встречи (или opaqueBusy для чужой личной у админа)' })
  @ApiOkResponse({ standardSchema: meetingDetailSchema })
  @ApiErrors(400, 401, 404)
  getById(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Query({
      schema: meetingDetailQuerySchema,
      pipes: [new ZodValidationPipe(meetingDetailQuerySchema)],
    })
    query: { occurrenceStart?: string },
    @GetUser() actor: AuthUser,
  ): Promise<MeetingDetail> {
    return this.query.getById(actor, id, query.occurrenceStart);
  }

  @Patch('events/:id')
  @Audit({ action: 'calendar_event.update', entity: 'calendar_event' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Обновить встречу или серию (this | following | all)' })
  @ApiOkResponse({ standardSchema: meetingSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateMeetingBodySchema)) body: UpdateMeetingBody,
    @GetUser() actor: AuthUser,
  ): Promise<Meeting> {
    return this.updates.update(actor, id, body);
  }

  @Post('events/:id/cancel')
  @HttpCode(200)
  @Audit({ action: 'calendar_event.cancel', entity: 'calendar_event' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Отменить встречу, вхождение или будущие вхождения серии' })
  @ApiOkResponse({ standardSchema: cancelResponseSchema })
  @ApiErrors(400, 401, 404, 409)
  cancel(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(cancelMeetingBodySchema)) body: CancelMeetingBody,
    @GetUser() actor: AuthUser,
  ): Promise<{ ok: true }> {
    return this.meetings.cancel(actor, id, body);
  }

  @Post('events/:id/rsvp')
  @HttpCode(200)
  @Audit({ action: 'calendar_event.rsvp', entity: 'calendar_event' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Ответить на приглашение (accepted | tentative | declined)' })
  @ApiOkResponse({ standardSchema: meetingSchema })
  @ApiErrors(400, 401, 404, 409)
  respond(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(respondMeetingBodySchema)) body: RespondMeetingBody,
    @GetUser() actor: AuthUser,
  ): Promise<Meeting> {
    return this.meetings.respond(actor, id, body);
  }

  @Post('events/:id/chat')
  @HttpCode(200)
  @Audit({ action: 'calendar_event.chat', entity: 'calendar_event' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Открыть или создать общий групповой чат серии встреч' })
  @ApiOkResponse({ standardSchema: conversationListItemSchema })
  @ApiErrors(400, 401, 404)
  openChat(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(meetingChatBodySchema)) body: MeetingChatBody,
    @GetUser() actor: AuthUser,
  ): Promise<ConversationListItem> {
    return this.meetings.openChat(actor, id, body);
  }
}
