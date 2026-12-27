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
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { readIdempotencyKey } from '../idempotency-key.js';
import { z } from 'zod';
import {
  batchDeleteMessagesBodySchema,
  batchDeleteMessagesResultSchema,
  editMessageBodySchema,
  listMessagesQuerySchema,
  lookupMessagesQuerySchema,
  messageLookupResultSchema,
  messageSchema,
  paginatedSchema,
  sendMessageBodySchema,
  type BatchDeleteMessagesBody,
  type BatchDeleteMessagesResult,
  type AuthUser,
  type ChatMessage,
  type EditMessageBody,
  type ListMessagesQuery,
  type LookupMessagesQuery,
  type MessageLookupResult,
  type Paginated,
  type SendMessageBody,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { MessageDtoMapper } from './message-dto.mapper.js';
import { MessagesDeleteService } from './messages-delete.service.js';
import { MessagesService } from './messages.service.js';

const uuidSchema = z.uuid();

/**
 * Сообщения (`/api/v1/chat/conversations/:id/messages`): лента/треды,
 * отправка (идемпотентная), правка, удаление (правило следа), пакетное
 * удаление. Выдача ленты курсор прочтения НЕ двигает (#102 раунд 2):
 * просмотр = видимость в вьюпорте, квитанции — POST /chat/conversations/:id/read.
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/conversations/:id/messages')
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    private readonly deletes: MessagesDeleteService,
    private readonly mapper: MessageDtoMapper,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Страница ленты (ASC в странице) или треда (корень первым)' })
  @ApiOkResponse({ standardSchema: paginatedSchema(messageSchema) })
  @ApiErrors(400, 401, 404)
  list(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Query({
      schema: listMessagesQuerySchema,
      pipes: [new ZodValidationPipe(listMessagesQuerySchema)],
    })
    query: ListMessagesQuery,
  ): Promise<Paginated<ChatMessage>> {
    return this.messages.list(user, conversationId, query);
  }

  @Get('lookup')
  @ApiOperation({
    summary:
      'Живые сообщения беседы по id (участник, решающий задачи или читатель «Ленты» проекта; #380, #1916)',
  })
  @ApiOkResponse({ standardSchema: messageLookupResultSchema })
  @ApiErrors(400, 401, 404)
  async lookup(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Query({
      schema: lookupMessagesQuerySchema,
      pipes: [new ZodValidationPipe(lookupMessagesQuerySchema)],
    })
    query: LookupMessagesQuery,
  ): Promise<MessageLookupResult> {
    const result = await this.messages.lookup(user, conversationId, query.ids);
    return {
      items: await this.mapper.toDtos(result.messages, {
        viewerId: user.id,
        members: result.members,
      }),
    };
  }

  @Post()
  @Audit({ action: 'chat.message_send', entity: 'message' })
  @ApiOperation({ summary: 'Отправка: seq+идемпотентность+outbox в одной транзакции' })
  @ApiCreatedResponse({ standardSchema: messageSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async send(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Body({
      schema: sendMessageBodySchema,
      pipes: [new ZodValidationPipe(sendMessageBodySchema)],
    })
    dto: SendMessageBody,
    @Req() request: FastifyRequest,
  ): Promise<ChatMessage> {
    const key = readIdempotencyKey(request);
    const result = await this.messages.send(user, conversationId, dto, key);
    const messageDto = await this.mapper.toDto(result.message, {
      viewerId: user.id,
      members: result.members,
      skipPreviewWarmup: true,
    });
    return result.mentionInvite
      ? { ...messageDto, mentionInvite: result.mentionInvite }
      : messageDto;
  }

  @Patch(':messageId')
  @HttpCode(200)
  @Audit({ action: 'chat.message_edit', entity: 'message' })
  @ApiOperation({
    summary: 'Правка текста и состава вложений (только автор; editedAt при реальной смене)',
  })
  @ApiOkResponse({ standardSchema: messageSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async edit(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Body({
      schema: editMessageBodySchema,
      pipes: [new ZodValidationPipe(editMessageBodySchema)],
    })
    dto: EditMessageBody,
  ): Promise<ChatMessage> {
    const result = await this.messages.edit(user, conversationId, messageId, dto);
    return this.mapper.toDto(result.message, {
      viewerId: user.id,
      members: result.members,
      skipPreviewWarmup: true,
    });
  }

  @Delete(':messageId')
  @Audit({ action: 'chat.message_delete', entity: 'message' })
  @ApiOperation({
    summary:
      'Удаление (#163): живые ответы — 200 надгробие, иначе — 204 бесследно; чужое — админ беседы/модератор портала в группах и каналах (#245)',
  })
  @ApiNoContentResponse({ description: 'Удалено бесследно' })
  @ApiOkResponse({ standardSchema: messageSchema, description: 'Надгробие' })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async delete(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ChatMessage | void> {
    const result = await this.deletes.delete(user.id, conversationId, messageId, user.permissions);
    if (result.obliterated) {
      void reply.status(204);
      return;
    }
    return this.mapper.toDto(result.message, {
      viewerId: user.id,
      members: result.members,
    });
  }

  @Post('batch-delete')
  @HttpCode(200)
  @Audit({ action: 'chat.message_batch_delete', entity: 'message' })
  @ApiOperation({
    summary:
      'Пакетное удаление: правило «по ответам» на каждое (чужие без права модерации и удалённые пропускаются, #245)',
  })
  @ApiOkResponse({ standardSchema: batchDeleteMessagesResultSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async batchDelete(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Body({
      schema: batchDeleteMessagesBodySchema,
      pipes: [new ZodValidationPipe(batchDeleteMessagesBodySchema)],
    })
    dto: BatchDeleteMessagesBody,
  ): Promise<BatchDeleteMessagesResult> {
    const result = await this.deletes.batchDelete(
      user.id,
      conversationId,
      dto.messageIds,
      user.permissions,
    );
    const tombstones = await Promise.all(
      result.tombstones.map(({ message, members }) =>
        this.mapper.toDto(message, { viewerId: user.id, members }),
      ),
    );
    return { removed: result.removed, tombstones };
  }
}
