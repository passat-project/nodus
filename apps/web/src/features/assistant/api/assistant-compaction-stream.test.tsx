// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';

import { useAssistantStore } from '../model/assistant-store.js';
import {
  clearPendingAttach,
  recoverAssistantRun,
  startRunStream,
  stopRunStream,
} from './assistant-api.js';

/** SSE-события cache-safe сжатия обновляют живой буфер (#1489). */

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const RUN_ID = '33333333-3333-4333-8333-333333333333';
const MESSAGE_ID = '44444444-4444-4444-8444-444444444444';

const COMPACTION = {
  id: '55555555-5555-4555-8555-555555555555',
  seq: 1,
  afterMessageId: MESSAGE_ID,
  digest: '### Вопросы и темы сотрудника\n- Задачи',
  tokensBefore: 104_000,
  tokensAfter: 15_000,
  createdAt: '2026-12-13T10:00:00.000Z',
};

function sse(frames: string[]): Response {
  const body = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function frame(seq: number, type: string, data: Record<string, unknown>): string {
  return `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify({ seq, type, ...data })}\n\n`;
}

function startLive() {
  useAssistantStore.getState().startLive({
    runId: RUN_ID,
    sessionId: SESSION_ID,
    userText: 'вопрос',
    userMessageId: null,
  });
}

beforeEach(() => {
  useAssistantStore.setState({ open: false, activeId: null, pending: null, live: null });
});

afterEach(() => {
  stopRunStream();
  clearPendingAttach();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('startRunStream: события сжатия (#1489)', () => {
  it('message.completed не закрывает поток; compaction.completed сохраняет чип до run.completed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sse([
          frame(1, 'run.started', { messageId: MESSAGE_ID, model: 'm' }),
          frame(2, 'message.delta', { text: 'Готовый ответ' }),
          frame(3, 'message.completed', {
            messageId: MESSAGE_ID,
            text: 'Готовый ответ',
            reasoning: null,
            workMs: 500,
          }),
          frame(4, 'compaction.started', { afterMessageId: MESSAGE_ID }),
          frame(5, 'compaction.completed', { compaction: COMPACTION }),
          frame(6, 'run.completed', { inputTokens: 10, outputTokens: 5, contextTokens: 104_000 }),
        ]),
      ),
    );
    startLive();
    startRunStream(RUN_ID, SESSION_ID, () => undefined);
    await waitFor(() => expect(useAssistantStore.getState().live?.status).toBe('done'));
    const live = useAssistantStore.getState().live!;
    expect(live.text).toBe('Готовый ответ');
    expect(live.compacting).toBe(false);
    expect(live.compaction).toMatchObject({ id: COMPACTION.id, afterMessageId: MESSAGE_ID });
  });

  it('F5 во время сжатия: recoverAssistantRun восстанавливает буфер и чип из журнала', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sse([
          frame(1, 'run.started', { messageId: MESSAGE_ID, model: 'm' }),
          frame(2, 'message.delta', { text: 'Ответ' }),
          frame(3, 'message.completed', {
            messageId: MESSAGE_ID,
            text: 'Ответ',
            reasoning: null,
            workMs: 500,
          }),
          frame(4, 'compaction.started', { afterMessageId: MESSAGE_ID }),
          frame(5, 'compaction.completed', { compaction: COMPACTION }),
          frame(6, 'run.completed', { inputTokens: 10, outputTokens: 5 }),
        ]),
      ),
    );
    recoverAssistantRun(RUN_ID, SESSION_ID, MESSAGE_ID);
    await waitFor(() => expect(useAssistantStore.getState().live?.status).toBe('done'));
    const live = useAssistantStore.getState().live!;
    expect(live.text).toBe('Ответ');
    expect(live.compaction).toMatchObject({ id: COMPACTION.id });
    expect(live.compacting).toBe(false);
  });

  it('compaction.failed сохраняет ошибку и не роняет прогон', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sse([
          frame(1, 'run.started', { messageId: MESSAGE_ID, model: null }),
          frame(2, 'compaction.started', { afterMessageId: MESSAGE_ID }),
          frame(3, 'compaction.failed', { message: 'Не удалось сжать контекст' }),
          frame(4, 'run.completed', { inputTokens: 10, outputTokens: 5 }),
        ]),
      ),
    );
    startLive();
    startRunStream(RUN_ID, SESSION_ID, () => undefined);
    await waitFor(() => expect(useAssistantStore.getState().live?.status).toBe('done'));
    const live = useAssistantStore.getState().live!;
    expect(live.compacting).toBe(false);
    expect(live.compactionError).toBe('Не удалось сжать контекст');
  });
});
