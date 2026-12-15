import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import {
  ErrorCode,
  TASK_ATTACHMENT_LIMITS,
  taskAttachmentUploadSourceSchema,
  type TaskAttachmentUploadSource,
} from '@nodus/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import { DomainException } from '../../../core/errors/domain-exception.js';

/** Загруженный во временный файл на диск документ задачи (поток без буферизации в RAM). */
export interface UploadedTaskFile {
  name: string;
  mime: string;
  size: number;
  path: string;
}

/** Результат разбора multipart-запроса загрузки одного файла задачи (#495, Р2). */
export interface TaskAttachmentMultipart {
  source: TaskAttachmentUploadSource;
  batchId?: string;
  file: UploadedTaskFile;
  /** Удалить временный каталог (обязательно в `finally` контроллера). */
  cleanup: () => Promise<void>;
}

const uuidSchema = z.uuid();

/**
 * Разбор `multipart/form-data` для `POST /api/v1/tasks/:id/attachments` (#495, Р2):
 * принимает строго 1 файл (`0..200 МиБ`) и поля `source`, `batchId` до файла;
 * переполнение лимита → `413 TASK_ATTACHMENT_TOO_LARGE`, 0 или >1 файлов и
 * невалидные поля → `400 VALIDATION_FAILED`.
 */
export async function readTaskAttachmentMultipart(
  request: FastifyRequest,
): Promise<TaskAttachmentMultipart> {
  const dir = await mkdtemp(join(tmpdir(), 'nodus-task-att-'));
  const cleanup = (): Promise<void> => rm(dir, { recursive: true, force: true });
  const fields: Record<string, string> = {};
  const files: UploadedTaskFile[] = [];

  try {
    const parts = request.parts({
      limits: {
        fileSize: TASK_ATTACHMENT_LIMITS.maxFileBytes,
        files: 2,
        fields: 8,
        parts: 10,
      },
    });
    for await (const part of parts) {
      if (part.type === 'field') {
        if (!(part.fieldname in fields)) fields[part.fieldname] = String(part.value);
        continue;
      }
      if (files.length >= 1) {
        // Сливаем лишний поток и отказываем 400 (строго 1 файл на запрос).
        part.file.resume();
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Only one file per request is allowed',
        );
      }
      const filePath = join(dir, '0.upload');
      await pipeline(part.file, createWriteStream(filePath, { flags: 'wx' }));
      if (part.file.truncated) {
        throw new DomainException(
          ErrorCode.TASK_ATTACHMENT_TOO_LARGE,
          'Task attachment exceeds 200 MB limit',
          { maxBytes: TASK_ATTACHMENT_LIMITS.maxFileBytes },
          413,
        );
      }
      files.push({
        name: part.filename || 'file',
        mime: part.mimetype || 'application/octet-stream',
        size: part.file.bytesRead,
        path: filePath,
      });
    }

    if (files.length !== 1) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Single file is required');
    }

    const sourceParsed =
      fields.source === undefined
        ? { success: true as const, data: 'card' as const }
        : taskAttachmentUploadSourceSchema.safeParse(fields.source);
    if (!sourceParsed.success) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid source field');
    }

    let batchId: string | undefined;
    if (fields.batchId !== undefined && fields.batchId !== '') {
      const batchParsed = uuidSchema.safeParse(fields.batchId);
      if (!batchParsed.success) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid batchId field');
      }
      batchId = batchParsed.data;
    }

    return {
      source: sourceParsed.data,
      batchId,
      file: files[0]!,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    if (error instanceof DomainException) throw error;
    const code = (error as { code?: string })?.code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') {
      throw new DomainException(
        ErrorCode.TASK_ATTACHMENT_TOO_LARGE,
        'Task attachment exceeds 200 MB limit',
        { maxBytes: TASK_ATTACHMENT_LIMITS.maxFileBytes },
        413,
      );
    }
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Malformed multipart body');
  }
}
