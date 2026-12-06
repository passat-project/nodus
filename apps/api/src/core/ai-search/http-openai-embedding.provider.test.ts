import { describe, expect, it, vi } from 'vitest';

import { AiSearchPriorityGate } from './ai-search-priority.gate.js';
import { HttpOpenAiEmbeddingProvider } from './http-openai-embedding.provider.js';

describe('HttpOpenAiEmbeddingProvider (#1251)', () => {
  it('добавляет Instruct-префикс ТОЛЬКО в embedQuery, а embedDocuments шлёт без префикса с Matryoshka+L2', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      seenBodies.push(body);
      const inputs = body.input as string[];
      // Отдаём сырой вектор 4d (больше targetDim=2) в обратном порядке index — проверяем сортировку и обрезку.
      const data = inputs
        .map((_t, idx) => ({
          index: idx,
          embedding: idx === 0 ? [3, 4, 100, 200] : [0, 5, -50, 77],
        }))
        .reverse();
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const provider = new HttpOpenAiEmbeddingProvider(
      {
        baseUrl: 'http://nodus-embed:8081/',
        apiKey: 'secret-key',
        model: 'Qwen3-Embedding-4B-Q4_K_M',
        dimensions: 2,
        queryInstruction: 'Instruct: Find docs\\nQuery: ',
        timeoutMs: 5_000,
        batchSize: 2,
      },
      fetchMock as unknown as typeof fetch,
    );

    const docVectors = await provider.embedDocuments(['документ 1', 'документ 2']);
    expect(docVectors).toHaveLength(2);
    expect(docVectors[0]![0]).toBeCloseTo(0.6, 5);
    expect(docVectors[0]![1]).toBeCloseTo(0.8, 5);
    expect(docVectors[1]![0]).toBeCloseTo(0, 5);
    expect(docVectors[1]![1]).toBeCloseTo(1, 5);
    expect(seenBodies[0]?.input).toEqual(['документ 1', 'документ 2']);

    const queryVec = await provider.embedQuery('договор подряда');
    expect(queryVec).toHaveLength(2);
    expect(seenBodies[1]?.input).toEqual(['Instruct: Find docs\nQuery: договор подряда']);

    // Проверяем URL, заголовок Authorization и запрет редиректов (SSRF-hardening).
    expect(fetchMock).toHaveBeenCalledWith(
      'http://nodus-embed:8081/v1/embeddings',
      expect.objectContaining({
        redirect: 'error',
        headers: expect.objectContaining({ authorization: 'Bearer secret-key' }),
      }),
    );
  });

  it('разбивает большой список документов по batchSize и пробрасывает HTTP-ошибку без утечки секретов', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ index: 0, embedding: [0, 1] }] }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response('Internal error', { status: 503 }));

    const provider = new HttpOpenAiEmbeddingProvider(
      {
        baseUrl: 'http://nodus-embed:8081',
        model: 'Qwen3-Embedding-4B-Q4_K_M',
        dimensions: 2,
        queryInstruction: 'Query: ',
        timeoutMs: 5_000,
        batchSize: 1,
      },
      fetchMock as unknown as typeof fetch,
    );

    const vectors = await provider.embedDocuments(['a', 'b']);
    expect(vectors).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await expect(provider.embedQuery('fail')).rejects.toThrow('HTTP 503');
  });

  it('передаёт AbortSignal с timeoutMs и уважает внешний AbortController', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('aborted'));
        });
      });
    });

    const provider = new HttpOpenAiEmbeddingProvider(
      {
        baseUrl: 'http://nodus-embed:8081',
        model: 'Qwen3-Embedding-4B-Q4_K_M',
        dimensions: 2,
        queryInstruction: 'Query: ',
        timeoutMs: 40,
        batchSize: 4,
      },
      fetchMock as unknown as typeof fetch,
    );

    await expect(provider.embedQuery('slow')).rejects.toThrow();

    const controller = new AbortController();
    controller.abort(new Error('cancelled-by-caller'));
    await expect(provider.embedDocuments(['a'], controller.signal)).rejects.toThrow();
  });

  it('уступает GPU прямому вызову embedQuery между микро-батчами embedDocuments без внешней обёртки (#1262)', async () => {
    const events: string[] = [];
    const gate = new AiSearchPriorityGate(0);
    let signalFirstBatchStarted!: () => void;
    const firstBatchStarted = new Promise<void>((resolve) => {
      signalFirstBatchStarted = resolve;
    });
    let allowFirstBatchFinish!: () => void;
    const firstBatchGate = new Promise<void>((resolve) => {
      allowFirstBatchFinish = resolve;
    });
    let signalQueryStarted!: () => void;
    const queryStarted = new Promise<void>((resolve) => {
      signalQueryStarted = resolve;
    });
    let allowQueryFinish!: () => void;
    const queryGate = new Promise<void>((resolve) => {
      allowQueryFinish = resolve;
    });

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { input: string[] };
      const firstInput = body.input[0] ?? '';
      if (firstInput === 'doc-1') {
        events.push('bg:batch1:start');
        signalFirstBatchStarted();
        await firstBatchGate;
        events.push('bg:batch1:end');
      } else if (firstInput === 'doc-2') {
        events.push('bg:batch2');
      } else {
        events.push('interactive:query:start');
        signalQueryStarted();
        await queryGate;
        events.push('interactive:query:end');
      }
      return new Response(
        JSON.stringify({ data: body.input.map((_t, index) => ({ index, embedding: [1, 0] })) }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const provider = new HttpOpenAiEmbeddingProvider(
      {
        baseUrl: 'http://nodus-embed:8081',
        model: 'Qwen3-Embedding-4B-Q4_K_M',
        dimensions: 2,
        queryInstruction: 'Query: ',
        timeoutMs: 5_000,
        batchSize: 1,
      },
      fetchMock as unknown as typeof fetch,
      gate,
    );

    const bgPromise = provider.embedDocuments(['doc-1', 'doc-2']);
    await firstBatchStarted;

    // Вызываем embedQuery напрямую (как RAG БЗ), без внешней обёртки gate.runInteractive:
    // собственная обёртка внутри HttpOpenAiEmbeddingProvider.embedQuery обязана заблокировать 2-й фоновый батч.
    const queryPromise = provider.embedQuery('срочный поиск');
    await queryStarted;

    // Отпускаем 1-й фоновый батч: пока embedQuery не завершён, 2-й фоновый батч обязан ждать в gate.
    allowFirstBatchFinish();
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(events).toEqual(['bg:batch1:start', 'interactive:query:start', 'bg:batch1:end']);

    allowQueryFinish();
    await Promise.all([bgPromise, queryPromise]);
    expect(events).toEqual([
      'bg:batch1:start',
      'interactive:query:start',
      'bg:batch1:end',
      'interactive:query:end',
      'bg:batch2',
    ]);
  });

  it('дописывает пробел в Query:, делит батчи > 1200 симв., восстанавливается при HTTP 500 (2→1 и усечение, #1269)', async () => {
    const calls: string[][] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { input: string[] };
      calls.push(body.input);
      // Имитируем переполнение ubatch-size при батче из 2 коротких строк И при одной строке > 300 симв.
      if (body.input.length > 1) {
        return new Response('input is too large to process', { status: 500 });
      }
      if (body.input[0]!.length > 300) {
        return new Response('input is too large to process', { status: 500 });
      }
      return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const provider = new HttpOpenAiEmbeddingProvider(
      {
        baseUrl: 'http://nodus-embed:8081',
        model: 'Qwen3-Embedding-4B-Q4_K_M',
        dimensions: 2,
        // Хвостовой пробел намеренно отсутствует (срезан редактором).
        queryInstruction: 'Instruct: Search\\nQuery:',
        timeoutMs: 5_000,
        batchSize: 2,
      },
      fetchMock as unknown as typeof fetch,
    );

    await provider.embedQuery('насос');
    expect(calls[0]).toEqual(['Instruct: Search\nQuery: насос']);

    calls.length = 0;
    // Две строки по 700 знаков (> 1200 суммарно) сразу упакуются по 1, а 700 > 300 усечётся до 70%→45% (315→315>300? нет, 700*0.45=315; возьмём 400→280).
    const denseA = '12345 '.repeat(70); // 420 симв.
    const denseB = '67890 '.repeat(35); // 210 симв. (420 + 210 = 630 <= 1200 → сначала вместе, потом 500 → разбиение 2→1 → denseA 420 усекается до 294!)
    const vectors = await provider.embedDocuments([denseA, denseB]);
    expect(vectors).toHaveLength(2);
    expect(calls[0]).toHaveLength(2);
    expect(calls.some((c) => c.length === 1 && c[0]!.length <= 300)).toBe(true);
  });

  it('не усекает чанк на транзиентном HTTP 500 (CUDA OOM / рестарт) и ограничивает длину embedQuery (#1269)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('CUDA out of memory', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }), { status: 200 }),
      );
    const provider = new HttpOpenAiEmbeddingProvider(
      {
        baseUrl: 'http://nodus-embed:8081',
        model: 'Qwen3-Embedding-4B-Q4_K_M',
        dimensions: 2,
        queryInstruction: 'Query: ',
        timeoutMs: 5_000,
        batchSize: 2,
      },
      fetchMock as unknown as typeof fetch,
    );
    // Транзиентный 500 без маркера переполнения сразу пробрасывается (ровно 1 попытка, без тихого усечения!).
    await expect(provider.embedDocuments(['Текст документа '.repeat(30)])).rejects.toThrow(
      'HTTP 500',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Сверхдлинный `embedQuery` (прямой RAG-вызов) учитывает длину `queryInstruction` и не рвёт суррогатные пары эмодзи (#1269).
    await provider.embedQuery(`${'🔥'.repeat(600)}`);
    const sentBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { input: string[] };
    const sentText = sentBody.input[0]!;
    expect(sentText.length).toBeLessThanOrEqual(1_000);
    const lastCode = sentText.charCodeAt(sentText.length - 1);
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
  });
});
