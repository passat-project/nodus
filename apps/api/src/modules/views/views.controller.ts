import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  applyCompanyFilterDefaultsBodySchema,
  createListExportBodySchema,
  createListExportResultSchema,
  createSavedViewBodySchema,
  filterViewKeySchema,
  filterWorkspaceResponseSchema,
  listEntitySchema,
  listExportStatusSchema,
  savedViewSchema,
  updateSavedViewBodySchema,
  updateUserFilterPrefsBodySchema,
  viewsWorkspaceQuerySchema,
  type ApplyCompanyFilterDefaultsBody,
  type AuthUser,
  type CreateListExportBody,
  type CreateListExportResult,
  type CreateSavedViewBody,
  type FilterWorkspaceResponse,
  type ListExportStatus,
  type SavedView,
  type UpdateSavedViewBody,
  type UpdateUserFilterPrefsBody,
  type ViewsWorkspaceQuery,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { FilterDefaultsService } from './filter-defaults.service.js';
import { ListExportService } from './list-export.service.js';
import { SavedViewsService } from './saved-views.service.js';

const uuid = new ZodValidationPipe(z.uuid());
const viewKeyPipe = new ZodValidationPipe(filterViewKeySchema);

/** Рамка чтения настроек: журнал / проект / тип / реестр / каталог вкладок (#435, #636, #637, #1319). */
const viewsQuerySchema = z
  .object({
    journal: z.enum(['true', 'false']).optional(),
    catalog: z.enum(['true', 'false']).optional(),
    projectId: z.uuid().optional(),
    typeId: z.uuid().optional(),
    registryId: z.uuid().optional(),
    entity: listEntitySchema.optional(),
  })
  .refine(
    (q) =>
      Number(q.journal === 'true') +
        Number(q.catalog === 'true') +
        Number(Boolean(q.projectId)) +
        Number(Boolean(q.typeId)) +
        Number(Boolean(q.registryId)) ===
      1,
    {
      message: 'ровно одна рамка: journal | catalog | projectId | typeId | registryId',
    },
  );

/**
 * Сохранённые фильтры, корпоративные дефолты и выгрузка CSV (`/api/v1/views`, #435, #1319).
 * Статические маршруты (`workspace`, `prefs/:viewKey`, `company-defaults/apply`, `export`)
 * объявлены строго ДО параметрического `@Get(':id')`.
 */
