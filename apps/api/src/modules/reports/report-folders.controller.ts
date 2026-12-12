import { Body, Controller, Delete, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  createReportFolderBodySchema,
  reportFolderSchema,
  updateReportFolderBodySchema,
  type AuthUser,
  type CreateReportFolderBody,
  type ReportFolder,
  type UpdateReportFolderBody,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { ReportFoldersService } from './report-folders.service.js';

const uuidParamSchema = z.uuid();

/**
 * Контроллер дерева папок модуля «Отчёты» (`/api/v1/reports/folders`, #1466).
 * Регистрируется до `ReportsController`, чтобы `/reports/folders` не перехватывался `/reports/:id`.
 */
@ApiTags('reports')
@ApiBearerAuth()
@RequireFeature('reports')
@Controller('reports/folders')
export class ReportFoldersController {
  constructor(private readonly folders: ReportFoldersService) {}

  @Post()
  @Audit({ action: 'report.folder_create', entity: 'report_folder' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Создать папку в дереве отчётов' })
  @ApiOkResponse({ standardSchema: reportFolderSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  createFolder(
    @Body({
      schema: createReportFolderBodySchema,
      pipes: [new ZodValidationPipe(createReportFolderBodySchema)],
    })
    body: CreateReportFolderBody,
    @GetUser() user: AuthUser,
  ): Promise<ReportFolder> {
    return this.folders.create(body, user);
  }

  @Patch(':id')
  @Audit({ action: 'report.folder_update', entity: 'report_folder' })
  @ApiIdempotencyKey()
  @ApiOperation({ summary: 'Переименовать или перенести папку отчётов' })
  @ApiOkResponse({ standardSchema: reportFolderSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  updateFolder(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @Body({
      schema: updateReportFolderBodySchema,
      pipes: [new ZodValidationPipe(updateReportFolderBodySchema)],
    })
    body: UpdateReportFolderBody,
    @GetUser() user: AuthUser,
  ): Promise<ReportFolder> {
    return this.folders.update(id, body, user);
  }

  @Delete(':id')
  @HttpCode(204)
  @Audit({ action: 'report.folder_delete', entity: 'report_folder' })
  @ApiIdempotencyKey()
  @ApiOperation({
    summary: 'Удалить папку отчётов (вложенные элементы переносятся на уровень выше)',
  })
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404)
  deleteFolder(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<void> {
    return this.folders.delete(id, user);
  }
}
