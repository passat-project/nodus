import type { MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import {
  ASSISTANT_VOICE_LIMITS,
  ErrorCode,
  isAssistantVoiceMimeSupported,
  normalizeAudioMime,
} from '@nodus/contracts';
import { z } from 'zod';

import { DomainException } from '../../../core/errors/domain-exception.js';

/** Текстовые поля multipart идут ДО файла (канон @fastify/multipart, #57). */
const voiceFieldsSchema = z.object({
  durationMs: z.coerce.number().int().min(0).max(ASSISTANT_VOICE_LIMITS.maxDurationMs),
});

export interface VoiceMultipart {
  file: MultipartFile;
  durationMs: number;
  /** Нормализованный и проверенный MIME (без codecs-параметров). */
  mime: string;
}

/**
 * Читает multipart голосового ввода ассистента (#1300): текстовые поля до
 * файловой части + саму file-часть. Ошибки — доменные коды с точным статусом.
 */
export async function readVoiceMultipart(request: FastifyRequest): Promise<VoiceMultipart> {
  // Свой лимит части вместо глобального 200 МБ: иначе тело до 25 МБ
  // вычитывается вхолостую и держит память при каждом запросе.
  const parts = request.parts({ limits: { fileSize: ASSISTANT_VOICE_LIMITS.maxBytes } });
  const fields: Record<string, string> = {};
  try {
    for await (const part of parts) {
      if (part.type === 'file') {
        const parsed = voiceFieldsSchema.safeParse(fields);
        if (!parsed.success) {
          part.file.resume();
          throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Validation failed', {
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              code: issue.code,
              message: issue.message,
            })),
          });
        }
        const mime = normalizeAudioMime(part.mimetype);
        if (!isAssistantVoiceMimeSupported(mime)) {
          part.file.resume();
          throw new DomainException(
            ErrorCode.ASSISTANT_VOICE_UNSUPPORTED,
            'Unsupported audio MIME type',
            { mime },
            415,
          );
        }
        return { file: part, durationMs: parsed.data.durationMs, mime };
      }
      if (!(part.fieldname in fields)) {
        fields[part.fieldname] = String(part.value);
      }
    }
  } catch (error) {
    if (error instanceof DomainException) throw error;
    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') {
      throw new DomainException(
        ErrorCode.ASSISTANT_VOICE_TOO_LARGE,
        'Audio exceeds size limit',
        { maxBytes: ASSISTANT_VOICE_LIMITS.maxBytes },
        413,
      );
    }
    if (code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Unexpected multipart shape',
        undefined,
        400,
      );
    }
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Multipart upload failed',
      undefined,
      400,
    );
  }
  throw new DomainException(
    ErrorCode.VALIDATION_FAILED,
    'multipart/form-data with a file part is required',
  );
}

/**
 * Собирает аудио в память с жёстким потолком из контракта: STT-провайдер
 * принимает Buffer без временных файлов. Поток после ошибки дренируется,
 * иначе соединение зависает на непрочитанном теле.
 */
export async function readVoiceFile(file: MultipartFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of file.file) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += bytes.byteLength;
      if (total > ASSISTANT_VOICE_LIMITS.maxBytes) {
        file.file.resume();
        throw new DomainException(
          ErrorCode.ASSISTANT_VOICE_TOO_LARGE,
          'Audio exceeds size limit',
          { maxBytes: ASSISTANT_VOICE_LIMITS.maxBytes },
          413,
        );
      }
      chunks.push(bytes);
    }
  } catch (error) {
    if (error instanceof DomainException) throw error;
    const code = (error as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') {
      // @fastify/multipart прервал поток по своему жёсткому лимиту.
      throw new DomainException(
        ErrorCode.ASSISTANT_VOICE_TOO_LARGE,
        'Audio exceeds size limit',
        { maxBytes: ASSISTANT_VOICE_LIMITS.maxBytes },
        413,
      );
    }
    if (code === 'FST_FILES_LIMIT' || code === 'FST_PARTS_LIMIT') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Unexpected multipart shape',
        undefined,
        400,
      );
    }
    // Обрыв загрузки/сети — не «слишком большая запись»: это ошибка входа.
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Audio upload failed', undefined, 400);
  }
  // @fastify/multipart при превышении fileSize НЕ бросает ошибку в поток:
  // он выставляет truncated и молча обрезает файл — проверяем флаг явно.
  if ((file.file as { truncated?: boolean }).truncated) {
    throw new DomainException(
      ErrorCode.ASSISTANT_VOICE_TOO_LARGE,
      'Audio exceeds size limit',
      { maxBytes: ASSISTANT_VOICE_LIMITS.maxBytes },
      413,
    );
  }
  return Buffer.concat(chunks, total);
}

/** Имя файла для STT-конвейера: всегда генерируется по проверенному MIME. */
export function voiceFileName(mimeInput: string): string {
  const mime = normalizeAudioMime(mimeInput);
  const extension =
    {
      'audio/webm': 'webm',
      'audio/ogg': 'ogg',
      'audio/mp4': 'm4a',
      'audio/x-m4a': 'm4a',
      'audio/mpeg': 'mp3',
      'audio/wav': 'wav',
      'audio/aac': 'aac',
    }[mime] ?? 'webm';
  return `voice.${extension}`;
}
