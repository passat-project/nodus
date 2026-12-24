import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import {
  ErrorCode,
  createReportBodySchema,
  reportDetailSchema,
  reportMediaUploadResponseSchema,
  reportSharesResponseSchema,
  saveDashboardBodySchema,
  updateReportBodySchema,
  updateReportSharesBodySchema,
  type AuthUser,
  type CreateReportBody,
  type ReportDetail,
  type ReportMediaUploadResponse,
  type ReportSharesResponse,
  type SaveDashboardBody,
  type UpdateReportBody,
  type UpdateReportSharesBody,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { ReportsMediaService } from './reports-media.service.js';
import { ReportsService } from './reports.service.js';

const uuidParamSchema = z.uuid();
const uploadFieldsSchema = z.object({ size: z.coerce.number().int().min(0) });

/**
 * Командный REST-контроллер модуля «Отчёты» (`/api/v1/reports`, #1466, эпик #40):
 * создание, правка метаданных и документа, удаление, шаринг, избранное и загрузка медиа.
 */
@ApiTags('reports')
@ApiBearerAuth()
@RequireFeature('reports')
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly media: ReportsMediaService,
  ) {}

  @Post()
  @Audit({ action: 'report.create', entity: 'report' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Создать отчёт (пустой, из шаблона/копии или из Главной)' })
  @ApiOkResponse({ standardSchema: reportDetailSchema })
  @ApiErrors(400, 401, 403, 404, 422)
  create(
    @Body({
      schema: createReportBodySchema,
      pipes: [new ZodValidationPipe(createReportBodySchema)],
    })
    body: CreateReportBody,
    @GetUser() user: AuthUser,
  ): Promise<ReportDetail> {
    return this.reports.create(body, user);
  }

  @Patch(':id')
  @Audit({ action: 'report.update', entity: 'report' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Обновить метаданные отчёта' })
  @ApiOkResponse({ standardSchema: reportDetailSchema })
  @ApiErrors(400, 401, 403, 404)
  updateMeta(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @Body({
      schema: updateReportBodySchema,
      pipes: [new ZodValidationPipe(updateReportBodySchema)],
    })
    body: UpdateReportBody,
    @GetUser() user: AuthUser,
  ): Promise<ReportDetail> {
    return this.reports.updateMeta(id, body, user);
  }

  @Delete(':id')
  @HttpCode(204)
  @Audit({ action: 'report.delete', entity: 'report' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Удалить отчёт и снять ссылки на него из типов проектов' })
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  delete(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<void> {
    return this.reports.delete(id, user);
  }

  @Put(':id/document')
  @Audit({ action: 'report.document_save', entity: 'report' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Сохранить раскладку отчёта с оптимистичной блокировкой ревизии' })
  @ApiOkResponse({ standardSchema: reportDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  saveDocument(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @Body({
      schema: saveDashboardBodySchema,
      pipes: [new ZodValidationPipe(saveDashboardBodySchema)],
    })
    body: SaveDashboardBody,
    @GetUser() user: AuthUser,
  ): Promise<ReportDetail> {
    return this.reports.saveDocument(id, body, user);
  }

  @Get(':id/shares')
  @ApiOperation({ summary: 'Правила доступа к отчёту (`canShare`)' })
  @ApiOkResponse({ standardSchema: reportSharesResponseSchema })
  @ApiErrors(401, 403, 404)
  getShares(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<ReportSharesResponse> {
    return this.reports.getShares(id, user);
  }

  @Put(':id/shares')
  @Audit({ action: 'report.shares_update', entity: 'report' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Обновить правила доступа к отчёту' })
  @ApiOkResponse({ standardSchema: reportSharesResponseSchema })
  @ApiErrors(400, 401, 403, 404)
  updateShares(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @Body({
      schema: updateReportSharesBodySchema,
      pipes: [new ZodValidationPipe(updateReportSharesBodySchema)],
    })
    body: UpdateReportSharesBody,
    @GetUser() user: AuthUser,
  ): Promise<ReportSharesResponse> {
    return this.reports.updateShares(id, body, user);
  }

  @Post(':id/favorite')
  @HttpCode(204)
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Добавить отчёт в избранное' })
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  addFavorite(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<void> {
    return this.reports.setFavorite(id, true, user);
  }

  @Delete(':id/favorite')
  @HttpCode(204)
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Убрать отчёт из избранного' })
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  removeFavorite(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<void> {
    return this.reports.setFavorite(id, false, user);
  }

  @Post(':id/media')
  @Audit({ action: 'report.media_upload', entity: 'report' })
  @ApiIdempotencyKey()
  @ApiOperation({
    summary: 'Загрузить изображение для медиа-виджета отчёта (multipart: size до file)',
  })
  @ApiOkResponse({ standardSchema: reportMediaUploadResponseSchema })
  @ApiErrors(400, 401, 403, 404, 409, 413, 422)
  async uploadMedia(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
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
      return await this.media.uploadMedia(
        id,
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
