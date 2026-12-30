// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantMessageList, AssistantSession } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useAssistantStore } from '../model/assistant-store.js';
import {
  assistantKeys,
  mergeLiveMessage,
  stopRunStream,
  useAssistantMessages,
  useAssistantSessions,
  useCancelAssistantRun,
  useCreateAssistantSession,
  useRenameAssistantSession,
  useSendAssistantMessage,
} from './assistant-api.js';

/**
 * Слой данных ассистента (#893, #896): хуки запросов/мутаций и SSE-поток
 * прогона. Поток — сердце живого ответа: дельты, строки инструментов,
 * финал, восстановление по `Last-Event-ID` и «Стоп», который не превращает
 * остановленный прогон в ошибку.
 */

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const RUN_ID = '33333333-3333-4333-8333-333333333333';
const MESSAGE_ID = '44444444-4444-4444-8444-444444444444';

const session: AssistantSession = {
  id: SESSION_ID,
  title: 'Мои задачи',
  archived: false,
  createdAt: '2026-11-17T10:00:00.000Z',
  updatedAt: '2026-11-17T10:00:00.000Z',
  lastMessageAt: null,
  messageCount: 0,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** SSE-ответ из готовых кадров (`id/event/data` + пустая строка). */
function sse(frames: string[], status = 200): Response {
  const body = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

function frame(seq: number, type: string, data: Record<string, unknown>): string {
  return `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify({ seq, type, ...data })}\n\n`;
}

function client(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  useAssistantStore.setState({
    open: false,
    activeId: null,
    pending: null,
    live: null,
  });
});

afterEach(() => {
  stopRunStream();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useAssistantSessions / useAssistantMessages (#893)', () => {
  it('читает диалоги и историю, история без сессии не грузится', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/messages')) {
        return json({
          items: [],
          nextCursor: null,
          compactions: [],
        } satisfies AssistantMessageList);
      }
      return json({ items: [session], nextCursor: null });
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = client();

    const sessions = renderHook(() => useAssistantSessions(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(sessions.result.current.data?.items).toHaveLength(1));

    const idle = renderHook(() => useAssistantMessages(null), { wrapper: wrapper(queryClient) });
    expect(idle.result.current.fetchStatus).toBe('idle');
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/sessions/null/messages'),
      expect.anything(),
    );

    const history = renderHook(() => useAssistantMessages(SESSION_ID), {
      wrapper: wrapper(queryClient),
    });
    await waitFor(() => expect(history.result.current.data?.items).toEqual([]));
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/assistant/sessions/${SESSION_ID}/messages`,
      expect.anything(),
    );
  });
});

describe('мутации сессий (#893)', () => {
  it('создание ставит новый диалог первым в кэш', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ ...session, title: 'Новый диалог' })),
    );
    const queryClient = client();
    queryClient.setQueryData(assistantKeys.sessions(), {
      items: [{ ...session, id: 'старый' }],
      nextCursor: null,
    });
    const { result } = renderHook(() => useCreateAssistantSession(), {
      wrapper: wrapper(queryClient),
    });
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const cached = queryClient.getQueryData<{ items: AssistantSession[] }>(
      assistantKeys.sessions(),
    );
    expect(cached?.items[0]!.title).toBe('Новый диалог');
    expect(cached?.items).toHaveLength(2);
  });

  it('переименование/архивация отправляет только заданные поля', async () => {
    const fetchMock = vi.fn(async () => json(session));
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = client();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useRenameAssistantSession(), {
      wrapper: wrapper(queryClient),
    });

    act(() => result.current.mutate({ id: SESSION_ID, archived: true }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/assistant/sessions/${SESSION_ID}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ archived: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: assistantKeys.sessions() });
  });

  it('отмена прогона — POST на cancel и инвалидация списка сессий и сообщений (#2039, #2056)', async () => {
    const fetchMock = vi.fn(async () => json({}));
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = client();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    useAssistantStore.getState().startLive({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'вопрос',
      userMessageId: MESSAGE_ID,
    });
    const { result } = renderHook(() => useCancelAssistantRun(), { wrapper: wrapper(queryClient) });
    act(() => result.current.mutate(RUN_ID));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/assistant/runs/${RUN_ID}/cancel`);
    expect(init.method).toBe('POST');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: assistantKeys.sessions() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: assistantKeys.messages(SESSION_ID) });
  });

  it('отмена уже завершённого прогона (409 ASSISTANT_RUN_ALREADY_FINISHED) снимает live-буфер и перечитывает историю (#2056)', async () => {
    const fetchMock = vi.fn(async () =>
      json({ code: 'ASSISTANT_RUN_ALREADY_FINISHED', message: 'Прогон уже завершён' }, 409),
    );
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = client();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    useAssistantStore.getState().startLive({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'вопрос',
      userMessageId: MESSAGE_ID,
    });
    useAssistantStore.getState().finishLive('cancelled', undefined, RUN_ID);
    const { result } = renderHook(() => useCancelAssistantRun(), { wrapper: wrapper(queryClient) });
    act(() => result.current.mutate(RUN_ID));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(useAssistantStore.getState().live).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: assistantKeys.sessions() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: assistantKeys.messages(SESSION_ID) });
  });
});

