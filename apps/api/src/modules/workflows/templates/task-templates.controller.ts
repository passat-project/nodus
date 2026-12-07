import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  ErrorCode,
  Permission,
  createTaskTemplateBodySchema,
  taskTemplateSchema,
  updateTaskTemplateBodySchema,
  type AuthUser,
  type CreateTaskTemplateBody,
  type TaskTemplate,
  type UpdateTaskTemplateBody,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { TaskTemplatesService } from './task-templates.service.js';

const uuid = new ZodValidationPipe(z.uuid());

/** `?archived=include` — вместе с архивом (по умолчанию только живые). */
const templateListQuerySchema = z.object({ archived: z.enum(['include']).optional() });
type TemplateListQuery = z.infer<typeof templateListQuerySchema>;

/**
 * Шаблоны задач у типа (#436): раздел «Шаблоны» настройки типа задачи.
 * Права как у правки типа процесса (`workflow.manage`): шаблон — часть
 * настройки автоматизации, а не публичный справочник. Мутации —
 * `Idempotency-Key` (ADR-0005) + аудит; удаление — архив.
 */
@ApiTags('workflows')
@ApiBearerAuth()
@Controller('workflows')
export class TaskTemplatesController {
  constructor(private readonly templates: TaskTemplatesService) {}

  @Get('templates')
  @ApiOperation({ summary: 'Все живые шаблоны задач (для настройки действий папок и процессов)' })
  @ApiOkResponse({ standardSchema: z.array(taskTemplateSchema) })
  @ApiErrors(401, 403)
  listAll(@GetUser() user: AuthUser): Promise<TaskTemplate[]> {
    if (
      !user.permissions.includes(Permission.WORKFLOW_MANAGE) &&
      !user.permissions.includes(Permission.PROJECT_SETUP_MANAGE)
    ) {
      throw new DomainException(
        ErrorCode.FORBIDDEN,
        'Insufficient permissions',
        { requiredAny: [Permission.WORKFLOW_MANAGE, Permission.PROJECT_SETUP_MANAGE] },
        403,
      );
    }
    return this.templates.listAllLive(user);
  }

  @Get('types/:typeId/templates')
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @ApiOperation({ summary: 'Шаблоны задач типа (archived=include — с архивом)' })
  @ApiOkResponse({ standardSchema: z.array(taskTemplateSchema) })
  @ApiErrors(400, 401, 403, 404)
  list(
    @Param('typeId', uuid) typeId: string,
    @Query({
      schema: templateListQuerySchema,
      pipes: [new ZodValidationPipe(templateListQuerySchema)],
    })
    query: TemplateListQuery,
  ): Promise<TaskTemplate[]> {
    return this.templates.list(typeId, query.archived ?? 'exclude');
  }

  @Post('types/:typeId/templates')
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'workflow.template_create', entity: 'task_template' })
  @ApiOperation({ summary: 'Новый шаблон задачи у типа (в конец списка)' })
  @ApiCreatedResponse({ standardSchema: taskTemplateSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  create(
    @Param('typeId', uuid) typeId: string,
    @Body({
      schema: createTaskTemplateBodySchema,
      pipes: [new ZodValidationPipe(createTaskTemplateBodySchema)],
    })
    body: CreateTaskTemplateBody,
  ): Promise<TaskTemplate> {
    return this.templates.create(typeId, body);
  }

  @Patch('templates/:id')
  @HttpCode(200)
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'workflow.template_update', entity: 'task_template' })
  @ApiOperation({ summary: 'Поля шаблона (переданные разделы заменяются)' })
  @ApiOkResponse({ standardSchema: taskTemplateSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  update(
    @Param('id', uuid) id: string,
    @Body({
      schema: updateTaskTemplateBodySchema,
      pipes: [new ZodValidationPipe(updateTaskTemplateBodySchema)],
    })
    body: UpdateTaskTemplateBody,
  ): Promise<TaskTemplate> {
    return this.templates.update(id, body);
  }

  @Post('templates/:id/archive')
  @HttpCode(200)
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'workflow.template_archive', entity: 'task_template' })
  @ApiOperation({ summary: 'Шаблон в архив (ссылки кнопок переживают)' })
  @ApiOkResponse({ standardSchema: taskTemplateSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  archive(@Param('id', uuid) id: string): Promise<TaskTemplate> {
    return this.templates.setArchived(id, true);
  }

  @Post('templates/:id/restore')
  @HttpCode(200)
  @RequirePermissions(Permission.WORKFLOW_MANAGE)
  @Audit({ action: 'workflow.template_restore', entity: 'task_template' })
  @ApiOperation({ summary: 'Вернуть шаблон из архива' })
  @ApiOkResponse({ standardSchema: taskTemplateSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  restore(@Param('id', uuid) id: string): Promise<TaskTemplate> {
    return this.templates.setArchived(id, false);
  }
}
