import { afterEach, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';

import { STT_PROVIDER, type SttProvider } from '../ports/stt-provider.port.js';
import { HttpOpenAiSttProvider } from './http-openai-stt.provider.js';
import { NoopSttProvider } from './noop-stt.provider.js';
import { SttModule } from './stt.module.js';

/** Модульные тесты DI-фабрики `SttModule` (#1241). */
describe('SttModule (#1241)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('при выключенном STT_ENABLED предоставляет NoopSttProvider', async () => {
    delete process.env.STT_ENABLED;
    const mod = await Test.createTestingModule({ imports: [SttModule] }).compile();
    const provider = mod.get<SttProvider>(STT_PROVIDER);
    expect(provider).toBeInstanceOf(NoopSttProvider);
    expect(provider.isAvailable()).toBe(false);
    await mod.close();
  });

  it('при STT_ENABLED=true предоставляет HttpOpenAiSttProvider с параметрами из env', async () => {
    process.env.STT_ENABLED = 'true';
    process.env.STT_BASE_URL = 'http://stt:9007';
    process.env.STT_AUTH_TOKEN = 'tok';
    process.env.STT_MODEL = 'gigaam-v3-e2e-ctc';
    process.env.STT_TIMEOUT_MS = '45000';

    const mod = await Test.createTestingModule({ imports: [SttModule] }).compile();
    const provider = mod.get<SttProvider>(STT_PROVIDER);
    expect(provider).toBeInstanceOf(HttpOpenAiSttProvider);
    expect(provider.isAvailable()).toBe(true);
    await mod.close();
  });
});
