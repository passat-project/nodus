import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  deletePushSubscriptionBodySchema,
  pushSubscriptionSummarySchema,
  pushVapidConfigSchema,
  upsertPushSubscriptionBodySchema,
  type AuthUser,
  type DeletePushSubscriptionBody,
  type PushSubscriptionSummary,
  type PushVapidConfig,
  type UpsertPushSubscriptionBody,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetSessionId } from '../../core/decorators/get-session-id.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { WebPushService } from './web-push.service.js';

/**
 * Управление подписками Web Push (`/api/v1/notifications/push`, #1283):
 * - выдача публичного VAPID-ключа и флага `enabled`;
 * - регистрация, просмотр и удаление подписок строго для текущего пользователя (`@GetUser()`).
 */
@ApiTags('notifications')
@ApiBearerAuth()
@RequireFeature('notifications')
@Controller('notifications/push')
export class WebPushController {
  constructor(private readonly service: WebPushService) {}

  @Get('vapid-key')
  @ApiOperation({ summary: 'Публичный VAPID-ключ и доступность Web Push на сервере' })
  @ApiOkResponse({ standardSchema: pushVapidConfigSchema })
  @ApiErrors(401, 404)
  vapidKey(): PushVapidConfig {
    return this.service.getPublicConfig();
  }

  @Get('subscriptions')
  @ApiOperation({ summary: 'Список подключённых к Web Push устройств текущего пользователя' })
  @ApiOkResponse({
    standardSchema: z.object({ items: z.array(pushSubscriptionSummarySchema) }),
  })
  @ApiErrors(401, 404)
  async list(@GetUser() user: AuthUser): Promise<{ items: PushSubscriptionSummary[] }> {
    return { items: await this.service.listSubscriptions(user.id) };
  }

  @Post('subscriptions')
  @HttpCode(200)
  @ApiOperation({ summary: 'Сохранить или обновить подписку устройства на Web Push' })
  @ApiOkResponse({ standardSchema: pushSubscriptionSummarySchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  @Audit({ action: 'notification.push_subscribe', entity: 'notification' })
  upsert(
    @GetUser() user: AuthUser,
    @GetSessionId() sessionId: string | undefined,
    @Body({
      schema: upsertPushSubscriptionBodySchema,
      pipes: [new ZodValidationPipe(upsertPushSubscriptionBodySchema)],
    })
    body: UpsertPushSubscriptionBody,
  ): Promise<PushSubscriptionSummary> {
    return this.service.upsertSubscription(user.id, body, sessionId);
  }

  @Delete('subscriptions')
  @HttpCode(200)
  @ApiOperation({ summary: 'Отключить Web Push на текущем устройстве' })
  @ApiOkResponse({ standardSchema: z.object({ deleted: z.number().int().min(0) }) })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  @Audit({ action: 'notification.push_unsubscribe', entity: 'notification' })
  remove(
    @GetUser() user: AuthUser,
    @Body({
      schema: deletePushSubscriptionBodySchema,
      pipes: [new ZodValidationPipe(deletePushSubscriptionBodySchema)],
    })
    body: DeletePushSubscriptionBody,
  ): Promise<{ deleted: number }> {
    return this.service.deleteSubscription(user.id, body.endpoint);
  }

  @Delete('subscriptions/:id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Удалённо отозвать Web Push подписку устройства по идентификатору' })
  @ApiOkResponse({ standardSchema: z.object({ deleted: z.number().int().min(1) }) })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  @Audit({ action: 'notification.push_revoke_device', entity: 'notification' })
  removeById(
    @GetUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: number }> {
    return this.service.deleteSubscriptionById(user.id, id);
  }
}
