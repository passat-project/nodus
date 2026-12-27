import { describe, expect, it } from 'vitest';

import {
  aiSettingsBodySchema,
  assistantHeaderSchema,
  assistantProviderUrlSchema,
  MAX_ASSISTANT_PROVIDER_MODELS,
} from './ai-settings.schemas.js';

const PROVIDER_ID = '11111111-1111-4111-8111-111111111111';

function body(overrides: Record<string, unknown> = {}) {
  return {
    providers: [
      {
        id: PROVIDER_ID,
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiFormat: 'openai-chat',
        authType: 'bearer',
        headers: [],
        enabled: true,
        models: [],
      },
    ],
    defaultProviderId: null,
    defaultModelId: null,
    instructions: '',
    ...overrides,
  };
}

describe('aiSettingsBodySchema: провайдер по умолчанию (#1386)', () => {
  it('валидный список провайдеров и дефолт проходят проверку', () => {
    expect(
      aiSettingsBodySchema.safeParse(
        body({ defaultProviderId: PROVIDER_ID, defaultModelId: 'deepseek/deepseek-v4.1-flash' }),
      ).success,
    ).toBe(true);
    expect(aiSettingsBodySchema.safeParse(body()).success).toBe(true);
  });

  it('дефолтный провайдер вне списка отклоняется', () => {
    const parsed = aiSettingsBodySchema.safeParse(
      body({
        defaultProviderId: '22222222-2222-4222-8222-222222222222',
        defaultModelId: 'deepseek/deepseek-v4.1-flash',
      }),
    );
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toEqual(['defaultProviderId']);
    }
  });

  it('W2-06-2 (#1920): принимает до MAX_ASSISTANT_PROVIDER_MODELS (500) моделей и отклоняет больше', () => {
    const makeModels = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({ id: `openrouter/model-${idx}` }));
    const ok = aiSettingsBodySchema.safeParse(
      body({
        providers: [
          {
            id: PROVIDER_ID,
            name: 'OpenRouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiFormat: 'openai-chat',
            authType: 'bearer',
            headers: [],
            enabled: true,
            models: makeModels(MAX_ASSISTANT_PROVIDER_MODELS),
          },
        ],
      }),
    );
    expect(ok.success).toBe(true);

    const tooMany = aiSettingsBodySchema.safeParse(
      body({
        providers: [
          {
            id: PROVIDER_ID,
            name: 'OpenRouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiFormat: 'openai-chat',
            authType: 'bearer',
            headers: [],
            enabled: true,
            models: makeModels(MAX_ASSISTANT_PROVIDER_MODELS + 1),
          },
        ],
      }),
    );
    expect(tooMany.success).toBe(false);
  });
});

describe('assistantHeaderSchema: учётные данные не живут в «дополнительных заголовках»', () => {
  it('обычные заголовки проходят (HTTP-Referer для OpenRouter)', () => {
    expect(
      assistantHeaderSchema.safeParse({ name: 'HTTP-Referer', value: 'https://nodus.by' }).success,
    ).toBe(true);
    expect(assistantHeaderSchema.safeParse({ name: 'X-Title', value: 'Nodus' }).success).toBe(true);
  });

  it.each(['Authorization', 'x-api-key', 'Cookie', 'Proxy-Authorization', 'X-Auth-Token'])(
    'секретный заголовок %s отклоняется с понятной подсказкой',
    (name) => {
      const parsed = assistantHeaderSchema.safeParse({ name, value: 'Bearer sk-secret' });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.message).toMatch(/полем «Ключ»/);
      }
    },
  );

  it('пустое имя и превышение длины отклоняются русским сообщением (I15, #1920)', () => {
    const emptyName = assistantHeaderSchema.safeParse({ name: '', value: 'only-value' });
    expect(emptyName.success).toBe(false);
    if (!emptyName.success) {
      expect(emptyName.error.issues[0]?.message).toBe('Укажите имя заголовка');
    }

    const longName = assistantHeaderSchema.safeParse({ name: 'X'.repeat(101), value: 'ok' });
    expect(longName.success).toBe(false);
    if (!longName.success) {
      expect(longName.error.issues[0]?.message).toBe('Имя заголовка не длиннее 100 символов');
    }

    const longVal = assistantHeaderSchema.safeParse({ name: 'X-Test', value: 'v'.repeat(501) });
    expect(longVal.success).toBe(false);
    if (!longVal.success) {
      expect(longVal.error.issues[0]?.message).toBe('Значение заголовка не длиннее 500 символов');
    }
  });
});

describe('assistantProviderUrlSchema: адрес провайдера', () => {
  it('http(s) без логина и параметров принимается', () => {
    expect(assistantProviderUrlSchema.safeParse('https://openrouter.ai/api/v1').success).toBe(true);
    expect(assistantProviderUrlSchema.safeParse('http://localhost:11434/v1').success).toBe(true);
  });

  it('логин, пароль и query отклоняются (секрет не должен уехать в URL)', () => {
    expect(assistantProviderUrlSchema.safeParse('https://user:pass@api.example/v1').success).toBe(
      false,
    );
    expect(assistantProviderUrlSchema.safeParse('https://api.example/v1?key=secret').success).toBe(
      false,
    );
  });
});
