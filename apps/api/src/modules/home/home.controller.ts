import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Put,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ErrorCode,
  Permission,
  biBuilderSchemaResponseSchema,
  dashboardResponseSchema,
  dashboardSourcesResponseSchema,
  drilldownQueryBodySchema,
  drilldownResponseSchema,
  exportReportBodySchema,
  homeSummarySchema,
  reportMediaUploadResponseSchema,
  saveDashboardBodySchema,
  widgetQueryBodySchema,
  widgetQueryResultSchema,
  type AuthUser,
  type BiBuilderSchemaResponse,
  type DashboardResponse,
  type DashboardSourcesResponse,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type ExportReportBody,
  type HomeSummary,
  type ReportMediaUploadResponse,
  type SaveDashboardBody,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { safeFileName } from '../../core/http/safe-file-name.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { HomeDashboardService } from './home-dashboard.service.js';
import { HomeService } from './home.service.js';

const uploadFieldsSchema = z.object({
  size: z.coerce.number().int().min(0),
});

/**
 * Контроллер Главной страницы (`/api/v1/home`, #100, #1201, #1466, ADR-0058):
 * - чтение и сохранение корпоративного сайта-дашборда (`home.manage`);
 * - каталог BI-источников, схема конструктора, вычисление виджетов и drill-down;
 * - экспорт в `.xlsx` и загрузка медиа-изображений (`POST /home/media`, работает при выключенном `reports`).
 */
@ApiTags('home')
@ApiBearerAuth()
@Controller('home')
export class HomeController {
  constructor(
    private readonly home: HomeService,
    private readonly dashboard: HomeDashboardService,
  ) {}

  @Get('summary')
  @ApiOperation({ summary: 'Витрина Главной: метрики компании и дни рождения' })
  @ApiOkResponse({ standardSchema: homeSummarySchema })
  @ApiErrors(401)
  getSummary(@GetUser() user: AuthUser): Promise<HomeSummary> {
    return this.home.getSummary(user);
  }

  @Get('dashboard')
  @ApiOperation({ summary: 'Корпоративный дашборд Главной: документ раскладки и виджетов' })
  @ApiOkResponse({ standardSchema: dashboardResponseSchema })
  @ApiErrors(401)
  getDashboard(@GetUser() user: AuthUser): Promise<DashboardResponse> {
    void user;
    return this.dashboard.getHomeDashboard();
  }

  @Put('dashboard')
  @RequirePermissions(Permission.HOME_MANAGE)
  @Audit({ action: 'home.dashboard_save', entity: 'dashboard' })
  @ApiOperation({ summary: 'Сохранить раскладку Главной (оптимистичная блокировка ревизии)' })
  @ApiOkResponse({ standardSchema: dashboardResponseSchema })
  @ApiErrors(400, 401, 403, 409)
  @ApiIdempotencyKey()
  saveDashboard(
    @Body({
      schema: saveDashboardBodySchema,
      pipes: [new ZodValidationPipe(saveDashboardBodySchema)],
    })
    body: SaveDashboardBody,
    @GetUser() user: AuthUser,
  ): Promise<DashboardResponse> {
    return this.dashboard.saveHomeDashboard(body, user);
  }

  @Post('dashboard/reset')
  @HttpCode(200)
  @RequirePermissions(Permission.HOME_MANAGE)
  @Audit({ action: 'home.dashboard_reset', entity: 'dashboard' })
  @ApiOperation({ summary: 'Сбросить Главную к системному шаблону по умолчанию' })
  @ApiOkResponse({ standardSchema: dashboardResponseSchema })
  @ApiErrors(401, 403)
  @ApiIdempotencyKey()
  resetDashboard(@GetUser() user: AuthUser): Promise<DashboardResponse> {
    return this.dashboard.resetHomeDashboard(user);
  }

