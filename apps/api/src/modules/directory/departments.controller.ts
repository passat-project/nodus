import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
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
  departmentNodeSchema,
  type AuthUser,
  createDepartmentSchema,
  Permission,
  updateDepartmentSchema,
  type CreateDepartmentDto,
  type DepartmentNode,
  type OrgUnitKind,
  type UpdateDepartmentDto,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { DepartmentsService } from './departments.service.js';

const treeQuerySchema = z.object({
  kind: z.literal('management').default('management'),
});

/** Создание — только управленческая структура: юридические справочники удалены (#1060). */
const createBodySchema = createDepartmentSchema.extend({
  kind: z.literal('management').default('management'),
});

/** Оргструктура (`/api/v1/directory/departments`): дерево, CRUD, удаление. */
@ApiTags('directory')
@ApiBearerAuth()
@Controller('directory/departments')
export class DepartmentsController {
  constructor(private readonly departmentsService: DepartmentsService) {}

  @Get('tree')
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Дерево оргструктуры (управленческое или юридическое)' })
  @ApiOkResponse({ standardSchema: departmentNodeSchema, isArray: true })
  @ApiErrors(400, 401, 403)
  tree(
    @Query({ schema: treeQuerySchema, pipes: [new ZodValidationPipe(treeQuerySchema)] })
    query: {
      kind: OrgUnitKind;
    },
  ): Promise<DepartmentNode[]> {
    return this.departmentsService.getTree(query.kind);
  }

  @Get(':id')
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Подразделение по идентификатору' })
  @ApiParam({
    name: 'id',
    description: 'UUID подразделения',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({ standardSchema: departmentNodeSchema })
  @ApiErrors(401, 403, 404)
  getById(@Param('id', ParseUUIDPipe) id: string): Promise<DepartmentNode> {
    return this.departmentsService.getById(id);
  }

  @Post()
  @RequirePermissions(Permission.DIRECTORY_MANAGE)
  @Audit({ action: 'directory.department.create', entity: 'department' })
  @ApiOperation({ summary: 'Создание подразделения' })
  @ApiCreatedResponse({ standardSchema: departmentNodeSchema })
  @ApiErrors(400, 401, 403, 409)
  @ApiIdempotencyKey()
  create(
    @Body({
      schema: createBodySchema,
      pipes: [new ZodValidationPipe(createBodySchema)],
    })
    dto: CreateDepartmentDto,
    @GetUser() actor: AuthUser,
  ): Promise<DepartmentNode> {
    return this.departmentsService.create(dto, actor);
  }

  @Patch(':id')
  @RequirePermissions(Permission.DIRECTORY_MANAGE)
  @Audit({ action: 'directory.department.update', entity: 'department' })
  @ApiOperation({ summary: 'Обновление подразделения' })
  @ApiParam({
    name: 'id',
    description: 'UUID подразделения',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOkResponse({ standardSchema: departmentNodeSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({
      schema: updateDepartmentSchema,
      pipes: [new ZodValidationPipe(updateDepartmentSchema)],
    })
    dto: UpdateDepartmentDto,
    @GetUser() actor: AuthUser,
  ): Promise<DepartmentNode> {
    return this.departmentsService.update(id, dto, actor);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(Permission.DIRECTORY_MANAGE)
  @Audit({ action: 'directory.department.delete', entity: 'department' })
  @ApiOperation({ summary: 'Удаление подразделения с переносом детей и сотрудников' })
  @ApiParam({
    name: 'id',
    description: 'UUID подразделения',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiNoContentResponse({ description: 'Подразделение удалено' })
  @ApiErrors(401, 403, 404, 409)
  @ApiIdempotencyKey()
  delete(@Param('id', ParseUUIDPipe) id: string, @GetUser() actor: AuthUser): Promise<void> {
    return this.departmentsService.delete(id, actor);
  }
}
