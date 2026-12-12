import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  conversationGalleryPageSchema,
  conversationVaultPageSchema,
  listConversationGalleryQuerySchema,
  listConversationVaultQuerySchema,
  vaultCountsQuerySchema,
  vaultCountsSchema,
  type AuthUser,
  type ConversationGalleryPage,
  type ConversationVaultPage,
  type ListConversationGalleryQuery,
  type ListConversationVaultQuery,
  type VaultCounts,
  type VaultCountsQuery,
} from '@nodus/contracts';

import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { VaultGalleryService } from './vault-gallery.service.js';
import { VaultService } from './vault.service.js';

/**
 * Витрина беседы (#211) и сквозная медиа-галерея (#1465): серверные списки
 * вложений/ссылок панели «О чате» и двунаправленное окно фото+видео для
 * просмотрщика. Чтение — участник, решающий задачи или читатель «Ленты» проекта
 * (I8; не-участник без доступа: 404, канон «не палить наличие»).
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/conversations/:id')
export class VaultController {
  constructor(
    private readonly vault: VaultService,
    private readonly galleryService: VaultGalleryService,
  ) {}

  /** Счётчики категорий (панель-профиль Telegram-стиля) — O(1) из stats. */
  @Get('attachments/counts')
  @ApiOperation({
    summary:
      'Счётчики витрины по категориям image|video|audio|document|link (денормализованные, O(1))',
  })
  @ApiOkResponse({ standardSchema: vaultCountsSchema })
  @ApiErrors(400, 401, 404)
  counts(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(z.uuid())) conversationId: string,
    @Query({
      schema: vaultCountsQuerySchema,
      pipes: [new ZodValidationPipe(vaultCountsQuerySchema)],
    })
    query: VaultCountsQuery,
  ): Promise<VaultCounts> {
    return this.vault.counts(user, conversationId, query.threadRootId ?? null);
  }

  /** Двунаправленная сквозная медиа-галерея (фото + видео, модель Telegram, #1465). */
  @Get('attachments/gallery')
  @ApiOperation({
    summary:
      'Сквозная медиа-галерея беседы (фото/видео) с двунаправленной выборкой вокруг вложения или от курсора',
  })
  @ApiOkResponse({ standardSchema: conversationGalleryPageSchema })
  @ApiErrors(400, 401, 404)
  gallery(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(z.uuid())) conversationId: string,
    @Query({
      schema: listConversationGalleryQuerySchema,
      pipes: [new ZodValidationPipe(listConversationGalleryQuerySchema)],
    })
    query: ListConversationGalleryQuery,
  ): Promise<ConversationGalleryPage> {
    return this.galleryService.list(user, conversationId, query);
  }

  @Get('attachments')
  @ApiOperation({
    summary:
      'Витрина беседы: страница категории image|video|audio|document|link + счётчики всех категорий',
  })
  @ApiOkResponse({ standardSchema: conversationVaultPageSchema })
  @ApiErrors(400, 401, 404)
  list(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(z.uuid())) conversationId: string,
    @Query({
      schema: listConversationVaultQuerySchema,
      pipes: [new ZodValidationPipe(listConversationVaultQuerySchema)],
    })
    query: ListConversationVaultQuery,
  ): Promise<ConversationVaultPage> {
    return this.vault.list(user, conversationId, query);
  }
}
