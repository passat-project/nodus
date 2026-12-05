import { Controller, Get, Header, Param, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  Permission,
  fileTextPagesQuerySchema,
  fileTextResponseSchema,
  fileTextSearchQuerySchema,
  fileTextSearchResponseSchema,
  type AuthUser,
  type FileTextPagesQuery,
  type FileTextResponse,
  type FileTextSearchQuery,
  type FileTextSearchResponse,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { FileTextQueryService } from './file-text-query.service.js';
import { FileTextService } from './file-text.service.js';

/**
 * HTTP-контроллер текстовых маршрутов вложений (`/api/v1/files/:id/text*`, #922, #1246).
 * Выделен из `FilesController` по инварианту I5 (одна ответственность ≤ 300 строк).
 *
 * Все маршруты работают только под авторизацией сотрудника + флагом `assistant`
 * + правом `assistant.use`, с `Cache-Control: no-store` и аудитом `files.text_read`.
 */
@ApiTags('files')
@ApiBearerAuth()
@Controller('files')
export class FileTextController {
  constructor(
    private readonly fileText: FileTextService,
    private readonly fileTextQuery: FileTextQueryService,
  ) {}

  /** Полное извлечение текста вложения (PDF/DOCX/изображение) для ИИ-агента. */
  @Get(':id/text')
  @RequireFeature('assistant')
  @RequirePermissions(Permission.ASSISTANT_USE)
  @Header('Cache-Control', 'no-store')
  @Audit({ action: 'files.text_read', entity: 'file' })
  @ApiOperation({ summary: 'Текст вложения (PDF/DOCX/изображение) для ответов ассистента' })
  @ApiOkResponse({ standardSchema: fileTextResponseSchema })
  @ApiErrors(401, 403, 404, 410, 413, 415, 422, 429, 504)
  text(
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
    @GetUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<FileTextResponse> {
    return this.withAbort(reply, (signal) => this.fileText.extract(id, user.id, signal));
  }

  /** Полнотекстовый поиск фрагментов внутри конкретного вложения по `file_text_pages`. */
  @Get(':id/text/search')
  @RequireFeature('assistant')
  @RequirePermissions(Permission.ASSISTANT_USE)
  @Header('Cache-Control', 'no-store')
  @Audit({ action: 'files.text_read', entity: 'file' })
  @ApiOperation({ summary: 'Полнотекстовый поиск фрагментов внутри файла (для ИИ-агента)' })
  @ApiOkResponse({ standardSchema: fileTextSearchResponseSchema })
  @ApiErrors(400, 401, 403, 404, 410, 413, 415, 422, 429, 504)
  textSearch(
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
    @Query({
      schema: fileTextSearchQuerySchema,
      pipes: [new ZodValidationPipe(fileTextSearchQuerySchema)],
    })
    query: FileTextSearchQuery,
    @GetUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<FileTextSearchResponse> {
    return this.withAbort(reply, (signal) =>
      this.fileTextQuery.searchInFile(id, user.id, query.q, query.limit, signal),
    );
  }

  /** Чтение конкретного диапазона страниц документа (1..20 страниц за вызов). */
  @Get(':id/text/pages')
  @RequireFeature('assistant')
  @RequirePermissions(Permission.ASSISTANT_USE)
  @Header('Cache-Control', 'no-store')
  @Audit({ action: 'files.text_read', entity: 'file' })
  @ApiOperation({ summary: 'Чтение диапазона страниц вложения (для ИИ-агента)' })
  @ApiOkResponse({ standardSchema: fileTextResponseSchema })
  @ApiErrors(400, 401, 403, 404, 410, 413, 415, 422, 429, 504)
  textPages(
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
    @Query({
      schema: fileTextPagesQuerySchema,
      pipes: [new ZodValidationPipe(fileTextPagesQuerySchema)],
    })
    query: FileTextPagesQuery,
    @GetUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<FileTextResponse> {
    return this.withAbort(reply, (signal) =>
      this.fileTextQuery.readPages(id, user.id, query.from, query.to, signal),
    );
  }

  /** Прерывает разбор документа при обрыве HTTP-соединения клиентом (ADR-0050). */
  private withAbort<T>(reply: FastifyReply, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.on('close', onClose);
    return fn(controller.signal).finally(() => {
      reply.raw.off('close', onClose);
    });
  }
}
