import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  Permission,
  workflowRuleRunsQuerySchema,
  workflowRuleRunsSchema,
  workflowRuleStateSchema,
  workflowRuleStatesSchema,
  type AuthUser,
  type WorkflowRuleRuns,
  type WorkflowRuleRunsQuery,
  type WorkflowRuleState,
  type WorkflowRuleStates,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { WorkflowRulesService } from './workflow-rules.service.js';

const uuid = new ZodValidationPipe(z.uuid());
const ruleIdPipe = new ZodValidationPipe(z.string().min(1).max(64));

/**
 * Журнал и включение правил процесса (#448): «почему не сработало» (последние
 * запуски с причиной и тем, что сделали шаги), сбои подряд и автоотключение,
 * ручное включение после исправления. Права — как на правку маршрута
 * (`workflow.manage`): журнал показывает настройку автоматизации.
 */
@ApiTags('workflows')
@ApiBearerAuth()
@RequirePermissions(Permission.WORKFLOW_MANAGE)
@Controller('workflows')
export class WorkflowRulesController {
  constructor(private readonly rules: WorkflowRulesService) {}

  @Get(':workflowId/rules/states')
  @ApiOperation({ summary: 'Состояния правил маршрута: сбои подряд и автоотключение' })
  @ApiOkResponse({ standardSchema: workflowRuleStatesSchema })
  @ApiErrors(400, 401, 403, 404)
  states(@Param('workflowId', uuid) workflowId: string): Promise<WorkflowRuleStates> {
    return this.rules.states(workflowId);
  }

  @Get(':workflowId/rules/:ruleId/runs')
  @ApiOperation({ summary: 'Последние запуски правила: итог, причина и что сделали шаги' })
  @ApiOkResponse({ standardSchema: workflowRuleRunsSchema })
  @ApiErrors(400, 401, 403, 404)
  runs(
    @GetUser() user: AuthUser,
    @Param('workflowId', uuid) workflowId: string,
    @Param('ruleId', ruleIdPipe) ruleId: string,
    @Query({
      schema: workflowRuleRunsQuerySchema,
      pipes: [new ZodValidationPipe(workflowRuleRunsQuerySchema)],
    })
    query: WorkflowRuleRunsQuery,
  ): Promise<WorkflowRuleRuns> {
    return this.rules.runs(user, workflowId, ruleId, query);
  }

  @Post(':workflowId/rules/:ruleId/enable')
  @HttpCode(200)
  @Audit({ action: 'workflow.rule_enable', entity: 'workflow' })
  @ApiOperation({ summary: 'Включить правило снова: сброс сбоев и автоотключения' })
  @ApiOkResponse({ standardSchema: workflowRuleStateSchema })
  @ApiErrors(400, 401, 403, 404)
  enable(
    @Param('workflowId', uuid) workflowId: string,
    @Param('ruleId', ruleIdPipe) ruleId: string,
  ): Promise<WorkflowRuleState> {
    return this.rules.enable(workflowId, ruleId);
  }
}
