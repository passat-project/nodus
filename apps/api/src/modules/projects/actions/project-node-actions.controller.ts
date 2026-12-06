import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  executeFolderActionBodySchema,
  executeFolderActionResponseSchema,
  folderAvailableActionsResponseSchema,
  type AuthUser,
  type ExecuteFolderActionBody,
  type ExecuteFolderActionResponse,
  type FolderAvailableActionsResponse,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { FolderActionsService } from './folder-actions.service.js';

/**
 * HTTP-контроллер действий типа папки без смены статуса (#865, ADR-0042):
 * доступ к проекту и права на конкретное действие проверяет сервис
 * (`assertVisible` + `deciders` + `conditions`/`validators`).
 */
@ApiTags('projects')
@ApiBearerAuth()
@RequireFeature('projects')
@Controller('projects/:projectId/nodes/:nodeId/actions')
export class ProjectNodeActionsController {
  constructor(private readonly actions: FolderActionsService) {}

  @Get()
  @ApiOperation({ summary: 'Доступные действия папки (панель свойств и контекстное меню)' })
  @ApiOkResponse({ standardSchema: folderAvailableActionsResponseSchema })
  @ApiErrors(400, 401, 404)
  available(
    @GetUser() user: AuthUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('nodeId', ParseUUIDPipe) nodeId: string,
  ): Promise<FolderAvailableActionsResponse> {
    return this.actions.available(user, projectId, nodeId);
  }

  @Post(':actionId/execute')
  @HttpCode(200)
  @Audit({ action: 'project.node_action_execute', entity: 'project_node' })
  @ApiOperation({ summary: 'Выполнить действие папки без смены статуса' })
  @ApiOkResponse({ standardSchema: executeFolderActionResponseSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  execute(
    @GetUser() user: AuthUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('nodeId', ParseUUIDPipe) nodeId: string,
    @Param('actionId', ParseUUIDPipe) actionId: string,
    @Body(new ZodValidationPipe(executeFolderActionBodySchema)) body: ExecuteFolderActionBody,
  ): Promise<ExecuteFolderActionResponse> {
    return this.actions.execute(user, projectId, nodeId, actionId, body);
  }
}