describe('useSendAssistantMessage: вопрос без фантомных пузырей (I4, #893)', () => {
  it('кэш не мигает временной строкой: вопрос встаёт из живого буфера с серверным id', async () => {
    let resolvePost!: (response: Response) => void;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/stream')) {
        return sse([frame(1, 'run.completed', { inputTokens: 1, outputTokens: 2 })]);
      }
      return new Promise<Response>((resolve) => {
        resolvePost = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = client();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    useAssistantStore.setState({ activeId: SESSION_ID });
    queryClient.setQueryData(assistantKeys.messages(SESSION_ID), {
      items: [],
      nextCursor: null,
    });
    const { result } = renderHook(() => useSendAssistantMessage(), {
      wrapper: wrapper(queryClient),
    });

    act(() => result.current.mutate({ sessionId: SESSION_ID, text: 'Какие задачи?' }));

    // Пока POST в полёте, кэш истории НЕ трогаем: временная строка с
    // клиентским id давала наблюдаемое мерцание окна (18.11.2026).
    const before = queryClient.getQueryData<AssistantMessageList>(
      assistantKeys.messages(SESSION_ID),
    );
    expect(before?.items).toHaveLength(0);
    // onMutate сначала отменяет in-flight запросы истории — ждём старта POST.
    await waitFor(() => expect(typeof resolvePost).toBe('function'));

    resolvePost(json({ runId: RUN_ID, messageId: MESSAGE_ID }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    // Список сессий инвалидируется сразу после POST /messages, не дожидаясь конца SSE (#2039).
    expect(invalidate).toHaveBeenCalledWith({ queryKey: assistantKeys.sessions() });
    expect(useAssistantStore.getState().live).toMatchObject({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      userText: 'Какие задачи?',
      userMessageId: MESSAGE_ID,
    });
    // Пузырь вопроса рисуется живым буфером сразу с СЕРВЕРНЫМ id: при
    // рефетче истории id не меняется и React не перемонтирует пузырь.
    const merged = mergeLiveMessage([], useAssistantStore.getState().live, SESSION_ID);
    expect(merged.find((message) => message.role === 'user')?.id).toBe(MESSAGE_ID);
    await waitFor(() => expect(useAssistantStore.getState().live?.status).toBe('done'));
  });

  it('проактивно обновляет истекающий access-токен перед стартом длинного прогона (#1855)', async () => {
    const expSoon = Math.floor(Date.now() / 1000) + 60;
    const payload = btoa(JSON.stringify({ exp: expSoon }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const expiringJwt = `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
    const { useAuthStore } = await import('../../../shared/auth-store.js');
    const tryRefresh = vi.fn().mockResolvedValue(true);
    const prevAuth = useAuthStore.getState();
    useAuthStore.setState({ accessToken: expiringJwt, tryRefresh });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/stream')) {
        return sse([frame(1, 'run.completed', { inputTokens: 1, outputTokens: 2 })]);
      }
      return json({ runId: RUN_ID, messageId: MESSAGE_ID });
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = client();
    useAssistantStore.setState({ activeId: SESSION_ID });
    const { result } = renderHook(() => useSendAssistantMessage(), {
      wrapper: wrapper(queryClient),
    });

    try {
      act(() => result.current.mutate({ sessionId: SESSION_ID, text: 'Долгий вопрос' }));
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(tryRefresh).toHaveBeenCalledWith();
    } finally {
      useAuthStore.setState({ accessToken: prevAuth.accessToken, tryRefresh: prevAuth.tryRefresh });
    }
  });

  it('ошибка отправки откатывает ленту к снимку', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ code: 'INTERNAL_ERROR', message: 'Сбой' }, 500)),
    );
    const queryClient = client();
    const snapshot: AssistantMessageList = { items: [], nextCursor: null, compactions: [] };
    queryClient.setQueryData(assistantKeys.messages(SESSION_ID), snapshot);
    const { result } = renderHook(() => useSendAssistantMessage(), {
      wrapper: wrapper(queryClient),
    });
    act(() => result.current.mutate({ sessionId: SESSION_ID, text: 'Вопрос' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(
      queryClient.getQueryData<AssistantMessageList>(assistantKeys.messages(SESSION_ID)),
    ).toEqual(snapshot);
  });

  it('ошибка в новой сессии (кэша не было) не оставляет пустой кэш', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ code: 'VALIDATION_FAILED', message: 'Нет' }, 400)),
    );
    const queryClient = client();
    const { result } = renderHook(() => useSendAssistantMessage(), {
      wrapper: wrapper(queryClient),
    });
    act(() => result.current.mutate({ sessionId: SESSION_ID, text: 'Вопрос' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(
      queryClient.getQueryData<AssistantMessageList>(assistantKeys.messages(SESSION_ID)),
    ).toBeUndefined();
  });
});
