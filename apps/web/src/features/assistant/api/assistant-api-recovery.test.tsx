// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantMessageList } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useAssistantStore } from '../model/assistant-store.js';
import {
  assistantKeys,
  recoverAssistantRun,
  stopRunStream,
  useCancelAssistantRun,
} from './assistant-api.js';

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_SESSION_ID = '99999999-9999-4999-8999-999999999999';
const RUN_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_RUN_ID = '55555555-5555-4555-8555-555555555555';
const USER_MSG_ID = '44444444-4444-4444-8444-444444444444';
const ASST_MSG_ID = '66666666-6666-4666-8666-666666666666';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeWrapper(qc: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  useAssistantStore.setState({ open: true, activeId: SESSION_ID, pending: null, live: null });
});

afterEach(() => {
  stopRunStream();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Регрессионные тесты синхронизации кэша при отмене (409) и сохранении
 * пузыря вопроса при быстром восстановлении прогона (#2056).
 */
describe('assistant-api: отмена 409 без гонки и recoverAssistantRun (#2056)', () => {
  it('при 409 снимает streaming в кэше и очищает live только ПОСЛЕ завершения invalidateQueries', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({ code: 'ASSISTANT_RUN_ALREADY_FINISHED', message: 'Прогон уже завершён' }, 409),
      ),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData<AssistantMessageList>(assistantKeys.messages(SESSION_ID), {
      items: [
        {
          id: ASST_MSG_ID,
          role: 'assistant',
          text: '',
          reasoning: null,
          createdAt: '2026-12-30T10:00:00.000Z',
          runId: RUN_ID,
          streaming: true,
          errorCode: null,
          toolCalls: [],
          notes: [],
          workMs: null,
          actions: [],
          actionBatch: null,
        },
      ],
      nextCursor: null,
      compactions: [],
    });

    let finishInvalidate!: () => void;
    vi.spyOn(qc, 'invalidateQueries').mockImplementation((filters) => {
      const key = filters?.queryKey as readonly unknown[] | undefined;
      if (key && key[1] === 'messages') {
        return new Promise<void>((resolve) => {
          finishInvalidate = resolve;
        });
      }
      return Promise.resolve();
    });

    useAssistantStore.getState().startLive({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'вопрос',
      userMessageId: USER_MSG_ID,
    });
    useAssistantStore.getState().finishLive('cancelled', undefined, RUN_ID);

    const { result } = renderHook(() => useCancelAssistantRun(), { wrapper: makeWrapper(qc) });
    act(() => result.current.mutate(RUN_ID));

    await waitFor(() => expect(typeof finishInvalidate).toBe('function'));
    // Флаг streaming в кэше уже сброшен до очистки live, а сам live ещё держится до конца рефетча.
    const cached = qc.getQueryData<AssistantMessageList>(assistantKeys.messages(SESSION_ID));
    expect(cached?.items[0]?.streaming).toBe(false);
    expect(useAssistantStore.getState().live?.runId).toBe(RUN_ID);

    await act(async () => {
      finishInvalidate();
    });
    await waitFor(() => expect(useAssistantStore.getState().live).toBeNull());
  });

  it('отмена чужого runId не инвалидирует сообщения активной сессии', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({})),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    useAssistantStore.getState().startLive({
      runId: RUN_ID,
      sessionId: OTHER_SESSION_ID,
      userText: 'вопрос',
      userMessageId: USER_MSG_ID,
    });

    const { result } = renderHook(() => useCancelAssistantRun(), { wrapper: makeWrapper(qc) });
    act(() => result.current.mutate(OTHER_RUN_ID));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(invalidate).toHaveBeenCalledWith({ queryKey: assistantKeys.sessions() });
    expect(invalidate).not.toHaveBeenCalledWith({
      queryKey: assistantKeys.messages(OTHER_SESSION_ID),
    });
  });

  it('recoverAssistantRun сохраняет userText и userMessageId, если буфер принадлежит тому же прогону', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    useAssistantStore.getState().startLive({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'Мои задачи',
      userMessageId: USER_MSG_ID,
    });

    recoverAssistantRun(RUN_ID, SESSION_ID, null);

    expect(useAssistantStore.getState().live).toMatchObject({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'Мои задачи',
      userMessageId: USER_MSG_ID,
    });
  });
});
