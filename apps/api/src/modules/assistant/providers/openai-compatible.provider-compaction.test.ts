import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../core/http/ssrf-fetch.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../core/http/ssrf-fetch.js')>();
  return {
    ...original,
    pinnedFetch: (target: string, init?: RequestInit) => globalThis.fetch(target, init),
  };
});

import { OpenAiCompatibleProvider } from './openai-compatible.provider.js';
import type { LlmStreamEvent } from './llm-provider.port.js';

/** Провайдер: tool_choice=none и ранняя отмена чтения (#1489). */

const signal = new AbortController().signal;

function provider() {
  return new OpenAiCompatibleProvider({
    baseUrl: 'https://opencode.ai/zen/go/v1',
    authType: 'bearer',
    apiKey: 'sk-test',
    headers: [],
  });
}

function sseResponse(chunk: string): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenAiCompatibleProvider: cache-safe сжатие (#1489)', () => {
  it('передаёт tool_choice: none с tools[]', async () => {
    const captured: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        captured.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return sseResponse('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
      }),
    );
    const events: LlmStreamEvent[] = [];
    for await (const event of provider().streamChat({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [
        {
          type: 'function',
          function: { name: 'tasks.list', description: 'x', parameters: {} },
        },
      ],
      toolChoice: 'none',
      signal,
    })) {
      events.push(event);
    }
    expect(captured[0]?.tool_choice).toBe('none');
    expect(captured[0]?.tools).toHaveLength(1);
    expect(events.some((event) => event.type === 'text.delta')).toBe(true);
  });

  it('ранний break потребителя отменяет тело ответа провайдера', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Привет"}}]}\n\n'),
        );
      },
      cancel,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(stream, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }),
      ),
    );
    for await (const event of provider().streamChat({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      signal,
    })) {
      if (event.type === 'text.delta') break;
    }
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
