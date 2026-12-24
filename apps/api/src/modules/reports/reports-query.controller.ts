import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import {
  biBuilderSchemaResponseSchema,
  drilldownQueryBodySchema,
  drilldownResponseSchema,
  exportReportBodySchema,
  reportDetailSchema,
  reportFolderSectionSchema,
  reportScopeKindSchema,
  reportSectionSchema,
  reportSummarySchema,
  reportTreeResponseSchema,
  reportUsageResponseSchema,
  widgetQueryBodySchema,
  widgetQueryResultSchema,
  type AuthUser,
  type BiBuilderSchemaResponse,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type ExportReportBody,
  type ReportDetail,
  type ReportSummary,
  type ReportTreeResponse,
  type ReportUsageResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { safeFileName } from '../../core/http/safe-file-name.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { ReportsQueryService } from './reports-query.service.js';

const uuidParamSchema = z.uuid();
const treeQuerySchema = z.object({ section: reportFolderSectionSchema.default('shared') });
const listQuerySchema = z.object({
  section: reportSectionSchema.optional(),
  scopeKind: reportScopeKindSchema.optional(),
  projectId: z.uuid().optional(),
});
const listResponseSchema = z.object({ items: z.array(reportSummarySchema) });

/**
 * Контроллер чтения, BI-выполнения и выгрузки модуля «Отчёты» (`/api/v1/reports`, #1466).
 * Статические маршруты (`tree`, `builder/schema`) регистрируются до `:id`.
 */
@ApiTags('reports')
@ApiBearerAuth()
@RequireFeature('reports')
@Controller('reports')
export class ReportsQueryController {
  constructor(private readonly queries: ReportsQueryService) {}

  @Get('tree')
  @ApiOperation({ summary: 'Дерево папок и отчётов для вкладки раздела «Отчёты»' })
  @ApiOkResponse({ standardSchema: reportTreeResponseSchema })
  @ApiErrors(400, 401, 403)
  getTree(
    @Query(new ZodValidationPipe(treeQuerySchema)) query: z.infer<typeof treeQuerySchema>,
    @GetUser() user: AuthUser,
  ): Promise<ReportTreeResponse> {
    return this.queries.getTree(query.section, user);
  }

  @Get('builder/schema')
  @ApiOperation({ summary: 'Схема сущностей и полей No-Code BI-конструктора' })
  @ApiOkResponse({ standardSchema: biBuilderSchemaResponseSchema })
  @ApiErrors(401, 403)
  getBuilderSchema(@GetUser() user: AuthUser): Promise<BiBuilderSchemaResponse> {
    return this.queries.getBuilderSchema(user);
  }

  @Get()
  @ApiOperation({ summary: 'Плоский список доступных отчётов/шаблонов для пикеров' })
  @ApiOkResponse({ standardSchema: listResponseSchema })
  @ApiErrors(400, 401, 403)
  list(
    @Query(new ZodValidationPipe(listQuerySchema)) query: z.infer<typeof listQuerySchema>,
    @GetUser() user: AuthUser,
  ): Promise<{ items: ReportSummary[] }> {
    return this.queries.list(query, user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Открыть карточку отчёта вместе с документом полотна v2' })
  @ApiOkResponse({ standardSchema: reportDetailSchema })
  @ApiErrors(401, 403, 404)
  getDetail(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<ReportDetail> {
    return this.queries.getDetail(id, user);
  }

  @Get(':id/usage')
  @ApiOperation({ summary: 'Где закреплён шаблон отчёта (типы проектов)' })
  @ApiOkResponse({ standardSchema: reportUsageResponseSchema })
  @ApiErrors(401, 403, 404)
  getUsage(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<ReportUsageResponse> {
    return this.queries.getUsage(id, user);
  }

  @Post(':id/widgets/query')
  @HttpCode(200)
  @ApiOperation({ summary: 'Вычислить виджет отчёта под правами смотрящего' })
  @ApiOkResponse({ standardSchema: widgetQueryResultSchema })
  @ApiErrors(400, 401, 403, 404, 504)
  queryWidget(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @Body({
      schema: widgetQueryBodySchema,
      pipes: [new ZodValidationPipe(widgetQueryBodySchema)],
    })
    body: WidgetQueryBody,
    @GetUser() user: AuthUser,
  ): Promise<WidgetQueryResult> {
    return this.queries.queryWidget(id, body, user);
  }

  @Post(':id/widgets/drilldown')
  @HttpCode(200)
  @ApiOperation({ summary: 'Drill-down («Показать записи») виджета отчёта под RLS' })
  @ApiOkResponse({ standardSchema: drilldownResponseSchema })
  @ApiErrors(400, 401, 403, 404)
  drillDownWidget(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @Body({
      schema: drilldownQueryBodySchema,
      pipes: [new ZodValidationPipe(drilldownQueryBodySchema)],
    })
    body: DrilldownQueryBody,
    @GetUser() user: AuthUser,
  ): Promise<DrilldownResponse> {
    return this.queries.drillDownWidget(id, body, user);
  }

  @Post(':id/export.xlsx')
  @HttpCode(200)
  @Audit({ action: 'report.export_xlsx', entity: 'report' })
  @ApiOperation({ summary: 'Выгрузить отчёт или один виджет в Excel (.xlsx)' })
  @ApiProduces('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @ApiErrors(400, 401, 403, 404, 429)
  async exportXlsx(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @Body({
      schema: exportReportBodySchema,
      pipes: [new ZodValidationPipe(exportReportBodySchema)],
    })
    body: ExportReportBody,
    @GetUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile> {
    const { payload, title } = await this.queries.exportXlsx(id, body, user);
    try {
      const fileName = safeFileName(`${title || 'Отчёт'}.xlsx`);
      reply.header(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      reply.header(
        'Content-Disposition',
        `attachment; filename="report.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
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
}
