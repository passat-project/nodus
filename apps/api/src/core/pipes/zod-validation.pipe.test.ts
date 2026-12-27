import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';
import { z } from 'zod';

import { DomainException } from '../errors/domain-exception.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

const schema = z.object({
  title: z.string().min(1),
  limit: z.coerce.number().int().max(100).default(50),
});

describe('ZodValidationPipe', () => {
  it('возвращает распарсенное значение с применёнными дефолтами', () => {
    const pipe = new ZodValidationPipe(schema);
    expect(pipe.transform({ title: 'Задача' })).toEqual({ title: 'Задача', limit: 50 });
  });

  it('ошибка → DomainException VALIDATION_FAILED с details.issues', () => {
    const pipe = new ZodValidationPipe(schema);
    try {
      pipe.transform({ title: '', limit: 500 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DomainException);
      const domainError = error as DomainException;
      expect(domainError.code).toBe(ErrorCode.VALIDATION_FAILED);
      const issues = domainError.details?.issues as Array<{ path: string }>;
      expect(issues.map((i) => i.path).sort()).toEqual(['limit', 'title']);
    }
  });

  it('W3-02-1: отклоняет NUL-байт (\\u0000) в строках, вложенных полях и ключах с 400 VALIDATION_FAILED (#1918)', () => {
    const nestedSchema = z.object({
      title: z.string(),
      meta: z.record(z.string(), z.string()).optional(),
    });
    const pipe = new ZodValidationPipe(nestedSchema);

    expect(() => pipe.transform({ title: 'ab\u0000cd' })).toThrowError(
      expect.objectContaining({ code: ErrorCode.VALIDATION_FAILED }),
    );
    expect(() => pipe.transform({ title: 'ok', meta: { 'bad\u0000key': 'v' } })).toThrowError(
      expect.objectContaining({ code: ErrorCode.VALIDATION_FAILED }),
    );
  });

  it('W3-02-1: отклоняет ISO-дату года 0000 и отрицательного года, но пропускает валидные даты и обычный текст (#1918)', () => {
    const dateSchema = z.object({
      deadline: z.string().optional(),
      title: z.string().optional(),
    });
    const pipe = new ZodValidationPipe(dateSchema);

    expect(() => pipe.transform({ deadline: '0000-01-01T00:00:00Z' })).toThrowError(
      expect.objectContaining({ code: ErrorCode.VALIDATION_FAILED }),
    );
    expect(() => pipe.transform({ deadline: '0000-01-01' })).toThrowError(
      expect.objectContaining({ code: ErrorCode.VALIDATION_FAILED }),
    );
    expect(() => pipe.transform({ deadline: '-000001-01-01T00:00:00Z' })).toThrowError(
      expect.objectContaining({ code: ErrorCode.VALIDATION_FAILED }),
    );
    expect(
      pipe.transform({ deadline: '2026-12-27T10:00:00Z', title: 'Договор 0000-01-01' }),
    ).toEqual({
      deadline: '2026-12-27T10:00:00Z',
      title: 'Договор 0000-01-01',
    });
  });
});
