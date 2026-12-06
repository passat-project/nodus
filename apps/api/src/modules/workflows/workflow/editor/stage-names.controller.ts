import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  Permission,
  workflowStageNamesQuerySchema,
  workflowStageNamesSchema,
  type AuthUser,
  type WorkflowStageName,
  type WorkflowStageNamesQuery,
} from '@nodus/contracts';

import { GetUser } from '../../../../core/decorators/get-user.decorator.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import { ApiErrors } from '../../../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../../../core/pipes/zod-validation.pipe.js';
import { WorkflowStageNamesService } from './stage-names.service.js';

/**
 * Подсказки имён статусов (#430, #856): только настройщикам процессов своей
 * категории (`project.setup.manage` для проектов, `workflow.manage` для задач/писем).
 */
@ApiTags('workflows')
@ApiBearerAuth()
@Controller('workflows')
export class WorkflowStageNamesController {
  constructor(private readonly names: WorkflowStageNamesService) {}

  @Get('stage-names')
  @ApiOperation({ summary: 'Имена статусов для подсказок редактора' })
  @ApiOkResponse({ standardSchema: workflowStageNamesSchema })
  @ApiErrors(400, 401, 403)
  list(
    @GetUser() user: AuthUser,
    @Query({
      schema: workflowStageNamesQuerySchema,
      pipes: [new ZodValidationPipe(workflowStageNamesQuerySchema)],
    })
    query: WorkflowStageNamesQuery,
  ): Promise<WorkflowStageName[]> {
    const required =
      query.category === 'project' ? Permission.PROJECT_SETUP_MANAGE : Permission.WORKFLOW_MANAGE;
    if (!user.permissions.includes(required)) {
      throw DomainException.forbidden(`Missing required permission: ${required}`);
    }
    return this.names.list(query);
  }
}
