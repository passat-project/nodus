import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  Permission,
  previewStartWorksBodySchema,
  previewStartWorksResponseSchema,
  projectInstanceSchemeResponseSchema,
  projectSchemeLayoutPatchSchema,
  saveProjectSchemeLayoutResultSchema,
  updateProjectInstanceSchemeBodySchema,
  type AuthUser,
  type PreviewStartWorksBody,
  type PreviewStartWorksResponse,
  type ProjectInstanceSchemeResponse,
  type ProjectSchemeLayoutPatch,
  type SaveProjectSchemeLayoutResult,
  type UpdateProjectInstanceSchemeBody,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ProjectSchemeLayoutService } from './project-scheme-layout.helpers.js';
import { ProjectSchemeService } from './project-scheme.service.js';

const uuidParam = z.uuid();

/**
 * Контроллер схемы идущего проекта и превью стартовых работ (#38 п.15–16):
 * - `POST /projects/scheme/preview-start` — превью стартовых работ (регистрируется до `projects/:id`);
 * - `GET /projects/:id/scheme` — чтение схемы проекта (доступно всем, кому виден проект);
 * - `PUT /projects/:id/scheme` — сохранение будущих шагов схемы с обязательной причиной
 *   (проверка прав на сервере: `project.setup.manage` или руководитель проекта; помощники — нет).
 */
@ApiTags('projects')
@ApiBearerAuth()
@RequireFeature('projects')
@Controller('projects')
export class ProjectSchemeController {
  constructor(
    private readonly schemeService: ProjectSchemeService,
    private readonly layoutService: ProjectSchemeLayoutService,
  ) {}

  @Post('scheme/preview-start')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Превью стартовых работ схемы для страницы «Исполнители и сроки» (#38 п.16)',
  })
  @ApiOkResponse({ standardSchema: previewStartWorksResponseSchema })
  @ApiErrors(400, 401, 404)
  previewStartWorks(
    @GetUser() user: AuthUser,
    @Body({
      schema: previewStartWorksBodySchema,
      pipes: [new ZodValidationPipe(previewStartWorksBodySchema)],
    })
    body: PreviewStartWorksBody,
  ): Promise<PreviewStartWorksResponse> {
    return this.schemeService.previewStartWorks(user, body);
  }

  @Put('types/:id/scheme/layout')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.type_scheme_layout_save', entity: 'project_type' })
  @ApiParam({
    name: 'id',
    description: 'UUID типа проекта',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOperation({
    summary: 'Сохранить визуальную раскладку схемы типа проекта без публикации (#1376)',
  })
  @ApiOkResponse({ standardSchema: saveProjectSchemeLayoutResultSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  saveTypeSchemeLayout(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
    @Body({
      schema: projectSchemeLayoutPatchSchema,
      pipes: [new ZodValidationPipe(projectSchemeLayoutPatchSchema)],
    })
    body: ProjectSchemeLayoutPatch,
  ): Promise<SaveProjectSchemeLayoutResult> {
    return this.layoutService.saveTypeSchemeLayout(user, id, body);
  }

  @Get(':id/scheme')
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Получить схему идущего проекта (маршрут, дерево, карточки, связи)' })
  @ApiOkResponse({ standardSchema: projectInstanceSchemeResponseSchema })
  @ApiErrors(400, 401, 404)
  getInstanceScheme(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
  ): Promise<ProjectInstanceSchemeResponse> {
    return this.schemeService.getInstanceScheme(user, id);
  }

  @Put(':id/scheme')
  @Audit({ action: 'project.scheme_update', entity: 'project' })
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({
    summary:
      'Сохранить правку будущих шагов схемы идущего проекта с обязательной причиной (#38 п.15)',
  })
  @ApiOkResponse({ standardSchema: projectInstanceSchemeResponseSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  updateInstanceScheme(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
    @Body({
      schema: updateProjectInstanceSchemeBodySchema,
      pipes: [new ZodValidationPipe(updateProjectInstanceSchemeBodySchema)],
    })
    body: UpdateProjectInstanceSchemeBody,
  ): Promise<ProjectInstanceSchemeResponse> {
    return this.schemeService.updateInstanceScheme(user, id, body);
  }

  @Put(':id/scheme/layout')
  @Audit({ action: 'project.scheme_layout_save', entity: 'project' })
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({
    summary: 'Сохранить визуальную раскладку схемы идущего проекта без причины (#1376)',
  })
  @ApiOkResponse({ standardSchema: saveProjectSchemeLayoutResultSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  saveInstanceSchemeLayout(
    @GetUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
    @Body({
      schema: projectSchemeLayoutPatchSchema,
      pipes: [new ZodValidationPipe(projectSchemeLayoutPatchSchema)],
    })
    body: ProjectSchemeLayoutPatch,
  ): Promise<SaveProjectSchemeLayoutResult> {
    return this.layoutService.saveInstanceSchemeLayout(user, id, body);
  }
}
