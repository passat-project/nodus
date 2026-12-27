import { HttpStatus } from '@nestjs/common';
import { ErrorCode, type ApiErrorResponse } from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import { isRetryableTransactionError } from '../database/transaction-runner.js';

/** Коды ошибок входных данных PostgreSQL (класс `22xxx`), безопасно маппящиеся в `400 VALIDATION_FAILED` (#1918). */
const PG_INPUT_VALIDATION_CODES: ReadonlySet<string> = new Set([
  '22001', // string_data_right_truncation
  '22003', // numeric_value_out_of_range (int4/bigint overflow)
  '22007', // invalid_datetime_format
  '22008', // datetime_field_overflow (например, год 0000)
  '22021', // character_not_in_repertoire (например, NUL-байт 0x00)
  '22P02', // invalid_text_representation (невалидный UUID/число/тип)
]);

/** Извлекает SQLSTATE PostgreSQL из ошибки Prisma 7 / `@prisma/adapter-pg` (без утечки SQL наружу). */
export function extractPgErrorCode(exception: unknown): string | null {
  if (!exception || typeof exception !== 'object') return null;
  const err = exception as {
    meta?: {
      code?: unknown;
      driverAdapterError?: { cause?: { originalCode?: unknown; code?: unknown } };
    };
    driverAdapterError?: { cause?: { originalCode?: unknown; code?: unknown } };
    cause?: { originalCode?: unknown; code?: unknown };
  };
  const candidates = [
    err.meta?.code,
    err.meta?.driverAdapterError?.cause?.originalCode,
    err.meta?.driverAdapterError?.cause?.code,
    err.driverAdapterError?.cause?.originalCode,
    err.driverAdapterError?.cause?.code,
    err.cause?.originalCode,
    err.cause?.code,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return null;
}

/**
 * Преобразует известную ошибку Prisma 7 в безопасный HTTP-ответ контракта без утечки SQL.
 * Возвращает `null` для неизвестных/неклиентских кодов — фильтр залогирует их как 500 `INTERNAL_ERROR`.
 */
export function mapPrismaKnownError(
  exception: InstanceType<typeof Prisma.PrismaClientKnownRequestError>,
  traceId: string,
): { status: number; body: ApiErrorResponse } | null {
  // Конфликт сериализации / deadlock: Prisma P2034 (OPS-06) и raw SQL P2010 (@prisma/adapter-pg, #1109).
  if (
    exception.code === 'P2034' ||
    (exception.code === 'P2010' && isRetryableTransactionError(exception))
  ) {
    return {
      status: HttpStatus.CONFLICT,
      body: {
        code: ErrorCode.CONFLICT,
        message: 'Concurrent update conflict, please retry',
        traceId,
      },
    };
  }
  // Raw SQL P2010 с клиентским SQLSTATE класса `22xxx` (#1918): синтаксические/схемные ошибки (`42601`) остаются 500.
  if (exception.code === 'P2010') {
    const pgCode = extractPgErrorCode(exception);
    if (pgCode && PG_INPUT_VALIDATION_CODES.has(pgCode)) {
      return {
        status: HttpStatus.BAD_REQUEST,
        body: { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid input data', traceId },
      };
    }
  }
  switch (exception.code) {
    case 'P2000': // значение превышает максимальную длину колонки (#1918)
      return {
        status: HttpStatus.BAD_REQUEST,
        body: { code: ErrorCode.VALIDATION_FAILED, message: 'Input value is too long', traceId },
      };
    case 'P2002': // уникальное ограничение
      return {
        status: HttpStatus.CONFLICT,
        body: {
          code: ErrorCode.CONFLICT,
          message: 'A record with this value already exists',
          details: { fields: (exception.meta?.target as string[]) ?? [] },
          traceId,
        },
      };
    case 'P2025': // запись не найдена
      return {
        status: HttpStatus.NOT_FOUND,
        body: { code: ErrorCode.NOT_FOUND, message: 'Record not found', traceId },
      };
    case 'P2003': // FK-ограничение
      return {
        status: HttpStatus.BAD_REQUEST,
        body: {
          code: ErrorCode.VALIDATION_FAILED,
          message: 'Referenced record does not exist',
          traceId,
        },
      };
    case 'P2007': // ошибка валидации входных данных БД (#1918)
    case 'P2039': // ошибка входных данных драйвера Prisma 7 (int4/bigint/date/NUL, #1918)
      return {
        status: HttpStatus.BAD_REQUEST,
        body: { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid input data', traceId },
      };
    case 'P2020': // значение вне допустимого диапазона типа (#1918)
      return {
        status: HttpStatus.BAD_REQUEST,
        body: {
          code: ErrorCode.VALIDATION_FAILED,
          message: 'Input value is out of range',
          traceId,
        },
      };
    case 'P2023': // невалидный UUID / формат колонки БД (OPS-06)
      return {
        status: HttpStatus.BAD_REQUEST,
        body: { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid identifier format', traceId },
      };
    case 'P2024': // таймаут ожидания соединения из пула БД (OPS-06)
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        body: {
          code: ErrorCode.INTERNAL_ERROR,
          message: 'Service temporarily unavailable',
          traceId,
        },
      };
    default:
      return null;
  }
}
