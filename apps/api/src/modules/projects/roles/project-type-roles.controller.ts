import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  createProjectTypeRoleBodySchema,
  Permission,
  projectTypeRoleIdSchema,
  projectTypeRoleSchema,
  updateProjectTypeRoleBodySchema,
  type AuthUser,
  type CreateProjectTypeRoleBody,
  type ProjectTypeRole,
  type UpdateProjectTypeRoleBody,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import {
  ProjectTypeRolesService,
  type ProjectTypeRoleUsage,
} from './project-type-roles.service.js';

const uuidParam = z.uuid();
const usageSchema = z.object({
  roleId: z.string(),
  fieldId: z.uuid(),
  projectTypes: z.array(z.object({ id: z.uuid(), name: z.string() })),
  projects: z.array(z.object({ id: z.uuid(), name: z.string() })),
});

/**
 * Контроллер именованных ролей типа проекта (#38 п.13, п.20):
 * - чтение списка ролей доступно авторизованным (как каталог типов проектов);
 * - создание, правка, удаление и просмотр использования — право `project.setup.manage`.
 */
@ApiTags('projects')
@ApiBearerAuth()
@RequireFeature('projects')
@Controller('projects/types/:typeId/roles')
export class ProjectTypeRolesController {
  constructor(private readonly roles: ProjectTypeRolesService) {}

  @Get()
  @ApiParam({
    name: 'typeId',
    description: 'UUID типа проекта',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOperation({ summary: 'Список именованных ролей типа проекта' })
  @ApiOkResponse({ standardSchema: z.array(projectTypeRoleSchema) })
  @ApiErrors(400, 401, 404)
  list(
    @Param('typeId', new ZodValidationPipe(uuidParam)) typeId: string,
  ): Promise<ProjectTypeRole[]> {
    return this.roles.list(typeId);
  }

  @Post()
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.type_role_create', entity: 'project_type' })
  @ApiParam({
    name: 'typeId',
    description: 'UUID типа проекта',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOperation({
    summary: 'Создать роль типа проекта (создаёт или привязывает атрибут сотрудника)',
  })
  @ApiCreatedResponse({ standardSchema: projectTypeRoleSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  create(
    @Param('typeId', new ZodValidationPipe(uuidParam)) typeId: string,
    @Body({
      schema: createProjectTypeRoleBodySchema,
      pipes: [new ZodValidationPipe(createProjectTypeRoleBodySchema)],
    })
    dto: CreateProjectTypeRoleBody,
    @GetUser() actor: AuthUser,
  ): Promise<ProjectTypeRole> {
    return this.roles.create(typeId, dto, actor.id);
  }

  @Patch(':roleId')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.type_role_update', entity: 'project_type' })
  @ApiParam({
    name: 'typeId',
    description: 'UUID типа проекта',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({ name: 'roleId', description: 'ID роли', schema: { type: 'string' } })
  @ApiOperation({ summary: 'Обновить роль типа проекта (название, источник, показ в форме)' })
  @ApiOkResponse({ standardSchema: projectTypeRoleSchema })
  @ApiErrors(400, 401, 403, 404, 422)
  @ApiIdempotencyKey()
  update(
    @Param('typeId', new ZodValidationPipe(uuidParam)) typeId: string,
    @Param('roleId', new ZodValidationPipe(projectTypeRoleIdSchema)) roleId: string,
    @Body({
      schema: updateProjectTypeRoleBodySchema,
      pipes: [new ZodValidationPipe(updateProjectTypeRoleBodySchema)],
    })
    dto: UpdateProjectTypeRoleBody,
    @GetUser() actor: AuthUser,
  ): Promise<ProjectTypeRole> {
    return this.roles.update(typeId, roleId, dto, actor.id);
  }

  @Get(':roleId/usage')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @ApiParam({
    name: 'typeId',
    description: 'UUID типа проекта',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({ name: 'roleId', description: 'ID роли', schema: { type: 'string' } })
  @ApiOperation({ summary: 'Где используется роль (схемы типов проектов и активных проектов)' })
  @ApiOkResponse({ standardSchema: usageSchema })
  @ApiErrors(400, 401, 403, 404)
  usage(
    @Param('typeId', new ZodValidationPipe(uuidParam)) typeId: string,
    @Param('roleId', new ZodValidationPipe(projectTypeRoleIdSchema)) roleId: string,
    @GetUser() actor: AuthUser,
  ): Promise<ProjectTypeRoleUsage> {
    return this.roles.usage(typeId, roleId, actor);
  }

  @Delete(':roleId')
  @HttpCode(204)
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.type_role_delete', entity: 'project_type' })
  @ApiParam({
    name: 'typeId',
    description: 'UUID типа проекта',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiParam({ name: 'roleId', description: 'ID роли', schema: { type: 'string' } })
  @ApiOperation({ summary: 'Удалить роль из типа проекта' })
  @ApiNoContentResponse({ description: 'Роль удалена из типа проекта' })
  @ApiErrors(400, 401, 403, 404)
  remove(
    @Param('typeId', new ZodValidationPipe(uuidParam)) typeId: string,
    @Param('roleId', new ZodValidationPipe(projectTypeRoleIdSchema)) roleId: string,
    @GetUser() actor: AuthUser,
  ): Promise<void> {
    return this.roles.remove(typeId, roleId, actor.id);
  }
}
