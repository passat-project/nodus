import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { projectNodePreviewSchema, type AuthUser, type ProjectNodePreview } from '@nodus/contracts';

import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { ProjectNodesRepository } from './project-nodes.repository.js';
import { ProjectsService } from './projects.service.js';

/**
 * Компактное превью папки структуры по id (`/api/v1/projects/nodes/:nodeId`, #1395):
 * используется инлайн-ссылками `portal://project_node/<id>` и `HoverCard`.
 * Регистрируется в `ProjectsModule` ДО `ProjectsController`, чтобы статический
 * префикс `nodes` не перехватывался параметрическим `GET /projects/:id`.
 * Скрытый проект или отсутствующая папка всегда дают `404` без оракула.
 */
@ApiTags('projects')
@ApiBearerAuth()
@RequireFeature('projects')
@Controller('projects/nodes')
export class ProjectNodePreviewController {
  constructor(
    private readonly nodes: ProjectNodesRepository,
    private readonly projects: ProjectsService,
  ) {}

  @Get(':nodeId')
  @ApiParam({
    name: 'nodeId',
    description: 'UUID папки структуры проекта',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOperation({ summary: 'Компактное превью папки проекта для инлайн-ссылок и HoverCard' })
  @ApiOkResponse({ standardSchema: projectNodePreviewSchema })
  @ApiErrors(400, 401, 404)
  async getPreview(
    @Param('nodeId', new ZodValidationPipe(z.uuid())) nodeId: string,
    @GetUser() user: AuthUser,
  ): Promise<ProjectNodePreview> {
    const preview = await this.nodes.findPreviewById(nodeId);
    if (!preview) throw DomainException.notFound('Project node not found');
    // Проверяем видимость проекта-владельца; при скрытом проекте маскируем сообщение под общий 404 без оракула.
    try {
      await this.projects.assertVisible(user, preview.projectId);
    } catch (error) {
      if (error instanceof DomainException && error.code === 'NOT_FOUND') {
        throw DomainException.notFound('Project node not found');
      }
      throw error;
    }
    return preview;
  }
}
