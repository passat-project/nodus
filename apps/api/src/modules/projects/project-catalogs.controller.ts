import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  forwardRef,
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
  Permission,
  projectGroupCreateBodySchema,
  projectGroupSchema,
  projectGroupUpdateBodySchema,
  projectPortfolioCountSchema,
  projectPortfolioCountsQuerySchema,
  projectTypeCreateBodySchema,
  projectTypeSchema,
  projectTypeUpdateBodySchema,
  type AuthUser,
  type ProjectGroup,
  type ProjectGroupCreateBody,
  type ProjectGroupUpdateBody,
  type ProjectPortfolioCount,
  type ProjectPortfolioCountsQuery,
  type ProjectType,
  type ProjectTypeCreateBody,
  type ProjectTypeUpdateBody,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { REPORT_READER, type ReportReader } from '../../core/ports/report-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../dictionaries/ports/dictionary-reader.port.js';
import { REGISTRY_READER, type RegistryReader } from '../registries/ports/registry-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../workflows/ports/process-catalog-reader.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../workflows/ports/project-workflow-bridge.port.js';
import { NodeKindsRepository } from './project-node-kinds.repository.js';
import { ProjectGroupsRepository } from './project-groups.repository.js';
import { ProjectTypesRepository } from './project-types.repository.js';
import { ProjectsQueryService } from './projects-query.service.js';
import { emitProjectTypeChanged } from './project-type-events.js';
import { createProjectType, updateProjectType } from './project-type-form.js';

const idParamSchema = z.uuid();
const listQuerySchema = z.object({ includeArchived: z.enum(['true', 'false']).default('false') });

/**
 * Справочники модуля (#52): типы проектов (вкладка «Типы проектов»
 * «Автоматизации», право `project.setup.manage`), виды уровней структуры
 * (#467 — то же право) и портфели (создание — `project.create`, архивация —
 * `project.manage`). Настройки портала (`settings/portal`) удалены (#738) и
 * вернутся вместе с первыми реальными разделами окна (#276). Статические
 * маршруты (`projects/types`,
 * `projects/node-kinds`) фармуруются раньше параметрических `projects/:id`
 * — роутер Fastify отдаёт статике приоритет.
 */
@ApiTags('projects')
@ApiBearerAuth()
@RequireFeature('projects')
@Controller()
export class ProjectCatalogsController {
  constructor(
    private readonly types: ProjectTypesRepository,
    private readonly groups: ProjectGroupsRepository,
    private readonly nodeKinds: NodeKindsRepository,
    private readonly queries: ProjectsQueryService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(PROJECT_WORKFLOW_BRIDGE) private readonly workflowBridge: ProjectWorkflowBridge,
    @Optional()
    @Inject(forwardRef(() => REGISTRY_READER))
    private readonly registries?: RegistryReader,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(DICTIONARY_READER) private readonly dictionaries?: DictionaryReader,
    @Optional() @Inject(REPORT_READER) private readonly reports?: ReportReader,
  ) {}

  /** Собирает зависимости для сервисных функций создания и обновления типов проектов. */
  private typeFormDeps() {
    return {
      types: this.types,
      nodeKinds: this.nodeKinds,
      registry: this.customFields,
      eventBus: this.eventBus,
      workflowBridge: this.workflowBridge,
      registries: this.registries,
      catalog: this.catalog,
      dictionaries: this.dictionaries,
      reports: this.reports,
    };
  }

  // ===== Типы проектов («Автоматизация», Р6) =====

  @Get('projects/types')
  @ApiOperation({ summary: 'Каталог типов проектов (живые; ?includeArchived=true — с архивом)' })
  @ApiOkResponse({ standardSchema: z.array(projectTypeSchema) })
  @ApiErrors(400, 401)
  async typesList(
    @GetUser() user: AuthUser,
    @Query({ schema: listQuerySchema, pipes: [new ZodValidationPipe(listQuerySchema)] })
    query: {
      includeArchived: string;
    },
  ): Promise<ProjectType[]> {
    const [items, counts] = await Promise.all([
      this.types.list(query.includeArchived === 'true'),
      this.types.countVisibleByType(user),
    ]);
    const withCounts = items.map((item) => ({
      ...item,
      projectsCount: counts.get(item.id) ?? 0,
    }));
    // Состав закреплённых вкладок типа виден в справочнике только администраторам типов;
    // рабочие карточки проектов получают уже отфильтрованные вкладки в `GET /projects/:id` (#637).
    if (user.permissions.includes(Permission.PROJECT_SETUP_MANAGE)) return withCounts;
    return withCounts.map((item) => ({ ...item, defaultTabs: [] }));
  }

