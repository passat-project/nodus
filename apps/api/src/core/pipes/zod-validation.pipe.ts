import { Injectable, type PipeTransform } from '@nestjs/common';
import { ErrorCode } from '@nodus/contracts';
import type { z } from 'zod';

import { DomainException } from '../errors/domain-exception.js';

/**
 * Регулярное выражение для ISO-дат/моментов времени с годом `0000` или отрицательным годом
 * (PostgreSQL не поддерживает год `0000` и падает с `22007`/`22008`, тогда как Zod v4 и JS Date
 * пропускают `0000-01-01` / `0000-01-01T00:00:00Z`, #1918).
 */
const ISO_INVALID_YEAR_RE =
  /^(?:-\d{4,6}|\+?0{4,6})-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** Потолок глубины обхода входных данных при санитарной проверке. */
const MAX_SANITIZE_DEPTH = 64;

interface InputIssue {
  path: string;
  code: string;
  message: string;
}

/**
 * Рекурсивно проверяет провалидированное значение на системные ошибки входа,
 * способные уронить PostgreSQL с HTTP 500 (#1918):
 * 1) NUL-байты (`\u0000`, PG `22021`);
 * 2) ISO-даты года `0000` / отрицательного года и `Date` вне диапазона `0001..9999` (PG `22008`).
 */
function findUnsafeInputIssue(value: unknown, path = '', depth = 0): InputIssue | null {
  if (depth > MAX_SANITIZE_DEPTH || value === null || value === undefined) return null;
  if (typeof value === 'string') {
    if (value.includes('\u0000')) {
      return { path, code: 'invalid_string', message: 'String must not contain null byte' };
    }
    if (ISO_INVALID_YEAR_RE.test(value)) {
      return { path, code: 'invalid_date', message: 'Date year must be between 0001 and 9999' };
    }
    return null;
  }
  if (value instanceof Date) {
    const year = value.getUTCFullYear();
    if (Number.isNaN(value.getTime()) || year < 1 || year > 9999) {
      return { path, code: 'invalid_date', message: 'Date year must be between 0001 and 9999' };
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const issue = findUnsafeInputIssue(value[i], path ? `${path}.${i}` : String(i), depth + 1);
      if (issue) return issue;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const nextPath = path ? `${path}.${key}` : key;
      if (key.includes('\u0000')) {
        return {
          path: nextPath,
          code: 'invalid_string',
          message: 'Key must not contain null byte',
        };
      }
      const issue = findUnsafeInputIssue(nested, nextPath, depth + 1);
      if (issue) return issue;
    }
  }
  return null;
}

/**
 * Канон валидации (patterns.md): схема из `@nodus/contracts` передаётся явно —
 * `@UsePipes(new ZodValidationPipe(createTaskSchema))`.
 * Любая ошибка валидации → `VALIDATION_FAILED` единого формата с `details.issues`.
 */
@Injectable()
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    // Рекурсивная схема формулы на патологической вложенности может
    // переполнить стек ДО проверки глубины движком: это ошибка входа (422),
    // а не 500.
    let result: { success: true; data: z.infer<T> } | { success: false; error: z.ZodError };
    try {
      result = this.schema.safeParse(value) as typeof result;
    } catch (error) {
      if (error instanceof RangeError) {
        throw new DomainException(ErrorCode.FORMULA_AST_INVALID, 'Formula is too deep', {
          issues: [{ path: '', code: 'depth', message: 'formula AST is too deep' }],
        });
      }
      throw error;
    }
    if (!result.success) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Validation failed', {
        issues: result.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message,
        })),
      });
    }
    const unsafe = findUnsafeInputIssue(result.data);
    if (unsafe) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Validation failed', {
        issues: [unsafe],
      });
    }
    return result.data;
  }
}
