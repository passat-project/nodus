import { afterEach, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';

import { validateEnv } from '../config/env.schema.js';
import { OCR_PROVIDER, type OcrProvider } from '../ports/ocr-provider.port.js';
import { HttpRapidOcrProvider } from './http-rapid-ocr.provider.js';
import { NoopOcrProvider } from './noop-ocr.provider.js';
import { OcrModule } from './ocr.module.js';

describe('OcrModule и OCR_* env (#1246)', () => {
  const prev = { ...process.env };

  afterEach(() => {
    process.env = { ...prev };
  });

  it('возвращает NoopOcrProvider при OCR_ENABLED=false', async () => {
    delete process.env.OCR_ENABLED;
    const mod = await Test.createTestingModule({ imports: [OcrModule] }).compile();
    const provider = mod.get<OcrProvider>(OCR_PROVIDER);
    expect(provider).toBeInstanceOf(NoopOcrProvider);
    expect(provider.isAvailable()).toBe(false);
    await mod.close();
  });

  it('возвращает HttpRapidOcrProvider при OCR_ENABLED=true и валидирует OCR_AUTH_TOKEN', async () => {
    process.env.OCR_ENABLED = 'true';
    process.env.OCR_BASE_URL = 'http://ocr:9008';
    process.env.OCR_AUTH_TOKEN = 'secret-ocr-token-16plus';
    process.env.OCR_TIMEOUT_MS = '60000';

    const mod = await Test.createTestingModule({ imports: [OcrModule] }).compile();
    const provider = mod.get<OcrProvider>(OCR_PROVIDER);
    expect(provider).toBeInstanceOf(HttpRapidOcrProvider);
    expect(provider.isAvailable()).toBe(true);
    await mod.close();

    const baseEnv: Record<string, string> = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/nodus',
      REDIS_URL: 'redis://localhost:6379',
      JWT_SECRET: 'a'.repeat(32),
      STORAGE_ENDPOINT: 'http://localhost:9000',
      STORAGE_BUCKET: 'nodus',
      STORAGE_ACCESS_KEY: 'access-key',
      STORAGE_SECRET_KEY: 'secret-key-8plus',
      STORAGE_URL_SECRET: 'b'.repeat(32),
      OCR_ENABLED: 'true',
      OCR_BASE_URL: 'http://ocr:9008',
      OCR_AUTH_TOKEN: 'secret-ocr-token-16plus',
    };
    const parsed = validateEnv({
      ...baseEnv,
      OCR_MAX_FILE_BYTES: '524288000',
      OCR_MAX_IN_MEMORY_FILE_BYTES: '125829120',
      OCR_STREAM_THRESHOLD_BYTES: '52428800',
      OCR_AUTO_BACKFILL_ENABLED: 'true',
      SEARCH_EMBED_MAX_BACKFILL_QUEUE: '15000',
      SEARCH_EMBED_AUTO_BACKFILL_ENABLED: 'true',
    });
    expect(parsed.OCR_ENABLED).toBe(true);
    expect(parsed.OCR_BASE_URL).toBe('http://ocr:9008');
    expect(parsed.OCR_MAX_FILE_BYTES).toBe(524_288_000);
    expect(parsed.OCR_MAX_IN_MEMORY_FILE_BYTES).toBe(125_829_120);
    expect(parsed.OCR_STREAM_THRESHOLD_BYTES).toBe(52_428_800);
    expect(parsed.OCR_AUTO_BACKFILL_ENABLED).toBe(true);
    expect(parsed.SEARCH_EMBED_MAX_BACKFILL_QUEUE).toBe(15_000);
    expect(parsed.SEARCH_EMBED_AUTO_BACKFILL_ENABLED).toBe(true);

    expect(() => validateEnv({ ...baseEnv, OCR_AUTH_TOKEN: '' })).toThrow(/OCR_AUTH_TOKEN/);
    expect(() => validateEnv({ ...baseEnv, OCR_BASE_URL: 'ftp://ocr:9008' })).toThrow();
  });
});
