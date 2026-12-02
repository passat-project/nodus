import { Controller, Delete, HttpCode, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import {
  ErrorCode,
  kbPageAttachmentSchema,
  type AuthUser,
  type KbPageAttachment,
} from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../core/decorators/require-feature.decorator.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { KbFilesService } from './kb-files.service.js';

/** Схема UUID-параметра пути. */
const uuidSchema = z.uuid();

/** Схема текстовых полей multipart-загрузки: `size` обязан идти ДО файловой части (ADR-0013). */
const uploadFieldsSchema = z.object({
  size: z.coerce.number().int().min(0),
});

/**
 * HTTP-контроллер файлов и изображений статей БЗ (`/api/v1/kb/pages/:pageId/files`) (#1208).
 */
@ApiTags('kb')
@ApiBearerAuth()
@RequireFeature('kb')
@Controller('kb/pages/:pageId/files')
export class KbFilesController {
  constructor(private readonly files: KbFilesService) {}

  @Post()
  @Audit({ action: 'kb.file_upload', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @ApiOperation({
    summary: 'Загрузить изображение или вложение статьи БЗ (multipart: size до file)',
  })
  @ApiCreatedResponse({ standardSchema: kbPageAttachmentSchema })
  @ApiErrors(400, 401, 403, 404, 409, 413)
  async upload(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
    @Req() request: FastifyRequest,
  ): Promise<KbPageAttachment> {
    let read: { file: MultipartFile; fields: Record<string, string> };
    try {
      read = await this.readMultipart(request);
    } catch (error) {
      if (error instanceof DomainException) throw error;
      throw new DomainException(
        ErrorCode.KB_FILE_TOO_LARGE,
        'File exceeds multipart size limit',
        undefined,
        413,
      );
    }

    const { file, fields } = read;
    const parsed = uploadFieldsSchema.safeParse(fields);
    if (!parsed.success) {
      // Сбрасываем невычитанный стрим, чтобы не повесить HTTP-соединение.
      file.file.resume();
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Validation failed', {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message,
        })),
      });
    }

    try {
      return await this.files.uploadFile(
        user,
        pageId,
        {
          name: file.filename || 'file',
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

  @Delete(':fileId')
  @Audit({ action: 'kb.file_delete', entity: 'kb_page' })
  @ApiIdempotencyKey()
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({ summary: 'Отвязать файл от статьи базы знаний' })
  @ApiErrors(400, 401, 403, 404, 409)
  async remove(
    @GetUser() user: AuthUser,
    @Param('pageId', new ZodValidationPipe(uuidSchema)) pageId: string,
    @Param('fileId', new ZodValidationPipe(uuidSchema)) fileId: string,
  ): Promise<void> {
    await this.files.deleteFile(user, pageId, fileId);
  }

  /** Читает текстовые поля ДО первой файловой части (канон @fastify/multipart). */
  private async readMultipart(
    request: FastifyRequest,
  ): Promise<{ file: MultipartFile; fields: Record<string, string> }> {
    const parts = request.parts();
    const fields: Record<string, string> = {};
    for await (const part of parts) {
      if (part.type === 'file') {
        return { file: part, fields };
      }
      if (part.fieldname in fields) continue;
      fields[part.fieldname] = String(part.value);
    }
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'multipart/form-data with a file part is required',
    );
  }
}
