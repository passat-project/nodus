import { describe, expect, it, vi } from 'vitest';

import { HttpLlamaRerankerProvider } from './http-llama-reranker.provider.js';

describe('HttpLlamaRerankerProvider (#1251)', () => {
  it('восстанавливает исходный порядок документов и калибрует сырые логиты через sigmoid в [0, 1]', async () => {
    const fetchMock = vi.fn(async () => {
      // llama-server возвращает results, отсортированные по убыванию relevance_score.
      return new Response(
        JSON.stringify({
          results: [
            { index: 1, relevance_score: 4.5 },
            { index: 2, relevance_score: 0.0 },
            { index: 0, relevance_score: -5.0 },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const provider = new HttpLlamaRerankerProvider(
      {
        baseUrl: 'http://nodus-rerank:8082',
        apiKey: 'rerank-secret',
        model: 'bge-reranker-v2-m3-Q8_0',
        timeoutMs: 3_000,
      },
      fetchMock as unknown as typeof fetch,
    );

    const scores = await provider.rerank('пожарная сигнализация', [
      'шум',
      'точный ответ',
      'средний',
    ]);
    expect(scores).toHaveLength(3);
    expect(scores[0]!).toBeLessThan(0.02);
    expect(scores[1]!).toBeGreaterThan(0.98);
    expect(scores[2]!).toBeCloseTo(0.5, 5);
    expect(await provider.rerank('пусто', [])).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://nodus-rerank:8082/v1/rerank',
      expect.objectContaining({
        redirect: 'error',
        headers: expect.objectContaining({ authorization: 'Bearer rerank-secret' }),
      }),
    );
  });

  it('бросает понятную ошибку при HTTP 500, неполном ответе и уважает timeoutMs / AbortSignal', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('loading', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ index: 0, relevance_score: 1.2 }] }), {
          status: 200,
        }),
      );

    const provider = new HttpLlamaRerankerProvider(
      {
        baseUrl: 'http://nodus-rerank:8082',
        model: 'bge-reranker-v2-m3-Q8_0',
        timeoutMs: 3_000,
      },
      fetchMock as unknown as typeof fetch,
    );

    await expect(provider.rerank('q', ['doc1'])).rejects.toThrow('HTTP 503');
    await expect(provider.rerank('q', ['doc1', 'doc2'])).rejects.toThrow(/omitted score/);

    const slowFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason ?? new Error('aborted')),
        );
      });
    });
    const slowProvider = new HttpLlamaRerankerProvider(
      {
        baseUrl: 'http://nodus-rerank:8082',
        model: 'bge-reranker-v2-m3-Q8_0',
        timeoutMs: 40,
      },
      slowFetch as unknown as typeof fetch,
    );
    await expect(slowProvider.rerank('q', ['doc1'])).rejects.toThrow();

    const controller = new AbortController();
    controller.abort();
    await expect(slowProvider.rerank('q', ['doc1'], controller.signal)).rejects.toThrow();
  });
});
