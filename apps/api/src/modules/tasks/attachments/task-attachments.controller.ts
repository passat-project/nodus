import { Controller, Delete, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { taskAttachmentSchema, type AuthUser, type TaskAttachment } from '@nodus/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { readTaskAttachmentMultipart } from './task-attachment-upload.js';
import { TaskAttachmentsService } from './task-attachments.service.js';

const uuidPipe = new ZodValidationPipe(z.uuid());

/**
 * Контроллер вложений карточки задачи (`POST`/`DELETE /api/v1/tasks/:id/attachments`, #495):
 * авторизация и матрица прав проверяются в сервисе (`TASK_ACCESS` в `rbac-inventory.reasons.ts`).
 */
@ApiTags('tasks')
@ApiBearerAuth()
@RequireFeature('tasks')
@Controller('tasks/:id/attachments')
export class TaskAttachmentsController {
  constructor(private readonly attachments: TaskAttachmentsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Прикрепить файл к задаче (1 файл, до 200 МБ, до 20 в задаче)' })
  @ApiConsumes('multipart/form-data')
  @ApiCreatedResponse({ standardSchema: taskAttachmentSchema })
  @ApiErrors(400, 401, 403, 404, 409, 413)
  @ApiIdempotencyKey()
  @Audit({ action: 'task.attachment.uploaded', entity: 'task' })
  async upload(
    @GetUser() user: AuthUser,
    @Param('id', uuidPipe) taskId: string,
    @Req() request: FastifyRequest,
  ): Promise<TaskAttachment> {
    // Быстрая проверка видимости, незакрытости и прав ДО потоковой записи multipart в tmpdir (защита от DoS `/tmp`).
    await this.attachments.assertCanUpload(user, taskId);
    const parsed = await readTaskAttachmentMultipart(request);
    try {
      return await this.attachments.upload(user, taskId, {
        source: parsed.source,
        batchId: parsed.batchId,
        file: parsed.file,
      });
    } finally {
      await parsed.cleanup();
    }
  }

  @Delete(':attachmentId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Удалить вложение задачи (переводит файл в 30-дневную корзину)' })
  @ApiNoContentResponse()
  @ApiErrors(401, 403, 404, 409)
  @ApiIdempotencyKey()
  @Audit({ action: 'task.attachment.deleted', entity: 'task' })
  async remove(
    @GetUser() user: AuthUser,
    @Param('id', uuidPipe) taskId: string,
    @Param('attachmentId', uuidPipe) attachmentId: string,
  ): Promise<void> {
    await this.attachments.remove(user, taskId, attachmentId);
  }
}
