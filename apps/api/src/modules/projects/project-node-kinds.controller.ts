import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  Permission,
  nodeKindCreateBodySchema,
  nodeKindListSchema,
  nodeKindSchema,
  nodeKindUpdateBodySchema,
  projectSchemeUsageResponseSchema,
  type AuthUser,
  type NodeKind,
  type NodeKindCreateBody,
  type NodeKindUpdateBody,
  type ProjectSchemeUsageResponse,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { FolderIndicatorHydratorService } from './indicators/folder-indicator-hydrator.service.js';
import { NodeKindsService } from './node-kinds.service.js';
import { ProjectSchemeUsageService } from './scheme/project-scheme-usage.service.js';

const idParamSchema = z.uuid();

/**
 * Справочник видов папок структуры (#467, #556, ADR-0030 «Дополнение»):
 * ярлык (значок + цвет) и конфигурация вида (форма создания + возможности);
 * создание/правка/архивация — `project.setup.manage` («Автоматизация →
 * Схемы проектов»). Удаление = архивация: папки архивного вида не создаются,
 * существующие живут. Имя уникально без учёта регистра и пробелов
 * (lower(btrim(name))). Логика — NodeKindsService (лок, события); здесь —
 * аудит, права и OpenAPI. Статический маршрут `projects/node-kinds`
 * фармуется раньше параметрических `projects/:id`.
 */
@ApiTags('projects')
@ApiBearerAuth()
@RequireFeature('projects')
@Controller()
export class ProjectNodeKindsController {
  constructor(
    private readonly nodeKinds: NodeKindsService,
    private readonly indicatorHydrator: FolderIndicatorHydratorService,
    private readonly schemeUsage: ProjectSchemeUsageService,
  ) {}

  @Get('projects/node-kinds')
  @ApiOperation({ summary: 'Виды папок: форма, возможности, архивные в конце' })
  @ApiOkResponse({ standardSchema: nodeKindListSchema })
  @ApiErrors(400, 401)
  async nodeKindsList(@GetUser() user: AuthUser): Promise<NodeKind[]> {
    const kinds = await this.nodeKinds.list();
    return this.indicatorHydrator.sanitizeKindsForUser(user, kinds);
  }

  @Post('projects/node-kinds')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.node_kind_create', entity: 'node_kind' })
  @ApiOperation({
    summary:
      'Новый вид папки: base.kind=simple — ярлык с нуля (значок + цвет), copy — копия живого вида (форма и возможности наследуются, #857)',
  })
  @ApiCreatedResponse({ standardSchema: nodeKindSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async nodeKindCreate(
    @Body({
      schema: nodeKindCreateBodySchema,
      pipes: [new ZodValidationPipe(nodeKindCreateBodySchema)],
    })
    dto: NodeKindCreateBody,
    @GetUser() user: AuthUser,
  ): Promise<NodeKind> {
    const created = await this.nodeKinds.create(dto, user);
    return (await this.indicatorHydrator.sanitizeKindsForUser(user, [created]))[0]!;
  }

  @Patch('projects/node-kinds/:id')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.node_kind_update', entity: 'node_kind' })
  @ApiParam({ name: 'id', description: 'UUID вида', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({
    summary: 'Правка вида папки: имя, значок, цвет, форма (раздел целиком), возможности',
  })
  @ApiOkResponse({ standardSchema: nodeKindSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  async nodeKindUpdate(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body({
      schema: nodeKindUpdateBodySchema,
      pipes: [new ZodValidationPipe(nodeKindUpdateBodySchema)],
    })
    dto: NodeKindUpdateBody,
    @GetUser() user: AuthUser,
  ): Promise<NodeKind> {
    const updated = await this.nodeKinds.update(id, dto, user);
    return (await this.indicatorHydrator.sanitizeKindsForUser(user, [updated]))[0]!;
  }

  @Get('projects/node-kinds/:id/usage')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @ApiParam({ name: 'id', description: 'UUID вида', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Схемы типов проектов и проектов, ссылающиеся на тип папки (#38 п.20)' })
  @ApiOkResponse({ standardSchema: projectSchemeUsageResponseSchema })
  @ApiErrors(400, 401, 403)
  nodeKindUsage(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<ProjectSchemeUsageResponse> {
    return this.schemeUsage.nodeKindUsage(user, id);
  }

  @Delete('projects/node-kinds/:id')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.node_kind_archive', entity: 'node_kind' })
  @ApiParam({ name: 'id', description: 'UUID вида', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Архивировать вид папки (папки такого вида больше не создаются)' })
  @ApiOkResponse({ standardSchema: nodeKindSchema })
  @ApiErrors(400, 401, 403, 404)
  async nodeKindArchive(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<NodeKind> {
    const archived = await this.nodeKinds.archive(id, user.id);
    return (await this.indicatorHydrator.sanitizeKindsForUser(user, [archived]))[0]!;
  }

  @Post('projects/node-kinds/:id/restore')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.node_kind_restore', entity: 'node_kind' })
  @ApiParam({ name: 'id', description: 'UUID вида', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Вернуть вид папки из архива' })
  @ApiOkResponse({ standardSchema: nodeKindSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async nodeKindRestore(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<NodeKind> {
    const restored = await this.nodeKinds.restore(id, user.id);
    return (await this.indicatorHydrator.sanitizeKindsForUser(user, [restored]))[0]!;
  }
}
