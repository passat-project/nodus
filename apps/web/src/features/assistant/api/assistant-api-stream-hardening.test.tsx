// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { resetSessionState } from '../../../shared/session-reset.js';
import { useAssistantStore } from '../model/assistant-store.js';
import {
  assistantKeys,
  attachAssistantRun,
  clearPendingAttach,
  isRunStreamActive,
  startRunStream,
  stopRunStream,
  useSendAssistantMessage,
} from './assistant-api.js';

/** Тесты устойчивости SSE-потока ассистента: лимит пустых реконнектов и сброс сессии. */

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const RUN_ID = '33333333-3333-4333-8333-333333333333';

function sse(frames: string[], status = 200): Response {
  const body = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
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

describe('startRunStream: лимиты реконнекта и смена сессии', () => {
  it('5 пустых переподключений подряд без новых событий завершают поток ошибкой', async () => {
    const fetchMock = vi.fn(async () => sse([]));
    vi.stubGlobal('fetch', fetchMock);
    useAssistantStore.getState().startLive({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'вопрос',
      userMessageId: null,
    });
    const onDone = vi.fn();
    startRunStream(RUN_ID, SESSION_ID, onDone);

    await waitFor(() => expect(useAssistantStore.getState().live?.status).toBe('error'), {
      timeout: 5000,
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(useAssistantStore.getState().live).toMatchObject({
      errorCode: 'internal',
      errorMessage: 'Поток ответа прерван',
    });
    expect(onDone).toHaveBeenCalledWith({ aborted: false });
  });

  it('сброс сессии во время потока не переводит новый прогон в ошибку', async () => {
    let rejectFetch!: (reason?: unknown) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((_resolve, reject) => {
            rejectFetch = reject;
          }),
      ),
    );
    useAssistantStore.getState().startLive({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'вопрос',
      userMessageId: null,
    });
    const onDone = vi.fn();
    startRunStream(RUN_ID, SESSION_ID, onDone);
    await waitFor(() => expect(rejectFetch).toBeTypeOf('function'));

    resetSessionState('user-1');
    useAssistantStore.getState().startLive({
      runId: '99999999-9999-4999-8999-999999999999',
      sessionId: SESSION_ID,
      userText: 'новый вопрос',
      userMessageId: null,
    });
    rejectFetch(new Error('network error'));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ aborted: true }));
    expect(useAssistantStore.getState().live?.status).toBe('running');
    expect(useAssistantStore.getState().live?.runId).toBe('99999999-9999-4999-8999-999999999999');
  });
});

describe('attachAssistantRun и useSendAssistantMessage: защита от переключения диалога', () => {
  it('attachAssistantRun игнорирует подписку, если activeId не совпадает с sessionId', () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    useAssistantStore.setState({ activeId: '11111111-1111-4111-8111-111111111111' });

    attachAssistantRun(RUN_ID, SESSION_ID);

    expect(useAssistantStore.getState().live).toBeNull();
    expect(isRunStreamActive()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('attachAssistantRun запускает live и поток, если activeId совпадает с sessionId', () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    useAssistantStore.setState({ activeId: SESSION_ID });

    attachAssistantRun(RUN_ID, SESSION_ID);

    expect(useAssistantStore.getState().live).toMatchObject({
      runId: RUN_ID,
      sessionId: SESSION_ID,
    });
    expect(isRunStreamActive()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('useSendAssistantMessage.onSuccess при другом activeId инвалидирует кэш, но не запускает live и поток', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ runId: RUN_ID, messageId: 'msg-1' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    useAssistantStore.setState({ activeId: '11111111-1111-4111-8111-111111111111' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useSendAssistantMessage(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ sessionId: SESSION_ID, text: 'вопрос' });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: assistantKeys.messages(SESSION_ID) });
    expect(useAssistantStore.getState().live).toBeNull();
    expect(isRunStreamActive()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('useSendAssistantMessage.onSuccess НЕ запускает live и поток, если пользователь ушёл в «Новый диалог» (activeId === null)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/messages')) {
        return new Response(JSON.stringify({ runId: RUN_ID, messageId: 'msg-1' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal('fetch', fetchMock);
    useAssistantStore.setState({ activeId: null });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useSendAssistantMessage(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ sessionId: SESSION_ID, text: 'вопрос до сброса' });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: assistantKeys.messages(SESSION_ID) });
    expect(useAssistantStore.getState().live).toBeNull();
    expect(isRunStreamActive()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
