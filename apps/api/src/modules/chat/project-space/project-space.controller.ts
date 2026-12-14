import { Body, Controller, Get, HttpCode, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  NO_PROJECT_SPACE_ID,
  conversationListItemSchema,
  conversationVaultPageSchema,
  listProjectConversationsQuerySchema,
  listProjectFeedQuerySchema,
  listProjectMessengerQuerySchema,
  listProjectVaultQuerySchema,
  paginatedSchema,
  patchProjectMessengerBodySchema,
  patchProjectMessengerResultSchema,
  projectFeedCardSchema,
  projectMessengerItemSchema,
  projectNodesSummarySchema,
  projectSpaceIdSchema,
  projectSpaceSummarySchema,
  vaultCountsSchema,
  type ConversationListItem,
  type ConversationVaultPage,
  type ListProjectConversationsQuery,
  type ListProjectFeedQuery,
  type ListProjectMessengerQuery,
  type ListProjectVaultQuery,
  type Paginated,
  type PatchProjectMessengerBody,
  type PatchProjectMessengerResult,
  type ProjectFeedCard,
  type ProjectMessengerItem,
  type ProjectNodesSummary,
  type ProjectSpaceSummary,
  type VaultCounts,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ProjectSpaceEntitiesService } from './project-space-entities.service.js';
import { ProjectSpaceService } from './project-space.service.js';
import { ProjectVaultService } from './project-vault.service.js';

const uuidSchema = z.uuid();

/**
 * Пространство проекта в мессенджере (`/api/v1/chat/projects`, #456, #1510):
 * список проектов и «Без проекта», закрепление/мьют проекта, общая «Лента»,
 * вкладки «Задачи»/«Письма», сводка папок и агрегированная витрина «О проекте».
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/projects')
export class ProjectSpaceController {
  constructor(
    private readonly projectSpace: ProjectSpaceService,
    private readonly entities: ProjectSpaceEntitiesService,
    private readonly projectVault: ProjectVaultService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Список проектов пользователя и «Без проекта» для вкладки «Проекты»' })
  @ApiOkResponse({ standardSchema: paginatedSchema(projectMessengerItemSchema) })
  @ApiErrors(400, 401)
  list(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Query({
      schema: listProjectMessengerQuerySchema,
      pipes: [new ZodValidationPipe(listProjectMessengerQuerySchema)],
    })
    query: ListProjectMessengerQuery,
  ): Promise<Paginated<ProjectMessengerItem>> {
    return this.projectSpace.listProjects(user, query);
  }

  @Patch(':projectId')
  @HttpCode(200)
  @Audit({ action: 'chat.project_patch', entity: 'project' })
  @ApiOperation({ summary: 'Закрепить/открепить или отключить звук всех бесед проекта' })
  @ApiOkResponse({ standardSchema: patchProjectMessengerResultSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  patch(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
    @Body({
      schema: patchProjectMessengerBodySchema,
      pipes: [new ZodValidationPipe(patchProjectMessengerBodySchema)],
    })
    dto: PatchProjectMessengerBody,
  ): Promise<PatchProjectMessengerResult> {
    return this.projectSpace.patchProject(user, projectId, dto);
  }

  @Get(':projectId/space-summary')
  @ApiOperation({
    summary: 'Сводка непрочитанных вкладок «Задачи»/«Письма» и состояния пространства',
  })
  @ApiOkResponse({ standardSchema: projectSpaceSummarySchema })
  @ApiErrors(400, 401, 404)
  spaceSummary(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('projectId', new ZodValidationPipe(projectSpaceIdSchema)) projectId: string,
  ): Promise<ProjectSpaceSummary> {
    return this.entities.spaceSummary(user, projectId);
  }

  @Get(':projectId/conversations')
  @ApiOperation({ summary: 'Список чатов задач или писем внутри проекта либо «Без проекта»' })
  @ApiOkResponse({ standardSchema: paginatedSchema(conversationListItemSchema) })
  @ApiErrors(400, 401, 404)
  listConversations(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('projectId', new ZodValidationPipe(projectSpaceIdSchema)) projectId: string,
    @Query({
      schema: listProjectConversationsQuerySchema,
      pipes: [new ZodValidationPipe(listProjectConversationsQuerySchema)],
    })
    query: ListProjectConversationsQuery,
  ): Promise<Paginated<ConversationListItem>> {
    return this.entities.listConversations(user, projectId, query);
  }

  @Get(':projectId/feed')
  @ApiOperation({ summary: 'Общая «Лента» проекта или «Без проекта» (ASC, 1 ветка = 1 карточка)' })
  @ApiOkResponse({ standardSchema: paginatedSchema(projectFeedCardSchema) })
  @ApiErrors(400, 401, 404)
  feed(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('projectId', new ZodValidationPipe(projectSpaceIdSchema)) projectId: string,
    @Query({
      schema: listProjectFeedQuerySchema,
      pipes: [new ZodValidationPipe(listProjectFeedQuerySchema)],
    })
    query: ListProjectFeedQuery,
  ): Promise<Paginated<ProjectFeedCard>> {
    if (projectId === NO_PROJECT_SPACE_ID) return this.entities.noProjectFeed(user, query);
    return this.projectSpace.feed(user, projectId, query);
  }

  @Get(':projectId/nodes-summary')
  @ApiOperation({ summary: 'Сводка живых чатов папок проекта для дерева вкладки «Папки»' })
  @ApiOkResponse({ standardSchema: projectNodesSummarySchema })
  @ApiErrors(400, 401, 404)
  nodesSummary(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
  ): Promise<ProjectNodesSummary> {
    return this.projectSpace.nodesSummary(user, projectId);
  }

  @Get(':projectId/attachments')
  @ApiOperation({ summary: 'Агрегированная витрина вложений и ссылок панели «О проекте»' })
  @ApiOkResponse({ standardSchema: conversationVaultPageSchema })
  @ApiErrors(400, 401, 404)
  attachments(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
    @Query({
      schema: listProjectVaultQuerySchema,
      pipes: [new ZodValidationPipe(listProjectVaultQuerySchema)],
    })
    query: ListProjectVaultQuery,
  ): Promise<ConversationVaultPage> {
    return this.projectVault.list(user, projectId, query);
  }

  @Get(':projectId/attachments/counts')
  @ApiOperation({ summary: 'Счётчики категорий агрегированной витрины панели «О проекте»' })
  @ApiOkResponse({ standardSchema: vaultCountsSchema })
  @ApiErrors(400, 401, 404)
  attachmentCounts(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
  ): Promise<VaultCounts> {
    return this.projectVault.counts(user, projectId);
  }
}
