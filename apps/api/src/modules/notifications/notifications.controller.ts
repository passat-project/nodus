import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  notificationDeliverySchema,
  notificationPageSchema,
  notificationSchema,
  notificationSettingsSchema,
  notificationSummarySchema,
  updateNotificationSettingsBodySchema,
  listNotificationsQuerySchema,
  readNotificationsBySourceBodySchema,
  type ReadNotificationsBySourceBody,
  type ListNotificationsQuery,
  type Notification,
  type NotificationDelivery,
  type NotificationPage,
  type NotificationSettings,
  type NotificationSummary,
  type UpdateNotificationSettingsBody,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import type { AuthUser } from '@nodus/contracts';
import { DomainException } from '../../core/errors/domain-exception.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { CustomSoundService } from './custom-sound.service.js';
import { NotificationsService } from './notifications.service.js';

const uuidSchema = z.uuid();

/**
 * Журнал уведомлений (`/api/v1/notifications`, #100): лента Главной,
 * сводка бейджей, прочтение одного, ознакомление, статус ознакомившихся,
 * настройки DND. Доступ — только свои строки (RBAC на уровне запросов:
 * чужие id = NOT_FOUND, G3).
 */
@ApiTags('notifications')
@ApiBearerAuth()
@RequireFeature('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly service: NotificationsService,
    private readonly customSoundService: CustomSoundService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Лента журнала (фильтры пилюль, поиск, дельта afterSeq)' })
  @ApiOkResponse({ standardSchema: notificationPageSchema })
  @ApiErrors(400, 401, 404)
  list(
    @GetUser() user: AuthUser,
    @Query({
      schema: listNotificationsQuerySchema,
      pipes: [new ZodValidationPipe(listNotificationsQuerySchema)],
    })
    query: ListNotificationsQuery,
  ): Promise<NotificationPage> {
    return this.service.list(user.id, query);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Сводка «число + точка» для индикации' })
  @ApiOkResponse({ standardSchema: notificationSummarySchema })
  @ApiErrors(401, 404)
  summary(@GetUser() user: AuthUser): Promise<NotificationSummary> {
    return this.service.summary(user.id);
  }

  @Get('settings')
  @ApiOperation({ summary: 'Настройки уведомлений (DND-расписание и звук)' })
  @ApiOkResponse({ standardSchema: notificationSettingsSchema })
  @ApiErrors(401, 404)
  settings(@GetUser() user: AuthUser): Promise<NotificationSettings> {
    return this.service.settings(user.id);
  }

  @Get('custom-sound')
  @ApiOperation({
    summary: 'Аудиофайл серверного переопределения звука (только пользователям allowlist)',
  })
  @ApiProduces('audio/mpeg', 'audio/wav', 'audio/ogg')
  @ApiErrors(401, 404)
  customSound(
    @GetUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): StreamableFile {
    const audio = this.customSoundService.getAudioForUser(user.id);
    if (!audio) {
      throw DomainException.notFound('Custom notification sound not found');
    }
    reply.header('Content-Type', audio.mime);
    reply.header('Content-Length', String(audio.buffer.length));
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(audio.buffer);
  }

  @Patch('settings')
  @ApiOperation({ summary: 'Правка настроек (частичный патч)' })
  @ApiOkResponse({ standardSchema: notificationSettingsSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  @Audit({ action: 'notification.update_settings', entity: 'notification' })
  updateSettings(
    @GetUser() user: AuthUser,
    @Body({
      schema: updateNotificationSettingsBodySchema,
      pipes: [new ZodValidationPipe(updateNotificationSettingsBodySchema)],
    })
    patch: UpdateNotificationSettingsBody,
  ): Promise<NotificationSettings> {
    return this.service.updateSettings(user.id, patch);
  }

  @Post('read-by-source')
  @HttpCode(200)
  @ApiOperation({ summary: 'Прочитать все свои уведомления сущности (открыта карточка задачи)' })
  @ApiOkResponse({ standardSchema: z.object({ read: z.number().int() }) })
  @ApiErrors(400, 401)
  @ApiIdempotencyKey()
  async readBySource(
    @GetUser() user: AuthUser,
    @Body({
      schema: readNotificationsBySourceBodySchema,
      pipes: [new ZodValidationPipe(readNotificationsBySourceBodySchema)],
    })
    body: ReadNotificationsBySourceBody,
  ): Promise<{ read: number }> {
    return { read: await this.service.readBySource(user.id, body.sourceType, body.sourceId) };
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Прочитать одно (открытие деталей; срочное — только ознакомлением)' })
  @ApiOkResponse({ standardSchema: notificationSchema })
  @ApiErrors(400, 401, 404, 409)
  @ApiIdempotencyKey()
  @Audit({ action: 'notification.read', entity: 'notification' })
  readOne(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ): Promise<Notification> {
    return this.service.readOne(user.id, id);
  }

  @Get(':id/deliveries')
  @ApiOperation({ summary: 'Журнал доставок уведомления (когда и каким каналом)' })
  @ApiOkResponse({
    standardSchema: z.object({ items: z.array(notificationDeliverySchema) }),
  })
  @ApiErrors(401, 404)
  deliveries(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ): Promise<{ items: NotificationDelivery[] }> {
    return this.service.deliveries(user.id, id).then((items) => ({ items }));
  }
}
