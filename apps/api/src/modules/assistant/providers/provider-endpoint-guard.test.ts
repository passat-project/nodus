import { describe, expect, it } from 'vitest';

import {
  assertAllowedProviderUrl,
  isLocalProviderUrl,
  parseLocalLlmAllowlist,
} from './provider-endpoint-guard.js';
import { redactProviderSecret, sanitizeCustomHeaders } from './provider-http.helpers.js';

/** Тесты гварда адресов LLM-провайдеров, классификации облако/локальный и санитизации заголовков/секретов. */
describe('provider-endpoint-guard', () => {
  it('разрешает публичный https-адрес и классифицирует его как облачный (isLocal=false)', () => {
    const info = assertAllowedProviderUrl('https://openrouter.ai/api/v1');
    expect(info.isLocal).toBe(false);
    expect(isLocalProviderUrl('https://openrouter.ai/api/v1')).toBe(false);
  });

  it('отклоняет query/fragment, учетные данные, link-local и внутренние контейнеры Nodus', () => {
    const forbidden = [
      'https://openrouter.ai/api/v1?api_key=123',
      'https://openrouter.ai/api/v1#frag',
      'https://user:pass@openrouter.ai/api/v1',
      'http://169.254.169.254/latest/meta-data',
      'http://postgres:5432/v1',
      'http://redis:6379/v1',
      'http://minio:9000/v1',
      'http://127.0.0.1:11434/v1',
    ];
    for (const url of forbidden) {
      expect(() => assertAllowedProviderUrl(url, []), url).toThrow();
    }
  });

  it('разрешает локальный LLM только при явном ASSISTANT_LOCAL_LLM_ALLOWLIST и помечает isLocal=true', () => {
    const allowlist = parseLocalLlmAllowlist('http://ollama.internal:11434, 127.0.0.1:11434');
    const info = assertAllowedProviderUrl('http://127.0.0.1:11434/v1', allowlist);
    expect(info.isLocal).toBe(true);
    expect(isLocalProviderUrl('http://127.0.0.1:11434/v1', allowlist)).toBe(true);

    // Другой порт не из allowlist отклоняется.
    expect(() => assertAllowedProviderUrl('http://127.0.0.1:5432/v1', allowlist)).toThrow();
  });
});

describe('provider-http.helpers', () => {
  it('вырезает apiKey, Bearer и sk-токены из диагностических сообщений', () => {
    const raw =
      'upstream rejected Bearer secret-jwt-123 and key my-secret-token and sk-abcdefgh12345';
    const cleaned = redactProviderSecret(raw, 'my-secret-token');
    expect(cleaned).not.toContain('secret-jwt-123');
    expect(cleaned).not.toContain('my-secret-token');
    expect(cleaned).not.toContain('sk-abcdefgh12345');
  });

  it('фильтрует служебные заголовки и управляющие символы CR/LF', () => {
    const sanitized = sanitizeCustomHeaders([
      { name: 'Host', value: 'evil.example' },
      { name: 'Authorization', value: 'Bearer hijack' },
      { name: 'X-Custom', value: 'ok-value' },
      { name: 'X-Bad', value: 'line1\r\nX-Injected: 1' },
    ]);
    expect(sanitized).toEqual({ 'X-Custom': 'ok-value' });
  });
});
