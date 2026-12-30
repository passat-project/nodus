import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  conversationUnreadAnchorsSchema,
  readMentionsBodySchema,
  readMentionsResultSchema,
  readReactionsBodySchema,
  readReactionsResultSchema,
  type ConversationUnreadAnchors,
  type ReadMentionsBody,
  type ReadMentionsResult,
  type ReadReactionsBody,
  type ReadReactionsResult,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { UnreadAnchorsService } from './unread-anchors.service.js';

const uuidSchema = z.uuid();

/**
 * Контроллер якорей непрочитанных упоминаний и непросмотренных реакций (#1845):
 * вынесен из `MessageActionsController` по инварианту I5 (один файл = одна ответственность).
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/conversations/:id')
export class UnreadAnchorsController {
  constructor(private readonly anchors: UnreadAnchorsService) {}

  @Get('unread-anchors')
  @ApiOperation({
    summary:
      'Очередь непрочитанных упоминаний и непросмотренных реакций беседы в хронологическом порядке',
  })
  @ApiOkResponse({ standardSchema: conversationUnreadAnchorsSchema })
  @ApiErrors(400, 401, 404)
  listAnchors(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
  ): Promise<ConversationUnreadAnchors> {
    return this.anchors.listAnchors(user, conversationId);
  }

  @Post('reactions/read')
  @HttpCode(200)
  @Audit({ action: 'chat.reactions_read', entity: 'conversation' })
  @ApiOperation({
    summary: 'Отметить непросмотренные реакции на мои сообщения прочитанными (по ID или все)',
  })
  @ApiOkResponse({ standardSchema: readReactionsResultSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  markReactionsRead(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Body({
      schema: readReactionsBodySchema,
      pipes: [new ZodValidationPipe(readReactionsBodySchema)],
    })
    dto: ReadReactionsBody,
  ): Promise<ReadReactionsResult> {
    return this.anchors.markReactionsRead(user, conversationId, dto);
  }

  @Post('mentions/read')
  @HttpCode(200)
  @Audit({ action: 'chat.mentions_read', entity: 'conversation' })
  @ApiOperation({
    summary:
      'Отметить все непрочитанные упоминания в беседе прочитанными (без сдвига курсора ленты)',
  })
  @ApiOkResponse({ standardSchema: readMentionsResultSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  markMentionsRead(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Body({
      schema: readMentionsBodySchema,
      pipes: [new ZodValidationPipe(readMentionsBodySchema)],
    })
    dto: ReadMentionsBody,
  ): Promise<ReadMentionsResult> {
    return this.anchors.markMentionsRead(user, conversationId, dto);
  }
}
