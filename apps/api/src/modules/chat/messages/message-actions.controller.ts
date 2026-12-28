import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { readIdempotencyKey } from '../idempotency-key.js';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  channelThreadItemSchema,
  forwardMessagesBodySchema,
  listChannelThreadsQuerySchema,
  messagePinSchema,
  messageReactionToggleBodySchema,
  messageSchema,
  paginatedSchema,
  readConversationBodySchema,
  readConversationResultSchema,
  threadStateListSchema,
  threadWatchResultSchema,
  voiceListenedResultSchema,
  voiceTranscribeRetryResultSchema,
  type ChannelThreadItem,
  type ChatMessage,
  type ForwardMessagesBody,
  type ListChannelThreadsQuery,
  type MessagePin,
  type MessageReactionToggleBody,
  type Paginated,
  type ReadConversationBody,
  type ReadConversationResult,
  type ThreadStateList,
  type ThreadWatchResult,
  type VoiceListenedResult,
  type VoiceTranscribeRetryResult,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ChannelThreadsService } from './channel-threads.service.js';
import { MessageActionsService } from './message-actions.service.js';
import { MessagePinsService } from './message-pins.service.js';
import { MessageReactionsService } from './message-reactions.service.js';
import { ThreadWatchService } from './thread-watch.service.js';
import { MessageDtoMapper } from './message-dto.mapper.js';
import { MessagesService } from './messages.service.js';
import { VoiceListenService } from '../voice/voice-listen.service.js';
import { VoiceTranscribeService } from '../voice/voice-transcribe.service.js';

const uuidSchema = z.uuid();

