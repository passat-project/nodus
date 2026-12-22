import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  createKbPageSchema,
  kbPageDetailSchema,
  kbPageRevisionDetailSchema,
  kbPageRevisionListSchema,
  kbSpaceSearchResponseSchema,
  kbTreeQuerySchema,
  kbTreeResponseSchema,
  moveKbPageSchema,
  restoreKbRevisionSchema,
  searchKbSpaceQuerySchema,
  updateKbPageSchema,
  type AuthUser,
  type CreateKbPageInput,
  type KbPageDetail,
  type KbPageRevisionDetail,
  type KbPageRevisionList,
  type KbSpaceSearchResponse,
  type KbTreeQuery,
  type KbTreeResponse,
  type MoveKbPageInput,
  type RestoreKbRevisionInput,
  type SearchKbSpaceQuery,
  type UpdateKbPageInput,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { KbPagesTreeService } from './kb-pages-tree.service.js';
import { KbPagesService } from './kb-pages.service.js';

/** Схема UUID-параметра пути. */
const uuidSchema = z.uuid();
/** Схема положительного номера версии ревизии. */
const versionSchema = z.coerce.number().int().positive();

/**
 * HTTP-контроллер дерева, статей, переносов и версий модуля «База знаний» (#1208).
 */
@ApiTags('kb')
@ApiBearerAuth()
@RequireFeature('kb')
@Controller('kb')
export class KbPagesController {
  constructor(
    private readonly pages: KbPagesService,
    private readonly tree: KbPagesTreeService,
  ) {}

  @Get('spaces/:spaceId/tree')
  @ApiOperation({ summary: 'Дерево папок и статей базы знаний' })
  @ApiOkResponse({ standardSchema: kbTreeResponseSchema })
  @ApiErrors(400, 401, 404)
  async getTree(
    @GetUser() user: AuthUser,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
    @Query({
      schema: kbTreeQuerySchema,
      pipes: [new ZodValidationPipe(kbTreeQuerySchema)],
    })
    query: KbTreeQuery,
  ): Promise<KbTreeResponse> {
    return this.pages.getTree(user, spaceId, query.includeArchived);
  }

  @Get('spaces/:spaceId/search')
  @ApiOperation({ summary: 'Поиск статей внутри открытой базы знаний' })
  @ApiOkResponse({ standardSchema: kbSpaceSearchResponseSchema })
  @ApiErrors(400, 401, 404)
  async searchInSpace(
    @GetUser() user: AuthUser,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
    @Query({
      schema: searchKbSpaceQuerySchema,
      pipes: [new ZodValidationPipe(searchKbSpaceQuerySchema)],
    })
    query: SearchKbSpaceQuery,
  ): Promise<KbSpaceSearchResponse> {
    return this.tree.searchInSpace(user, spaceId, query);
  }

  @Post('spaces/:spaceId/pages')
  @Audit({ action: 'kb.page_create', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Создать статью или папку в базе знаний' })
  @ApiCreatedResponse({ standardSchema: kbPageDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  async createPage(
    @GetUser() user: AuthUser,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
    @Body({
      schema: createKbPageSchema,
      pipes: [new ZodValidationPipe(createKbPageSchema)],
    })
    body: CreateKbPageInput,
  ): Promise<KbPageDetail> {
    return this.pages.createPage(user, spaceId, body);
  }

  @Get('pages/:pageId')
  @ApiOperation({ summary: 'Открыть карточку статьи/папки (с Markdown, крошками и вложениями)' })
  @ApiOkResponse({ standardSchema: kbPageDetailSchema })
  @ApiErrors(400, 401, 404)
  async getPage(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
  ): Promise<KbPageDetail> {
    return this.pages.getPage(user, pageId);
  }

  @Patch('pages/:pageId')
  @Audit({ action: 'kb.page_update', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Обновить текст, заголовок, статус или закрепление статьи/папки' })
  @ApiOkResponse({ standardSchema: kbPageDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  async updatePage(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
    @Body({
      schema: updateKbPageSchema,
      pipes: [new ZodValidationPipe(updateKbPageSchema)],
    })
    body: UpdateKbPageInput,
  ): Promise<KbPageDetail> {
    return this.pages.updatePage(user, pageId, body);
  }

  @Post('pages/:pageId/move')
  @Audit({ action: 'kb.page_move', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @HttpCode(200)
  @ApiOperation({ summary: 'Переместить или переупорядочить узел в дереве базы знаний' })
  @ApiOkResponse({ standardSchema: kbTreeResponseSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  async movePage(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
    @Body({
      schema: moveKbPageSchema,
      pipes: [new ZodValidationPipe(moveKbPageSchema)],
    })
    body: MoveKbPageInput,
  ): Promise<KbTreeResponse> {
    return this.tree.movePage(user, pageId, body);
  }

  @Post('pages/:pageId/archive')
  @Audit({ action: 'kb.page_archive', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @HttpCode(200)
  @ApiOperation({ summary: 'Архивировать статью или папку вместе с поддеревом' })
  @ApiOkResponse({ standardSchema: kbPageDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  async archivePage(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
  ): Promise<KbPageDetail> {
    return this.pages.archivePage(user, pageId);
  }

  @Post('pages/:pageId/restore')
  @Audit({ action: 'kb.page_restore', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @HttpCode(200)
  @ApiOperation({ summary: 'Восстановить статью или папку из архива' })
  @ApiOkResponse({ standardSchema: kbPageDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  async restorePage(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
  ): Promise<KbPageDetail> {
    return this.pages.restorePage(user, pageId);
  }

  @Delete('pages/:pageId')
  @Audit({ action: 'kb.page_delete', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({ summary: 'Удалить пустой черновик или архивный узел' })
  @ApiErrors(400, 401, 403, 404, 409)
  async deletePage(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
  ): Promise<void> {
    await this.pages.deletePage(user, pageId);
  }

  @Get('pages/:pageId/revisions')
  @ApiOperation({ summary: 'История версий статьи' })
  @ApiOkResponse({ standardSchema: kbPageRevisionListSchema })
  @ApiErrors(400, 401, 404)
  async listRevisions(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
  ): Promise<KbPageRevisionList> {
    return this.tree.listRevisions(user, pageId);
  }

  @Get('pages/:pageId/revisions/:version')
  @ApiOperation({ summary: 'Просмотр содержимого конкретной ревизии статьи' })
  @ApiOkResponse({ standardSchema: kbPageRevisionDetailSchema })
  @ApiErrors(400, 401, 404)
  async getRevision(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
    @Param('version', new ZodValidationPipe(versionSchema)) version: number,
  ): Promise<KbPageRevisionDetail> {
    return this.tree.getRevision(user, pageId, version);
  }

  @Post('pages/:pageId/revisions/:version/restore')
  @Audit({ action: 'kb.page_revision_restore', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @HttpCode(200)
  @ApiOperation({ summary: 'Восстановить статью из указанной версии (создаётся новая версия)' })
  @ApiOkResponse({ standardSchema: kbPageDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  async restoreRevision(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
    @Param('version', new ZodValidationPipe(versionSchema)) version: number,
    @Body({
      schema: restoreKbRevisionSchema,
      pipes: [new ZodValidationPipe(restoreKbRevisionSchema)],
    })
    body?: RestoreKbRevisionInput,
  ): Promise<KbPageDetail> {
    return this.tree.restoreRevision(user, pageId, version, body?.expectedVersion);
  }
}
