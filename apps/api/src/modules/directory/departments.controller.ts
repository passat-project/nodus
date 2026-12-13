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
import {
  departmentNodeSchema,
  departmentTreeQuerySchema,
  type AuthUser,
  createDepartmentSchema,
  Permission,
  reorderDepartmentsSchema,
  updateDepartmentSchema,
  type CreateDepartmentDto,
  type DepartmentNode,
  type DepartmentTreeQuery,
  type ReorderDepartmentsDto,
  type UpdateDepartmentDto,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { DepartmentsService } from './departments.service.js';

/** Оргструктура (`/api/v1/directory/departments`): дерево, CRUD, удаление. */
@ApiTags('directory')
@ApiBearerAuth()
@Controller('directory/departments')
export class DepartmentsController {
  constructor(private readonly departmentsService: DepartmentsService) {}

  @Get('tree')
  @RequirePermissions(Permission.DIRECTORY_READ)
  @ApiOperation({ summary: 'Дерево управленческой оргструктуры' })
  @ApiOkResponse({ standardSchema: departmentNodeSchema, isArray: true })
  @ApiErrors(400, 401, 403)
  tree(
    @Query({
      schema: departmentTreeQuerySchema,
      pipes: [new ZodValidationPipe(departmentTreeQuerySchema)],
    })
    query: DepartmentTreeQuery,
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
      schema: createDepartmentSchema,
      pipes: [new ZodValidationPipe(createDepartmentSchema)],
    })
    dto: CreateDepartmentDto,
    @GetUser() actor: AuthUser,
  ): Promise<DepartmentNode> {
    return this.departmentsService.create(dto, actor);
  }

  /** Пакетная перестановка и раскладка детей одного родителя (#1483):
   *  маршрут объявлен ДО `:id`, чтобы `reorder` не парсился как UUID. */
  @Patch('reorder')
  @HttpCode(204)
  @RequirePermissions(Permission.DIRECTORY_MANAGE)
  @Audit({ action: 'directory.department.reorder', entity: 'department' })
  @ApiOperation({ summary: 'Перестановка порядка и колонок дочерних подразделений' })
  @ApiNoContentResponse({ description: 'Порядок и колонки обновлены' })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  reorder(
    @Body({
      schema: reorderDepartmentsSchema,
      pipes: [new ZodValidationPipe(reorderDepartmentsSchema)],
    })
    dto: ReorderDepartmentsDto,
    @GetUser() actor: AuthUser,
  ): Promise<void> {
    return this.departmentsService.reorder(dto, actor);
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
