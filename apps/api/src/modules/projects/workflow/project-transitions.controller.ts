import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  executeActionBodySchema,
  executeProjectActionResultSchema,
  executeProjectTransitionResultSchema,
  executeTransitionBodySchema,
  projectActionsResponseSchema,
  projectStageSchema,
  projectStagesQuerySchema,
  projectTransitionsResponseSchema,
  type AuthUser,
  type ExecuteActionBody,
  type ExecuteProjectActionResult,
  type ExecuteProjectTransitionResult,
  type ExecuteTransitionBody,
  type ProjectStage,
  type ProjectStagesQuery,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ProjectTransitionsService } from './project-transitions.service.js';

const uuid = new ZodValidationPipe(z.uuid());

/**
 * Маршруты статусов и кнопок проекта (`/api/v1/projects/...`, #856):
 * статический `GET /projects/stages` (каталог стадий для фильтра списка) и
 * кнопки переходов/действий конкретной карточки. Регистрируется в модуле
 * раньше `ProjectsController`, чтобы статика `stages` перехватывалась до `:id`.
 */
@ApiTags('projects')
@ApiBearerAuth()
@RequireFeature('projects')
@Controller('projects')
export class ProjectTransitionsController {
  constructor(private readonly transitions: ProjectTransitionsService) {}

  @Get('stages')
  @ApiOperation({ summary: 'Каталог живых стадий маршрутов проектов (фильтр ?typeId)' })
  @ApiOkResponse({ standardSchema: z.array(projectStageSchema) })
  @ApiErrors(400, 401)
  stages(
    @Query({
      schema: projectStagesQuerySchema,
      pipes: [new ZodValidationPipe(projectStagesQuerySchema)],
    })
    query: ProjectStagesQuery,
  ): Promise<ProjectStage[]> {
    return this.transitions.stagesCatalog(query);
  }

  @Get(':id/transitions')
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Доступные переходы маршрута проекта (с причинами блокировки)' })
  @ApiOkResponse({ standardSchema: projectTransitionsResponseSchema })
  @ApiErrors(400, 401, 404)
  available(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<WorkflowTransition[]> {
    return this.transitions.listTransitions(user, id);
  }

  @Get(':id/actions')
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Доступные действия маршрута проекта (без смены статуса)' })
  @ApiOkResponse({ standardSchema: projectActionsResponseSchema })
  @ApiErrors(400, 401, 404)
  availableActions(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<WorkflowAction[]> {
    return this.transitions.listActions(user, id);
  }

  @Post(':id/transitions/:transitionId')
  @HttpCode(200)
  @Audit({ action: 'project.transition', entity: 'project' })
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({
    name: 'transitionId',
    description: 'UUID перехода',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOperation({ summary: 'Выполнить переход проекта (окно — form; обход — override + reason)' })
  @ApiOkResponse({ standardSchema: executeProjectTransitionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  execute(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('transitionId', uuid) transitionId: string,
    @Body({
      schema: executeTransitionBodySchema,
      pipes: [new ZodValidationPipe(executeTransitionBodySchema)],
    })
    body: ExecuteTransitionBody,
  ): Promise<ExecuteProjectTransitionResult> {
    return this.transitions.executeTransition(user, id, transitionId, body);
  }

  @Post(':id/actions/:actionId/press')
  @HttpCode(200)
  @Audit({ action: 'project.action', entity: 'project' })
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiParam({
    name: 'actionId',
    description: 'UUID действия',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOperation({ summary: 'Нажать действие маршрута проекта (без смены статуса)' })
  @ApiOkResponse({ standardSchema: executeProjectActionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  pressAction(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('actionId', uuid) actionId: string,
    @Body({
      schema: executeActionBodySchema,
      pipes: [new ZodValidationPipe(executeActionBodySchema)],
    })
    body: ExecuteActionBody,
  ): Promise<ExecuteProjectActionResult> {
    return this.transitions.pressAction(user, id, actionId, body);
  }
}
