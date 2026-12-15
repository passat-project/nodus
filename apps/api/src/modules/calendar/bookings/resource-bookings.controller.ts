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
  cancelResourceBookingBodySchema,
  createResourceBookingBodySchema,
  createResourceBookingResponseSchema,
  decideResourceBookingBodySchema,
  listResourceBookingsQuerySchema,
  listResourceBookingsResponseSchema,
  resourceApprovalRequestsResponseSchema,
  resourceAvailabilityBodySchema,
  resourceAvailabilityResponseSchema,
  resourceBookingSchema,
  updateResourceBookingBodySchema,
  type AuthUser,
  type CancelResourceBookingBody,
  type CreateResourceBookingBody,
  type CreateResourceBookingResponse,
  type DecideResourceBookingBody,
  type ListResourceBookingsQuery,
  type ListResourceBookingsResponse,
  type ResourceApprovalRequestsResponse,
  type ResourceAvailabilityBody,
  type ResourceAvailabilityResponse,
  type ResourceBooking,
  type UpdateResourceBookingBody,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { CalendarCountersService } from '../counters/calendar-counters.service.js';
import { BookingAvailabilityService } from './booking-availability.service.js';
import { ResourceBookingActionsService } from './resource-booking-actions.service.js';
import { ResourceBookingUpdateService } from './resource-booking-update.service.js';
import { ResourceBookingsService } from './resource-bookings.service.js';

const idParamSchema = z.uuid();

/**
 * Контроллер бронирований и доступности ресурсов (`/api/v1/resources/availability`,
 * `/api/v1/resources/bookings*`, #470, Р7). Права на операции проверяются per-type ACL,
 * владением и `ownerUserId` в сервисах (маршруты зафиксированы в `rbac-inventory.reasons.ts`).
 */
@ApiTags('calendar-resources')
@ApiBearerAuth()
@RequireFeature('calendar')
@Controller('resources')
export class ResourceBookingsController {
  constructor(
    private readonly bookings: ResourceBookingsService,
    private readonly updates: ResourceBookingUpdateService,
    private readonly actions: ResourceBookingActionsService,
    private readonly availability: BookingAvailabilityService,
    private readonly counters: CalendarCountersService,
  ) {}

  @Get('approval-requests')
  @ApiOperation({ summary: 'Список ожидающих согласования заявок на ресурсы для ответственного' })
  @ApiOkResponse({ standardSchema: resourceApprovalRequestsResponseSchema })
  @ApiErrors(401)
  listApprovalRequests(@GetUser() actor: AuthUser): Promise<ResourceApprovalRequestsResponse> {
    return this.counters.listApprovalRequests(actor);
  }

  @Post('availability')
  @HttpCode(200)
  @ApiOperation({ summary: 'Живая проверка доступности ресурса и связанного ресурса' })
  @ApiOkResponse({ standardSchema: resourceAvailabilityResponseSchema })
  @ApiErrors(400, 401, 404, 409)
  checkAvailability(
    @Body(new ZodValidationPipe(resourceAvailabilityBodySchema)) body: ResourceAvailabilityBody,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceAvailabilityResponse> {
    return this.availability.check(actor, body);
  }

  @Get('bookings')
  @ApiOperation({ summary: 'Список бронирований ресурсов в окне дат [from, to]' })
  @ApiOkResponse({ standardSchema: listResourceBookingsResponseSchema })
  @ApiErrors(400, 401, 404, 422)
  list(
    @Query({
      schema: listResourceBookingsQuerySchema,
      pipes: [new ZodValidationPipe(listResourceBookingsQuerySchema)],
    })
    query: ListResourceBookingsQuery,
    @GetUser() actor: AuthUser,
  ): Promise<ListResourceBookingsResponse> {
    return this.bookings.list(actor, query);
  }

  @Post('bookings')
  @Audit({ action: 'resource_booking.create', entity: 'resource_booking' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Создать одиночное, парное или повторяющееся бронирование ресурса' })
  @ApiCreatedResponse({ standardSchema: createResourceBookingResponseSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  create(
    @Body(new ZodValidationPipe(createResourceBookingBodySchema)) body: CreateResourceBookingBody,
    @GetUser() actor: AuthUser,
  ): Promise<CreateResourceBookingResponse> {
    return this.bookings.create(actor, body);
  }

  @Get('bookings/:id')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Получить карточку бронирования ресурса' })
  @ApiOkResponse({ standardSchema: resourceBookingSchema })
  @ApiErrors(401, 404)
  getById(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceBooking> {
    return this.bookings.getById(actor, id);
  }

  @Patch('bookings/:id')
  @Audit({ action: 'resource_booking.update', entity: 'resource_booking' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Редактировать бронирование или будущие вхождения серии' })
  @ApiOkResponse({ standardSchema: resourceBookingSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(updateResourceBookingBodySchema)) body: UpdateResourceBookingBody,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceBooking> {
    return this.updates.update(actor, id, body);
  }

  @Post('bookings/:id/decide')
  @HttpCode(200)
  @Audit({ action: 'resource_booking.decide', entity: 'resource_booking' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Подтвердить или отклонить заявку на бронирование ресурса' })
  @ApiOkResponse({ standardSchema: resourceBookingSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  decide(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(decideResourceBookingBodySchema)) body: DecideResourceBookingBody,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceBooking> {
    return this.actions.decide(actor, id, body);
  }

  @Post('bookings/:id/return')
  @HttpCode(200)
  @Audit({ action: 'resource_booking.return', entity: 'resource_booking' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Досрочно вернуть ресурс (закрыть активную выдачу)' })
  @ApiOkResponse({ standardSchema: resourceBookingSchema })
  @ApiErrors(401, 403, 404, 409)
  returnBooking(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceBooking> {
    return this.actions.returnBooking(actor, id);
  }

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @Audit({ action: 'resource_booking.cancel', entity: 'resource_booking' })
  @ApiIdempotencyKey()
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Отменить бронирование или серию бронирований' })
  @ApiOkResponse({ standardSchema: resourceBookingSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  cancel(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(cancelResourceBookingBodySchema)) body: CancelResourceBookingBody,
    @GetUser() actor: AuthUser,
  ): Promise<ResourceBooking> {
    return this.actions.cancel(actor, id, body);
  }
}
