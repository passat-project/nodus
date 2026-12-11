// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { waitFor } from '@testing-library/react';

import { useAssistantStore } from '../model/assistant-store.js';
import { startRunStream, stopRunStream } from './assistant-run-stream.js';

/**
 * Поток прогона и ход работы (#1422): реплика перед вызовами уходит из
 * пузыря в ход работы ДО первой строки вызова, а финал прогона авторитетен.
 * Остальные сценарии потока — `assistant-api-stream.test.tsx`.
 */

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const RUN_ID = '33333333-3333-4333-8333-333333333333';
const MESSAGE_ID = '44444444-4444-4444-8444-444444444444';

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
  return `id: ${seq}
event: ${type}
data: ${JSON.stringify({ seq, type, ...data })}

`;
}

beforeEach(() => {
  useAssistantStore.setState({ open: false, activeId: null, pending: null, live: null });
});

afterEach(() => {
  stopRunStream();
  vi.unstubAllGlobals();
});

describe('startRunStream: ход работы (#1422)', () => {
  it('реплика перед вызовами: из пузыря — в ход работы, финал авторитетен (#1422)', async () => {
    const snapshots: { text: string; notes: number; tools: number }[] = [];
    const unsubscribe = useAssistantStore.subscribe((state) => {
      if (state.live) {
        snapshots.push({
          text: state.live.text,
          notes: state.live.notes.length,
          tools: state.live.tools.length,
        });
      }
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sse([
          frame(1, 'run.started', { messageId: MESSAGE_ID, model: null }),
          frame(2, 'message.delta', { text: 'Сейчас посмотрю.' }),
          frame(3, 'message.note', { step: 1, text: 'Сейчас посмотрю.' }),
          frame(4, 'tool.started', {
            toolCallId: MESSAGE_ID,
            toolId: 'tasks.list',
            title: 'Задачи: список',
            step: 1,
            args: { scope: 'mine' },
          }),
          frame(5, 'tool.finished', {
            toolCallId: MESSAGE_ID,
            toolId: 'tasks.list',
            status: 'done',
            resultPreview: 'Задачи: 2',
            durationMs: 12,
            errorCode: null,
            href: null,
            hrefLabel: null,
          }),
          frame(6, 'message.delta', { text: 'Две задачи.' }),
          frame(7, 'message.completed', {
            messageId: MESSAGE_ID,
            text: 'Две задачи.',
            reasoning: null,
            notes: [{ step: 1, text: 'Сейчас посмотрю.' }],
            workMs: 8200,
          }),
          frame(8, 'run.completed', { inputTokens: 1, outputTokens: 2 }),
        ]),
      ),
    );
    useAssistantStore.getState().startLive({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'Что просрочено?',
      userMessageId: null,
    });
    startRunStream(RUN_ID, SESSION_ID, () => undefined);

    await waitFor(() => expect(useAssistantStore.getState().live?.status).toBe('done'));
    unsubscribe();
    const live = useAssistantStore.getState().live!;
    expect(live.text).toBe('Две задачи.');
    expect(live.notes).toEqual([{ step: 1, text: 'Сейчас посмотрю.' }]);
    expect(live.workMs).toBe(8200);
    // Вызов помнит шаг и аргументы старта и после `tool.finished`.
    expect(live.tools[0]).toMatchObject({ step: 1, status: 'done', args: { scope: 'mine' } });
    // К началу вызова пузырь уже пуст: строка вызова не встаёт НАД текстом,
    // который потом подменится ответом (исходный баг).
    const atToolStart = snapshots.find((snapshot) => snapshot.tools === 1);
    expect(atToolStart).toMatchObject({ text: '', notes: 1 });
    // Реплика и ответ в одном пузыре не склеиваются ни в один момент.
    expect(snapshots.some((snapshot) => snapshot.text.includes('посмотрю.Две'))).toBe(false);
  });
});