  @Post('projects/types')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.type_create', entity: 'project_type' })
  @ApiOperation({
    summary:
      'Новый тип проекта: base.kind=simple — с нуля (название, значок, цвет), copy — копия живого типа (форма и допустимые виды папок наследуются, #857)',
  })
  @ApiCreatedResponse({ standardSchema: projectTypeSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  typeCreate(
    @Body({
      schema: projectTypeCreateBodySchema,
      pipes: [new ZodValidationPipe(projectTypeCreateBodySchema)],
    })
    dto: ProjectTypeCreateBody,
    @GetUser() actor: AuthUser,
  ): Promise<ProjectType> {
    return this.txRunner.run((tx) => createProjectType(this.typeFormDeps(), tx, dto, actor));
  }

  @Patch('projects/types/:id')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.type_update', entity: 'project_type' })
  @ApiParam({ name: 'id', description: 'UUID типа', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({
    summary: 'Правка типа проекта: имя, значок, цвет, форма атрибутов, виды папок',
  })
  @ApiOkResponse({ standardSchema: projectTypeSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  typeUpdate(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body({
      schema: projectTypeUpdateBodySchema,
      pipes: [new ZodValidationPipe(projectTypeUpdateBodySchema)],
    })
    dto: ProjectTypeUpdateBody,
    @GetUser() actor: AuthUser,
  ): Promise<ProjectType> {
    return this.txRunner.run((tx) => updateProjectType(this.typeFormDeps(), tx, id, dto, actor));
  }

  @Delete('projects/types/:id')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.type_archive', entity: 'project_type' })
  @ApiParam({ name: 'id', description: 'UUID типа', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Архивировать тип (проекты сохраняют ссылку, состав не ломается)' })
  @ApiOkResponse({ standardSchema: projectTypeSchema })
  @ApiErrors(400, 401, 403, 404)
  typeArchive(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<ProjectType> {
    return this.setTypeArchived(id, true, actor.id);
  }

  @Post('projects/types/:id/restore')
  @RequirePermissions(Permission.PROJECT_SETUP_MANAGE)
  @Audit({ action: 'project.type_restore', entity: 'project_type' })
  @ApiParam({ name: 'id', description: 'UUID типа', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({ summary: 'Вернуть тип из архива' })
  @ApiOkResponse({ standardSchema: projectTypeSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  typeRestore(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<ProjectType> {
    return this.setTypeArchived(id, false, actor.id);
  }

  private setTypeArchived(id: string, archived: boolean, actorId: string): Promise<ProjectType> {
    return this.txRunner.run(async (tx) => {
      const row = await this.types.setArchived(tx, id, archived);
      if (!row) throw DomainException.notFound('Project type not found');
      await emitProjectTypeChanged(
        this.eventBus,
        tx,
        id,
        archived ? 'archived' : 'restored',
        ['archivedAt'],
        actorId,
      );
      return row;
    });
  }

  // ===== Портфели (плоский список) =====

  @Get('projects/groups')
  @ApiOperation({ summary: 'Портфели (плоский список папок журнала)' })
  @ApiOkResponse({ standardSchema: z.array(projectGroupSchema) })
  @ApiErrors(400, 401)
  groupsList(): Promise<ProjectGroup[]> {
    return this.groups.list();
  }

  @Get('projects/groups/counts')
  @ApiOperation({
    summary: 'Счётчики папок журнала: видимые проекты портфеля по статусам (scope=all|mine)',
  })
  @ApiOkResponse({ standardSchema: z.array(projectPortfolioCountSchema) })
  @ApiErrors(400, 401)
  groupCounts(
    @Query({
      schema: projectPortfolioCountsQuerySchema,
      pipes: [new ZodValidationPipe(projectPortfolioCountsQuerySchema)],
    })
    query: ProjectPortfolioCountsQuery,
    @GetUser() user: AuthUser,
  ): Promise<ProjectPortfolioCount[]> {
    return this.queries.portfolioCounts(user, query.scope);
  }

  @Post('projects/groups')
  @RequirePermissions(Permission.PROJECT_CREATE)
  @Audit({ action: 'project.group_create', entity: 'project_group' })
  @ApiOperation({ summary: 'Новый портфель' })
  @ApiCreatedResponse({ standardSchema: projectGroupSchema })
  @ApiErrors(400, 401, 403)
  @ApiIdempotencyKey()
  groupCreate(
    @Body({
      schema: projectGroupCreateBodySchema,
      pipes: [new ZodValidationPipe(projectGroupCreateBodySchema)],
    })
    dto: ProjectGroupCreateBody,
    @GetUser() user: AuthUser,
  ): Promise<ProjectGroup> {
    return this.txRunner.run((tx) => this.groups.create(tx, dto.name, user.id));
  }

  @Patch('projects/groups/:id')
  @RequirePermissions(Permission.PROJECT_MANAGE)
  @Audit({ action: 'project.group_update', entity: 'project_group' })
  @ApiParam({
    name: 'id',
    description: 'UUID портфеля',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOperation({ summary: 'Переименовать портфель' })
  @ApiOkResponse({ standardSchema: projectGroupSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  groupRename(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body({
      schema: projectGroupUpdateBodySchema,
      pipes: [new ZodValidationPipe(projectGroupUpdateBodySchema)],
    })
    dto: ProjectGroupUpdateBody,
  ): Promise<ProjectGroup> {
    return this.txRunner.run(async (tx) => {
      const renamed = await this.groups.rename(tx, id, dto.name ?? '');
      if (!renamed) throw DomainException.notFound('Portfolio not found');
      return renamed;
    });
  }

  @Delete('projects/groups/:id/permanent')
  @HttpCode(204)
  @RequirePermissions(Permission.PROJECT_MANAGE)
  @Audit({ action: 'project.group_delete', entity: 'project_group' })
  @ApiParam({
    name: 'id',
    description: 'UUID портфеля',
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiOperation({ summary: 'Удалить портфель навсегда (проекты остаются — «Без портфеля»)' })
  @ApiNoContentResponse({ description: 'Портфель удалён, проекты перешли в «Без портфеля»' })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async groupDelete(@Param('id', new ZodValidationPipe(idParamSchema)) id: string): Promise<void> {
    const deleted = await this.txRunner.run((tx) => this.groups.delete(tx, id));
    if (!deleted) throw DomainException.notFound('Portfolio not found');
  }

  // ===== Настройки портала =====
  // Окно «Настройки портала» показывается только из левого меню «Настройки»
  // и пустым не рендерится: единственная жилица — «видимость новых проектов
  // по умолчанию» — удалена (#738, вердикт владельца 10.11: новые проекты
  // всегда открыты). Маршруты вернутся с первыми реальными разделами (#276).
}
