import { describe, expect, it, vi } from 'vitest';

import {
  createAiSearchTimeouts,
  createEmbeddingProvider,
  createRerankerProvider,
} from './ai-search.module.js';

describe('AiSearchModule фабрики (#1251)', () => {
  it('при SEARCH_SEMANTIC_ENABLED=false возвращает Noop-провайдеры (graceful degradation)', async () => {
    const logger = { log: vi.fn() };
    const embed = createEmbeddingProvider({ SEARCH_SEMANTIC_ENABLED: 'false' }, logger);
    const rerank = createRerankerProvider({ SEARCH_SEMANTIC_ENABLED: 'false' }, logger);

    expect(embed.isAvailable()).toBe(false);
    expect(embed.dimensions()).toBe(1024);
    expect(rerank.isAvailable()).toBe(false);
    await expect(embed.embedQuery('тест')).rejects.toThrow(/disabled/);
    await expect(rerank.rerank('q', ['d'])).rejects.toThrow(/disabled/);
    expect(logger.log).not.toHaveBeenCalled();
  });

  it('при SEARCH_SEMANTIC_ENABLED=true создаёт HTTP-провайдеры и логирует только origin без ключей', () => {
    const logger = { log: vi.fn() };
    const env = {
      SEARCH_SEMANTIC_ENABLED: 'true',
      EMBEDDING_BASE_URL: 'http://user:pass@nodus-embed:8081/secret-path?key=1',
      EMBEDDING_API_KEY: 'super-secret-embed-key',
      EMBEDDING_MODEL: 'Qwen3-Embedding-0.6B-Q8_0',
      EMBEDDING_DIM: '1024',
      RERANKER_BASE_URL: 'http://nodus-rerank:8082',
      RERANKER_API_KEY: 'super-secret-rerank-key',
      RERANKER_MODEL: 'bge-reranker-v2-m3-Q8_0',
    };

    const embed = createEmbeddingProvider(env, logger);
    const rerank = createRerankerProvider(env, logger);

    expect(embed.isAvailable()).toBe(true);
    expect(embed.modelName()).toBe('Qwen3-Embedding-0.6B-Q8_0');
    expect(rerank.isAvailable()).toBe(true);
    expect(rerank.modelName()).toBe('bge-reranker-v2-m3-Q8_0');
    expect(logger.log).toHaveBeenCalledTimes(2);
    const loggedText = logger.log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(loggedText).toContain('http://nodus-embed:8081');
    expect(loggedText).not.toContain('super-secret');
    expect(loggedText).not.toContain('secret-path');
  });

  it('отклоняет небезопасные схемы URL (file://, ftp://) в фабриках провайдеров', () => {
    const logger = { log: vi.fn() };
    expect(() =>
      createEmbeddingProvider(
        { SEARCH_SEMANTIC_ENABLED: 'true', EMBEDDING_BASE_URL: 'file:///etc/passwd' },
        logger,
      ),
    ).toThrow(/http:\/\/ или https:\/\//);
    expect(() =>
      createRerankerProvider(
        { SEARCH_SEMANTIC_ENABLED: 'true', RERANKER_BASE_URL: 'ftp://internal:8082' },
        logger,
      ),
    ).toThrow(/http:\/\/ или https:\/\//);
  });

  it('читает настраиваемые интерактивные таймауты и подставляет безопасные дефолты (#1262)', () => {
    expect(createAiSearchTimeouts({})).toEqual({
      embedQueryTimeoutMs: 5_000,
      rerankTimeoutMs: 6_000,
    });
    expect(
      createAiSearchTimeouts({
        SEARCH_SEMANTIC_EMBED_TIMEOUT_MS: '7500',
        RERANKER_TIMEOUT_MS: '9000',
      }),
    ).toEqual({
      embedQueryTimeoutMs: 7_500,
      rerankTimeoutMs: 9_000,
    });
    // Выходящие за пределы [500, 30000] значения безопасно откатываются на дефолт.
    expect(
      createAiSearchTimeouts({
        SEARCH_SEMANTIC_EMBED_TIMEOUT_MS: '10',
        RERANKER_TIMEOUT_MS: '999999',
      }),
    ).toEqual({
      embedQueryTimeoutMs: 5_000,
      rerankTimeoutMs: 6_000,
    });
  });
});