/**
 * Действия над сообщениями: закрепы (`/pins`, `/pin`), реакции (toggle),
 * пересылка (`/forward` — цель в пути, источник в теле), квитанции просмотров
 * (`/read` — видимость в вьюпорте, #102 раунд 2).
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/conversations/:id')
export class MessageActionsController {
  constructor(
    private readonly actions: MessageActionsService,
    private readonly pinning: MessagePinsService,
    private readonly reactions: MessageReactionsService,
    private readonly threads: ThreadWatchService,
    private readonly channelThreads: ChannelThreadsService,
    private readonly mapper: MessageDtoMapper,
    private readonly messages: MessagesService,
    private readonly voiceListens: VoiceListenService,
    private readonly voiceTranscribe: VoiceTranscribeService,
  ) {}

  // ===== Квитанции просмотров =====

  @Post('read')
  @HttpCode(200)
  @Audit({ action: 'chat.message_read_receipt', entity: 'conversation' })
  @ApiOperation({
    summary:
      'Квитанция просмотров: watermark до upToSeq (GREATEST, кламп); threadRootId — квитанция из треда (гасит точку наблюдателя)',
  })
  @ApiOkResponse({ standardSchema: readConversationResultSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  read(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Body({
      schema: readConversationBodySchema,
      pipes: [new ZodValidationPipe(readConversationBodySchema)],
    })
    dto: ReadConversationBody,
  ): Promise<ReadConversationResult> {
    return this.messages.readConversation(user, conversationId, dto.upToSeq, dto.threadRootId);
  }

  // ===== Треды: список обсуждений, наблюдение и состояния (раунд 3, #1955) =====

  @Get('threads')
  @ApiOperation({
    summary:
      'Список обсуждений канала по свежести последнего ответа (`scope=mine|all`, курсорная пагинация)',
  })
  @ApiOkResponse({ standardSchema: paginatedSchema(channelThreadItemSchema) })
  @ApiErrors(400, 401, 404)
  listThreads(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Query({
      schema: listChannelThreadsQuerySchema,
      pipes: [new ZodValidationPipe(listChannelThreadsQuerySchema)],
    })
    query: ListChannelThreadsQuery,
  ): Promise<Paginated<ChannelThreadItem>> {
    return this.channelThreads.list(user, conversationId, query);
  }

  @Get('threads/state')
  @ApiOperation({
    summary: 'Состояния трэдов для текущего пользователя (наблюдаемые + непрочитанные)',
  })
  @ApiOkResponse({ standardSchema: threadStateListSchema })
  @ApiErrors(400, 401, 404)
  threadStates(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
  ): Promise<ThreadStateList> {
    return this.threads.threadStates(user, conversationId).then((items) => ({ items }));
  }

  @Post('threads/:rootId/watch')
  @HttpCode(200)
  @Audit({ action: 'chat.thread_watch_toggle', entity: 'message' })
  @ApiOperation({ summary: 'Toggle наблюдения за трэдом (кнопка «Следить»)' })
  @ApiOkResponse({ standardSchema: threadWatchResultSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  watchThread(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('rootId', new ZodValidationPipe(uuidSchema)) rootId: string,
  ): Promise<ThreadWatchResult> {
    return this.threads.watchThread(user, conversationId, rootId);
  }

  // ===== Закрепы =====

  @Get('pins')
  @ApiOperation({ summary: 'Лента закрепов беседы (снапшоты сообщений, свежие первыми)' })
  @ApiOkResponse({ standardSchema: paginatedSchema(messagePinSchema) })
  @ApiErrors(400, 401, 404)
  async pins(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
  ): Promise<{ items: MessagePin[]; nextCursor: null }> {
    return { items: await this.pinning.listPins(user, conversationId), nextCursor: null };
  }

  @Post('messages/:messageId/pin')
  @Audit({ action: 'chat.message_pin', entity: 'message' })
  @ApiOperation({ summary: 'Закрепить (идемпотентно; любое живое сообщение беседы)' })
  @ApiCreatedResponse({ standardSchema: messagePinSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async pin(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
  ): Promise<MessagePin> {
    const { pin, message, members, pinnedByRef } = await this.pinning.pin(
      user,
      conversationId,
      messageId,
    );
    const dto = await this.mapper.toDto(message, {
      viewerId: user.id,
      members,
      skipPreviewWarmup: true,
    });
    return { message: dto, pinnedBy: pinnedByRef, pinnedAt: pin.pinnedAt.toISOString() };
  }

  @Delete('messages/:messageId/pin')
  @HttpCode(204)
  @Audit({ action: 'chat.message_unpin', entity: 'message' })
  @ApiOperation({ summary: 'Открепить (откреп незакреплённого — 404)' })
  @ApiNoContentResponse({ description: 'Откреплено' })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  unpin(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
  ): Promise<void> {
    return this.pinning.unpin(user, conversationId, messageId);
  }

  // ===== Реакции =====

  @Post('messages/:messageId/reactions')
  @HttpCode(200)
  @Audit({ action: 'chat.reaction_toggle', entity: 'message' })
  @ApiOperation({ summary: 'Toggle своей реакции (remove=true — снять)' })
  @ApiOkResponse({ standardSchema: messageSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async toggleReaction(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Body({
      schema: messageReactionToggleBodySchema,
      pipes: [new ZodValidationPipe(messageReactionToggleBodySchema)],
    })
    dto: MessageReactionToggleBody,
  ): Promise<ChatMessage> {
    const result = await this.reactions.toggleReaction(user, conversationId, messageId, dto);
    return this.mapper.toDto(result.message, { viewerId: user.id, members: result.members });
  }

  // ===== Голосовые сообщения: статус прослушивания (#1172) =====

  @Post('messages/:messageId/listened')
  @HttpCode(200)
  @Audit({ action: 'chat.voice_listened', entity: 'message' })
  @ApiOperation({
    summary: 'Отметить голосовое сообщение прослушанным текущим пользователем (идемпотентно)',
  })
  @ApiOkResponse({ standardSchema: voiceListenedResultSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  markVoiceListened(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
  ): Promise<VoiceListenedResult> {
    return this.voiceListens.markListened(user, conversationId, messageId);
  }

  @Post('messages/:messageId/attachments/:attachmentId/transcribe')
  @HttpCode(200)
  @Audit({ action: 'chat.voice_transcribe_retry', entity: 'message' })
  @ApiOperation({
    summary: 'Повторно запустить транскрибацию голосового сообщения после ошибки (идемпотентно)',
  })
  @ApiOkResponse({ standardSchema: voiceTranscribeRetryResultSchema })
  @ApiErrors(400, 401, 404, 409, 429)
  @ApiIdempotencyKey()
  retryVoiceTranscribe(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Param('attachmentId', new ZodValidationPipe(uuidSchema)) attachmentId: string,
  ): Promise<VoiceTranscribeRetryResult> {
    return this.voiceTranscribe.retry(user, conversationId, messageId, attachmentId);
  }

  // ===== Пересылка =====

  @Post('forward')
  @Audit({ action: 'chat.message_forward', entity: 'message' })
  @ApiOperation({ summary: 'Пересылка копий в эту беседу (комментарий — перед блоком)' })
  @ApiCreatedResponse({ standardSchema: messageSchema, isArray: true })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async forward(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Body({
      schema: forwardMessagesBodySchema,
      pipes: [new ZodValidationPipe(forwardMessagesBodySchema)],
    })
    dto: ForwardMessagesBody,
    @Req() request: FastifyRequest,
  ): Promise<ChatMessage[]> {
    const result = await this.actions.forward(
      user,
      conversationId,
      dto,
      readIdempotencyKey(request),
    );
    return this.mapper.toDtos(result.rows, {
      viewerId: user.id,
      members: result.members,
      skipPreviewWarmup: true,
    });
  }
}
