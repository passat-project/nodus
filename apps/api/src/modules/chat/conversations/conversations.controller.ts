import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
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
import type { MultipartFile } from '@fastify/multipart';
import { z } from 'zod';
import {
  ErrorCode,
  Permission,
  chatUnreadSummarySchema,
  conversationDraftSchema,
  conversationInfoBodySchema,
  conversationListItemSchema,
  createConversationBodySchema,
  followConversationBodySchema,
  followConversationResultSchema,
  listConversationsQuerySchema,
  paginatedSchema,
  saveConversationDraftBodySchema,
  conversationUpdateBodySchema,
  type AuthUser,
  type ChatUnreadSummary,
  type ConversationDraft,
  type ConversationInfoBody,
  type ConversationListItem,
  type ConversationUpdateBody,
  type CreateConversationBody,
  type FollowConversationBody,
  type FollowConversationResult,
  type ListConversationsQuery,
  type Paginated,
  type SaveConversationDraftBody,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ConversationDeleteService } from './conversation-delete.service.js';
import { ConversationsService } from './conversations.service.js';

const uuidSchema = z.uuid();

/**
 * Беседы (`/api/v1/chat/conversations`): список, создание, find-or-create
 * direct, персональные настройки списка, черновики. Модуль за фичефлагом
 * `chat` (I10): выключен — маршрутов «нет» (404).
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/conversations')
export class ConversationsController {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly conversationDelete: ConversationDeleteService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Список бесед пользователя (курсор + search)' })
  @ApiOkResponse({ standardSchema: paginatedSchema(conversationListItemSchema) })
  @ApiErrors(400, 401)
  list(
    @GetUser() user: AuthUser,
    @Query({
      schema: listConversationsQuerySchema,
      pipes: [new ZodValidationPipe(listConversationsQuerySchema)],
    })
    query: ListConversationsQuery,
  ): Promise<Paginated<ConversationListItem>> {
    return this.conversations.list(user, query);
  }

  /** Сводка непрочитанных для вкладок мессенджера: точная сумма по всем
   *  беседам, а не по первой странице пагинированного списка. Объявлена ДО
   *  параметрических маршрутов (:id), чтобы «unread-summary» не был принят
   *  за идентификатор. */
  @Get('unread-summary')
  @ApiOperation({ summary: 'Сводка непрочитанных: «Чаты» / «Чаты задач и писем»' })
  @ApiOkResponse({ standardSchema: chatUnreadSummarySchema })
  @ApiErrors(401)
  unreadSummary(@GetUser() user: { id: string }): Promise<ChatUnreadSummary> {
    return this.conversations.unreadSummary(user.id);
  }

  /** Карточка одной беседы (участник, решающий задачи или участник проекта из «Ленты», #456). */
  @Get(':id')
  @ApiOperation({ summary: 'Одна беседа по идентификатору (участник или read-only зритель)' })
  @ApiOkResponse({ standardSchema: conversationListItemSchema })
  @ApiErrors(400, 401, 404)
  getById(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ): Promise<ConversationListItem> {
    return this.conversations.item(id, user);
  }

  @Post(':id/follow')
  @HttpCode(200)
  @Audit({ action: 'chat.conversation_follow', entity: 'conversation' })
  @ApiOperation({ summary: 'Включить или выключить «Следить» для чата папки проекта' })
  @ApiOkResponse({ standardSchema: followConversationResultSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  follow(
    @GetUser() user: { id: string },
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body({
      schema: followConversationBodySchema,
      pipes: [new ZodValidationPipe(followConversationBodySchema)],
    })
    dto: FollowConversationBody,
  ): Promise<FollowConversationResult> {
    return this.conversations.setFollowing(user.id, id, dto.following);
  }

  @Post(':id/join')
  @HttpCode(200)
  @Audit({ action: 'chat.conversation_join', entity: 'conversation' })
  @ApiOperation({ summary: 'Присоединиться к обсуждению задачи или письма из «Ленты» проекта' })
  @ApiOkResponse({ standardSchema: conversationListItemSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  join(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ): Promise<ConversationListItem> {
    return this.conversations.join(user, id);
  }

  @Post()
  @Audit({ action: 'chat.conversation_create', entity: 'conversation' })
  @ApiOperation({ summary: 'Создание группы/канала (создатель — owner)' })
  @ApiCreatedResponse({ standardSchema: conversationListItemSchema })
  @ApiErrors(400, 401)
  @ApiIdempotencyKey()
  create(
    @GetUser() user: { id: string },
    @Body({
      schema: createConversationBodySchema,
      pipes: [new ZodValidationPipe(createConversationBodySchema)],
    })
    dto: CreateConversationBody,
  ): Promise<ConversationListItem> {
    return this.conversations.create(user.id, dto);
  }

  @Post('direct/:userId')
  @HttpCode(200)
  @ApiIdempotencyKey()
  @ApiOperation({
    summary:
      'Find-or-create личной беседы (включая «Избранное» с собой); новая — только с действующим сотрудником',
  })
  @ApiOkResponse({ standardSchema: conversationListItemSchema, description: 'Существующая беседа' })
  @ApiCreatedResponse({
    standardSchema: conversationListItemSchema,
    description: 'Создана (201 — мок-контракт)',
  })
  @ApiErrors(400, 401, 404)
  async findDirect(
    @GetUser() user: { id: string },
    @Param('userId', new ZodValidationPipe(uuidSchema)) peerId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<ConversationListItem> {
    const { item, created } = await this.conversations.findOrCreateDirect(user.id, peerId);
    if (created) void reply.status(201);
    return item;
  }

  @Patch(':id')
  @HttpCode(200)
  @Audit({ action: 'chat.conversation_patch', entity: 'conversation' })
  @ApiOperation({ summary: 'Персональные настройки: pinned/muted/snoozed/hidden' })
  @ApiOkResponse({ standardSchema: conversationListItemSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  patch(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body({
      schema: conversationUpdateBodySchema,
      pipes: [new ZodValidationPipe(conversationUpdateBodySchema)],
    })
    dto: ConversationUpdateBody,
  ): Promise<ConversationListItem> {
    return this.conversations.patch(user, id, dto);
  }

  @Put(':id/draft')
  @HttpCode(200)
  @Audit({ action: 'chat.draft_save', entity: 'conversation' })
  @ApiOperation({ summary: 'Сохранение черновика (пустой текст = удаление)' })
  @ApiOkResponse({
    standardSchema: conversationDraftSchema.nullable(),
    description: 'Черновик; null — очищен',
  })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  draft(
    @GetUser() user: { id: string },
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body({
      schema: saveConversationDraftBodySchema,
      pipes: [new ZodValidationPipe(saveConversationDraftBodySchema)],
    })
    dto: SaveConversationDraftBody,
  ): Promise<ConversationDraft | null> {
    return this.conversations.putDraft(user.id, id, dto.text);
  }

  @Patch(':id/info')
  @HttpCode(200)
  @Audit({ action: 'chat.conversation_rename', entity: 'conversation' })
  @ApiOperation({ summary: 'Переименование беседы (право changeInfo)' })
  @ApiOkResponse({ standardSchema: conversationListItemSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  updateInfo(
    @GetUser() user: { id: string },
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body({
      schema: conversationInfoBodySchema,
      pipes: [new ZodValidationPipe(conversationInfoBodySchema)],
    })
    dto: ConversationInfoBody,
  ): Promise<ConversationListItem> {
    return this.conversations.updateInfo(user.id, id, dto);
  }

  @Post(':id/avatar')
  @HttpCode(200)
  @Audit({ action: 'chat.conversation_avatar_set', entity: 'conversation' })
  @ApiOperation({ summary: 'Установка/смена аватара беседы (multipart, право changeInfo)' })
  @ApiOkResponse({ standardSchema: conversationListItemSchema })
  @ApiErrors(400, 401, 403, 404, 413)
  @ApiIdempotencyKey()
  async setAvatar(
    @GetUser() user: { id: string },
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Req() request: FastifyRequest,
  ): Promise<ConversationListItem> {
    const read = await this.readMultipart(request);
    const size = Number(read.fields['size']);
    if (!Number.isSafeInteger(size) || size < 0) {
      read.file.file.resume();
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'size field is required');
    }
    try {
      return await this.conversations.setAvatar(
        user.id,
        id,
        { name: read.file.filename || 'avatar', size },
        read.file.file,
      );
    } catch (error) {
      read.file.file.resume();
      throw error;
    }
  }

  @Delete(':id/avatar')
  @HttpCode(200)
  @Audit({ action: 'chat.conversation_avatar_remove', entity: 'conversation' })
  @ApiOperation({ summary: 'Убрать аватар беседы (право changeInfo)' })
  @ApiOkResponse({ standardSchema: conversationListItemSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  removeAvatar(
    @GetUser() user: { id: string },
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ): Promise<ConversationListItem> {
    return this.conversations.removeAvatar(user.id, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(Permission.CORE_ADMIN)
  @Audit({ action: 'chat.conversation_admin_delete', entity: 'conversation' })
  @ApiOperation({ summary: 'Полное удаление беседы администратором (право core.admin)' })
  @ApiNoContentResponse({ description: 'Беседа удалена полностью' })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async deleteByAdmin(
    @GetUser() user: { id: string },
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ): Promise<void> {
    await this.conversationDelete.deleteByAdmin(user.id, id);
  }

  /** Первая file-часть + текстовые поля ДО неё (канон @fastify/multipart,
   *  репро #57: поля после файловой части недетерминированы на больших телах). */
  private async readMultipart(
    request: FastifyRequest,
  ): Promise<{ file: MultipartFile; fields: Record<string, string> }> {
    const parts = request.parts();
    const fields: Record<string, string> = {};
    for await (const part of parts) {
      if (part.type === 'file') {
        return { file: part, fields };
      }
      if (part.fieldname in fields) continue; // дубль имени — берём первое
      fields[part.fieldname] = String(part.value);
    }
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'multipart/form-data with a file part is required',
    );
  }
}
