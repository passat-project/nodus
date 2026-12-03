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
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  createKbSpaceSchema,
  kbProjectKnowledgeSchema,
  kbSpaceDetailSchema,
  kbSpaceListResponseSchema,
  linkProjectSpaceSchema,
  listKbSpacesQuerySchema,
  updateKbSpaceAccessSchema,
  updateKbSpaceSchema,
  type AuthUser,
  type CreateKbSpaceInput,
  type KbProjectKnowledge,
  type KbSpaceDetail,
  type KbSpaceListResponse,
  type LinkProjectSpaceInput,
  type ListKbSpacesQuery,
  type UpdateKbSpaceAccessInput,
  type UpdateKbSpaceInput,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { KbProjectLinksService } from './kb-project-links.service.js';
import { KbSpacesService } from './kb-spaces.service.js';

/** Схема валидации UUID-параметров пути. */
const uuidSchema = z.uuid();

/**
 * HTTP-контроллер баз знаний и связей с проектами (`/api/v1/kb/spaces`, `/api/v1/kb/projects/:projectId`) (#1208).
 */
@ApiTags('kb')
@ApiBearerAuth()
@RequireFeature('kb')
@Controller('kb')
export class KbSpacesController {
  constructor(
    private readonly spaces: KbSpacesService,
    private readonly projectLinks: KbProjectLinksService,
  ) {}

  @Get('spaces')
  @ApiOperation({ summary: 'Список баз знаний, доступных текущему пользователю' })
  @ApiOkResponse({ standardSchema: kbSpaceListResponseSchema })
  @ApiErrors(400, 401, 404)
  async listSpaces(
    @GetUser() user: AuthUser,
    @Query({
      schema: listKbSpacesQuerySchema,
      pipes: [new ZodValidationPipe(listKbSpacesQuerySchema)],
    })
    query: ListKbSpacesQuery,
  ): Promise<KbSpaceListResponse> {
    return this.spaces.listSpaces(user, query);
  }

  @Post('spaces')
  @Audit({ action: 'kb.space_create', entity: 'kb_space' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Создать корпоративную или проектную базу знаний' })
  @ApiCreatedResponse({ standardSchema: kbSpaceDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  async createSpace(
    @GetUser() user: AuthUser,
    @Body({
      schema: createKbSpaceSchema,
      pipes: [new ZodValidationPipe(createKbSpaceSchema)],
    })
    body: CreateKbSpaceInput,
  ): Promise<KbSpaceDetail> {
    return this.spaces.createSpace(user, body);
  }

  @Get('spaces/:spaceId')
  @ApiOperation({ summary: 'Карточка базы знаний и её правила доступа (для управляющих)' })
  @ApiOkResponse({ standardSchema: kbSpaceDetailSchema })
  @ApiErrors(400, 401, 404)
  async getSpace(
    @GetUser() user: AuthUser,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
  ): Promise<KbSpaceDetail> {
    return this.spaces.getSpace(user, spaceId);
  }

  @Patch('spaces/:spaceId')
  @Audit({ action: 'kb.space_update', entity: 'kb_space' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Обновить настройки и оформление базы знаний' })
  @ApiOkResponse({ standardSchema: kbSpaceDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  async updateSpace(
    @GetUser() user: AuthUser,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
    @Body({
      schema: updateKbSpaceSchema,
      pipes: [new ZodValidationPipe(updateKbSpaceSchema)],
    })
    body: UpdateKbSpaceInput,
  ): Promise<KbSpaceDetail> {
    return this.spaces.updateSpace(user, spaceId, body);
  }

  @Put('spaces/:spaceId/access')
  @Audit({ action: 'kb.space_access_update', entity: 'kb_space' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Обновить права доступа корпоративной базы знаний' })
  @ApiOkResponse({ standardSchema: kbSpaceDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  async replaceAccess(
    @GetUser() user: AuthUser,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
    @Body({
      schema: updateKbSpaceAccessSchema,
      pipes: [new ZodValidationPipe(updateKbSpaceAccessSchema)],
    })
    body: UpdateKbSpaceAccessInput,
  ): Promise<KbSpaceDetail> {
    return this.spaces.replaceAccess(user, spaceId, body);
  }

  @Post('spaces/:spaceId/archive')
  @Audit({ action: 'kb.space_archive', entity: 'kb_space' })
  @ApiIdempotencyKey()
  @HttpCode(200)
  @ApiOperation({ summary: 'Архивировать базу знаний' })
  @ApiOkResponse({ standardSchema: kbSpaceDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  async archiveSpace(
    @GetUser() user: AuthUser,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
  ): Promise<KbSpaceDetail> {
    return this.spaces.archiveSpace(user, spaceId);
  }

  @Post('spaces/:spaceId/restore')
  @Audit({ action: 'kb.space_restore', entity: 'kb_space' })
  @ApiIdempotencyKey()
  @HttpCode(200)
  @ApiOperation({ summary: 'Восстановить базу знаний из архива' })
  @ApiOkResponse({ standardSchema: kbSpaceDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  async restoreSpace(
    @GetUser() user: AuthUser,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
  ): Promise<KbSpaceDetail> {
    return this.spaces.restoreSpace(user, spaceId);
  }

  @Get('projects/:projectId')
  @ApiOperation({ summary: 'База знаний проекта и подключённые корпоративные справочники' })
  @ApiOkResponse({ standardSchema: kbProjectKnowledgeSchema })
  @ApiErrors(400, 401, 404)
  async getProjectKnowledge(
    @GetUser() user: AuthUser,
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
  ): Promise<KbProjectKnowledge> {
    return this.projectLinks.getProjectKnowledge(user, projectId);
  }

  @Post('projects/:projectId/links')
  @Audit({ action: 'kb.project_link_add', entity: 'kb_space' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Подключить корпоративную базу знаний к проекту' })
  @ApiCreatedResponse({ standardSchema: kbProjectKnowledgeSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  async linkProjectSpace(
    @GetUser() user: AuthUser,
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
    @Body({
      schema: linkProjectSpaceSchema,
      pipes: [new ZodValidationPipe(linkProjectSpaceSchema)],
    })
    body: LinkProjectSpaceInput,
  ): Promise<KbProjectKnowledge> {
    return this.projectLinks.linkProjectSpace(user, projectId, body.spaceId);
  }

  @Delete('projects/:projectId/links/:spaceId')
  @Audit({ action: 'kb.project_link_remove', entity: 'kb_space' })
  @ApiIdempotencyKey()
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({ summary: 'Отключить корпоративную базу знаний от проекта' })
  @ApiErrors(400, 401, 403, 404, 409)
  async unlinkProjectSpace(
    @GetUser() user: AuthUser,
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
    @Param('spaceId', new ZodValidationPipe(uuidSchema)) spaceId: string,
  ): Promise<void> {
    await this.projectLinks.unlinkProjectSpace(user, projectId, spaceId);
  }
}