  @Post('dashboard/export.xlsx')
  @HttpCode(200)
  @Audit({ action: 'report.export_xlsx', entity: 'dashboard' })
  @ApiOperation({ summary: 'Выгрузить дашборд Главной (или один виджет) в Excel (.xlsx)' })
  @ApiProduces('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @ApiErrors(400, 401, 429)
  async exportXlsx(
    @Body({
      schema: exportReportBodySchema,
      pipes: [new ZodValidationPipe(exportReportBodySchema)],
    })
    body: ExportReportBody,
    @GetUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile> {
    const payload = await this.dashboard.exportHomeXlsx(body, user);
    try {
      const fileName = `${safeFileName('Главная — Nodus')}.xlsx`;
      reply.header(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      reply.header(
        'Content-Disposition',
        `attachment; filename="home-dashboard.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      );
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cache-Control', 'no-store');
      if (Buffer.isBuffer(payload)) {
        reply.header('Content-Length', payload.byteLength);
        return new StreamableFile(payload);
      }
      return new StreamableFile(payload);
    } catch (error) {
      if (!Buffer.isBuffer(payload)) payload.destroy();
      throw error;
    }
  }

  @Post('media')
  @RequirePermissions(Permission.HOME_MANAGE)
  @Audit({ action: 'home.media_upload', entity: 'dashboard' })
  @ApiIdempotencyKey()
  @ApiOperation({
    summary: 'Загрузить изображение для медиа-виджета Главной (multipart: size до file)',
  })
  @ApiOkResponse({ standardSchema: reportMediaUploadResponseSchema })
  @ApiErrors(400, 401, 403, 409, 413, 422)
  async uploadMedia(
    @GetUser() user: AuthUser,
    @Req() request: FastifyRequest,
  ): Promise<ReportMediaUploadResponse> {
    const { file, fields } = await this.readMultipart(request);
    const parsed = uploadFieldsSchema.safeParse(fields);
    if (!parsed.success) {
      file.file.resume();
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Validation failed');
    }
    try {
      return await this.dashboard.uploadHomeMedia(
        user,
        {
          name: file.filename || 'image.png',
          mime: file.mimetype || 'application/octet-stream',
          size: parsed.data.size,
        },
        file.file,
      );
    } catch (error) {
      file.file.resume();
      throw error;
    }
  }

  @Get('sources')
  @ApiOperation({ summary: 'Доступные источники BI, метрики и открытые каналы новостей' })
  @ApiOkResponse({ standardSchema: dashboardSourcesResponseSchema })
  @ApiErrors(401)
  getSources(@GetUser() user: AuthUser): Promise<DashboardSourcesResponse> {
    return this.dashboard.getSources(user);
  }

  @Get('builder/schema')
  @ApiOperation({ summary: 'Схема сущностей и полей для No-Code BI-конструктора' })
  @ApiOkResponse({ standardSchema: biBuilderSchemaResponseSchema })
  @ApiErrors(401)
  getBuilderSchema(@GetUser() user: AuthUser): Promise<BiBuilderSchemaResponse> {
    return this.dashboard.getBuilderSchema(user);
  }

  @Post('widgets/query')
  @HttpCode(200)
  @ApiOperation({ summary: 'Вычислить данные одного BI-виджета с учётом прав смотрящего' })
  @ApiOkResponse({ standardSchema: widgetQueryResultSchema })
  @ApiErrors(400, 401)
  queryWidget(
    @Body({
      schema: widgetQueryBodySchema,
      pipes: [new ZodValidationPipe(widgetQueryBodySchema)],
    })
    body: WidgetQueryBody,
    @GetUser() user: AuthUser,
  ): Promise<WidgetQueryResult> {
    return this.dashboard.queryWidget(body, user);
  }

  @Post('widgets/drilldown')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Список записей за точкой/сектором/ячейкой виджета (Drill-down под RLS)',
  })
  @ApiOkResponse({ standardSchema: drilldownResponseSchema })
  @ApiErrors(400, 401)
  drillDownWidget(
    @Body({
      schema: drilldownQueryBodySchema,
      pipes: [new ZodValidationPipe(drilldownQueryBodySchema)],
    })
    body: DrilldownQueryBody,
    @GetUser() user: AuthUser,
  ): Promise<DrilldownResponse> {
    return this.dashboard.drillDownWidget(body, user);
  }

  /** Читает текстовые поля ДО первой файловой части (канон @fastify/multipart). */
  private async readMultipart(
    request: FastifyRequest,
  ): Promise<{ file: MultipartFile; fields: Record<string, string> }> {
    const parts = request.parts();
    const fields: Record<string, string> = {};
    for await (const part of parts) {
      if (part.type === 'file') return { file: part, fields };
      if (part.fieldname in fields) continue;
      fields[part.fieldname] = String(part.value);
    }
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'multipart/form-data with a file part is required',
    );
  }
}
