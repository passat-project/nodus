import { Body, Controller, Get, HttpCode, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  listProjectFeedQuerySchema,
  listProjectMessengerQuerySchema,
  paginatedSchema,
  patchProjectMessengerBodySchema,
  patchProjectMessengerResultSchema,
  projectFeedCardSchema,
  projectMessengerItemSchema,
  projectNodesSummarySchema,
  type ListProjectFeedQuery,
  type ListProjectMessengerQuery,
  type Paginated,
  type PatchProjectMessengerBody,
  type PatchProjectMessengerResult,
  type ProjectFeedCard,
  type ProjectMessengerItem,
  type ProjectNodesSummary,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ProjectSpaceService } from './project-space.service.js';

const uuidSchema = z.uuid();

/**
 * Пространство проекта в мессенджере (`/api/v1/chat/projects`, #456):
 * список проектов вкладки «Проекты», закрепление/звук проекта, общая «Лента»
 * объекта и сводка живых папок для дерева вкладки «Папки».
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/projects')
export class ProjectSpaceController {
  constructor(private readonly projectSpace: ProjectSpaceService) {}

  @Get()
  @ApiOperation({ summary: 'Список проектов пользователя для вкладки «Проекты» мессенджера' })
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
  @ApiOperation({ summary: 'Закрепить/открепить или отключить звук проекта в мессенджере' })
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

  @Get(':projectId/feed')
  @ApiOperation({ summary: 'Общая «Лента» проекта (ASC, 1 ветка = 1 карточка, ≤ 2 превью)' })
  @ApiOkResponse({ standardSchema: paginatedSchema(projectFeedCardSchema) })
  @ApiErrors(400, 401, 404)
  feed(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
    @Query({
      schema: listProjectFeedQuerySchema,
      pipes: [new ZodValidationPipe(listProjectFeedQuerySchema)],
    })
    query: ListProjectFeedQuery,
  ): Promise<Paginated<ProjectFeedCard>> {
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
}