@ApiTags('views')
@ApiBearerAuth()
@Controller('views')
export class ViewsController {
  constructor(
    private readonly views: SavedViewsService,
    private readonly exports: ListExportService,
    @Optional() private readonly defaults?: FilterDefaultsService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Фильтры рамки: ?journal=true (общие + личные), ?projectId=, ?typeId=, ?registryId=, ?catalog=true',
  })
  @ApiOkResponse({ standardSchema: z.array(savedViewSchema) })
  @ApiErrors(400, 401, 403, 404)
  list(
    @GetUser() user: AuthUser,
    @Query({ schema: viewsQuerySchema, pipes: [new ZodValidationPipe(viewsQuerySchema)] })
    q: z.infer<typeof viewsQuerySchema>,
  ): Promise<SavedView[]> {
    if (q.catalog === 'true') {
      return this.views.list(user, {
        kind: 'catalog',
        ...(q.entity ? { entity: q.entity } : {}),
      });
    }
    if (q.projectId) {
      return this.views.list(user, {
        kind: 'project',
        projectId: q.projectId,
        ...(q.entity ? { entity: q.entity } : {}),
      });
    }
    if (q.typeId) {
      return this.views.list(user, { kind: 'type', typeId: q.typeId });
    }
    if (q.registryId) {
      return this.views.list(user, { kind: 'registry', registryId: q.registryId });
    }
    return this.views.list(user, {
      kind: 'journal',
      ...(q.entity ? { entity: q.entity } : {}),
    });
  }

  @Get('workspace')
  @ApiOperation({
    summary:
      'Рабочее пространство фильтров поверхности: список фильтров + эффективная скрепка + видимые поля (#1319)',
  })
  @ApiOkResponse({ standardSchema: filterWorkspaceResponseSchema })
  @ApiErrors(400, 401, 404)
  workspace(
    @GetUser() user: AuthUser,
    @Query({
      schema: viewsWorkspaceQuerySchema,
      pipes: [new ZodValidationPipe(viewsWorkspaceQuerySchema)],
    })
    query: ViewsWorkspaceQuery,
  ): Promise<FilterWorkspaceResponse> {
    return this.defaults!.workspace(user, query);
  }

  @Put('prefs/:viewKey')
  @HttpCode(200)
  @Audit({ action: 'views.prefs.update', entity: 'user_filter_pref' })
  @ApiOperation({
    summary: 'Сохранить личную скрепку и/или набор видимых полей панели фильтров (#1319)',
  })
  @ApiOkResponse({ standardSchema: filterWorkspaceResponseSchema })
  @ApiErrors(400, 401, 404, 422)
  @ApiIdempotencyKey()
  upsertPrefs(
    @GetUser() user: AuthUser,
    @Param('viewKey', viewKeyPipe) viewKey: string,
    @Body({
      schema: updateUserFilterPrefsBodySchema,
      pipes: [new ZodValidationPipe(updateUserFilterPrefsBodySchema)],
    })
    body: UpdateUserFilterPrefsBody,
  ): Promise<FilterWorkspaceResponse> {
    return this.defaults!.upsertUserPref(user, viewKey, body);
  }

  @Post('company-defaults/apply')
  @HttpCode(200)
  @Audit({ action: 'views.company_defaults.apply', entity: 'company_filter_default' })
  @ApiOperation({
    summary:
      'Команда Администратора «Применить для всех»: дефолтный фильтр и/или видимые поля (#1319)',
  })
  @ApiOkResponse({ standardSchema: filterWorkspaceResponseSchema })
  @ApiErrors(400, 401, 403, 422)
  @ApiIdempotencyKey()
  applyCompanyDefaults(
    @GetUser() user: AuthUser,
    @Body({
      schema: applyCompanyFilterDefaultsBodySchema,
      pipes: [new ZodValidationPipe(applyCompanyFilterDefaultsBodySchema)],
    })
    body: ApplyCompanyFilterDefaultsBody,
  ): Promise<FilterWorkspaceResponse> {
    return this.defaults!.applyForAll(user, body);
  }

  @Post()
  @Audit({ action: 'saved_view.create', entity: 'saved_view' })
  @ApiOperation({
    summary:
      'Сохранить фильтр (личный — участник рамки; общий компании — Админ; проектный — руководство; типа — workflow.manage)',
  })
  @ApiCreatedResponse({ standardSchema: savedViewSchema })
  @ApiErrors(400, 401, 403, 404, 422)
  @ApiIdempotencyKey()
  create(
    @GetUser() user: AuthUser,
    @Body({
      schema: createSavedViewBodySchema,
      pipes: [new ZodValidationPipe(createSavedViewBodySchema)],
    })
    body: CreateSavedViewBody,
  ): Promise<SavedView> {
    return this.views.create(user, body);
  }

  @Patch(':id')
  @HttpCode(200)
  @Audit({ action: 'saved_view.update', entity: 'saved_view' })
  @ApiOperation({ summary: 'Правка фильтра (владелец/руководство/настройщик/Админ)' })
  @ApiOkResponse({ standardSchema: savedViewSchema })
  @ApiErrors(400, 401, 403, 404, 422)
  @ApiIdempotencyKey()
  update(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body({
      schema: updateSavedViewBodySchema,
      pipes: [new ZodValidationPipe(updateSavedViewBodySchema)],
    })
    body: UpdateSavedViewBody,
  ): Promise<SavedView> {
    return this.views.update(user, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @Audit({ action: 'saved_view.delete', entity: 'saved_view' })
  @ApiOperation({ summary: 'Удалить фильтр (транзакционно очищает скрепки и дефолты)' })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  remove(@GetUser() user: AuthUser, @Param('id', uuid) id: string): Promise<void> {
    return this.views.remove(user, id);
  }

  @Post('export')
  @HttpCode(200)
  @Audit({ action: 'saved_view.export', entity: 'saved_view' })
  @ApiOperation({
    summary:
      'Выгрузка CSV (до 1000 строк — done+ссылка сразу; больше — фоновая очередь, статус по exportId)',
  })
  @ApiOkResponse({ standardSchema: createListExportResultSchema })
  @ApiErrors(400, 401, 403, 404, 413, 422, 503)
  @ApiIdempotencyKey()
  export(
    @GetUser() user: AuthUser,
    @Body({
      schema: createListExportBodySchema,
      pipes: [new ZodValidationPipe(createListExportBodySchema)],
    })
    body: CreateListExportBody,
  ): Promise<CreateListExportResult> {
    return this.exports.create(user, body);
  }

  @Get('export/:id')
  @ApiOperation({ summary: 'Статус фоновой выгрузки (done → fileId и ссылка)' })
  @ApiOkResponse({ standardSchema: listExportStatusSchema })
  @ApiErrors(400, 401, 404)
  exportStatus(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<ListExportStatus> {
    return this.exports.statusOf(user, id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Чтение одного сохранённого фильтра по id (вкладки карточки #637)' })
  @ApiOkResponse({ standardSchema: savedViewSchema })
  @ApiErrors(400, 401, 404)
  getById(@GetUser() user: AuthUser, @Param('id', uuid) id: string): Promise<SavedView> {
    return this.views.getById(user, id);
  }
}
