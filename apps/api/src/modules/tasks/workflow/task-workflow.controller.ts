import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  executeActionBodySchema,
  executeTransitionBodySchema,
  executeTransitionResultSchema,
  workflowActionSchema,
  workflowTransitionSchema,
  type AuthUser,
  type ExecuteActionBody,
  type ExecuteTransitionBody,
  type ExecuteTransitionResult,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { TaskTransitionsService } from './task-transitions.service.js';

const uuid = new ZodValidationPipe(z.uuid());

/**
 * Маршрут задачи: доступные кнопки переходов и действий без смены статуса (ADR-0020).
 * Эндпоинты личных колонок «Моего плана» сняты в #438 (таблица БД — в #439).
 */
@ApiTags('tasks')
@ApiBearerAuth()
@RequireFeature('tasks')
@Controller('tasks')
export class TaskWorkflowController {
  constructor(private readonly transitions: TaskTransitionsService) {}

  @Get(':id/transitions')
  @ApiOperation({ summary: 'Доступные переходы маршрута (с причинами блокировки)' })
  @ApiOkResponse({ standardSchema: z.array(workflowTransitionSchema) })
  @ApiErrors(400, 401, 404)
  available(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<WorkflowTransition[]> {
    return this.transitions.listFor(user, id);
  }

  @Get(':id/actions')
  @ApiOperation({ summary: 'Доступные действия маршрута (без смены статуса)' })
  @ApiOkResponse({ standardSchema: z.array(workflowActionSchema) })
  @ApiErrors(400, 401, 404)
  availableActions(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<WorkflowAction[]> {
    return this.transitions.listActionsFor(user, id);
  }

  @Post(':id/actions/:actionId/press')
  @HttpCode(200)
  @Audit({ action: 'task.action', entity: 'task' })
  @ApiOperation({ summary: 'Нажать действие маршрута: данные окна, статус не меняется' })
  @ApiOkResponse({ standardSchema: executeTransitionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  press(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('actionId', uuid) actionId: string,
    @Body({
      schema: executeActionBodySchema,
      pipes: [new ZodValidationPipe(executeActionBodySchema)],
    })
    body: ExecuteActionBody,
  ): Promise<ExecuteTransitionResult> {
    return this.transitions.pressActionFor(user, id, actionId, body);
  }

  @Post(':id/transitions/:transitionId')
  @HttpCode(200)
  @Audit({ action: 'task.transition', entity: 'task' })
  @ApiOperation({ summary: 'Выполнить переход (окно — form; обход — override + reason)' })
  @ApiOkResponse({ standardSchema: executeTransitionResultSchema })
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
  ): Promise<ExecuteTransitionResult> {
    return this.transitions.executeFor(user, id, transitionId, body);
  }
}
