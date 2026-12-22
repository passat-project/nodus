// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantAction, AssistantMessage, AssistantMessageList } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  api: vi.fn(),
  attach: vi.fn(),
}));

vi.mock('../../../shared/api-client.js', () => ({
  api: h.api,
}));

vi.mock('./assistant-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./assistant-api.js')>();
  return {
    ...actual,
    attachAssistantRun: h.attach,
  };
});

import { assistantKeys } from './assistant-queries.js';
import { useExecuteAssistantAction } from './assistant-actions-api.js';
import { useAssistantStore } from '../model/assistant-store.js';

/**
 * Решения по карточкам действий (W8-23): историческая карточка или карточка
 * другой сессии не попадает в живой буфер текущего прогона, но обновляется
 * в кэше ленты.
 */

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const MSG_1 = '33333333-3333-4333-8333-333333333331';
const MSG_2 = '33333333-3333-4333-8333-333333333332';

function makeAction(overrides: Partial<AssistantAction> = {}): AssistantAction {
  return {
    id: 'action-1',
    messageId: MSG_1,
    toolId: 'tasks.create',
    title: 'Создать задачу',
    summary: 'Задача',
    fields: [],
    consequences: 'Появится в портале',
    undoable: true,
    automatic: false,
    state: 'proposed',
    resultPreview: null,
    href: null,
    hrefLabel: null,
    errorCode: null,
    createdAt: '2026-12-20T10:00:00.000Z',
    executedAt: null,
    undoneAt: null,
    ...overrides,
  };
}

function makeMessage(id: string, actions: AssistantAction[]): AssistantMessage {
  return {
    id,
    role: 'assistant',
    text: 'Ответ',
    reasoning: null,
    createdAt: '2026-12-20T10:00:00.000Z',
    runId: null,
    streaming: false,
    errorCode: null,
    toolCalls: [],
    notes: [],
    workMs: null,
    actions,
    actionBatch: null,
  };
}

function makeWrapper(queryClient: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useAssistantStore.setState({ open: true, activeId: SESSION_A, pending: null, live: null });
});

afterEach(() => {
  useAssistantStore.setState({ open: false, activeId: null, pending: null, live: null });
});

describe('assistant-actions-api: изоляция live.actions и обновление кэша (W8-23)', () => {
  it('карточка из сообщения #1 не попадает в live.actions сообщения #2, но обновляет кэш ленты', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const oldAction = makeAction({ id: 'action-old', messageId: MSG_1, state: 'proposed' });
    const updatedAction = makeAction({
      id: 'action-old',
      messageId: MSG_1,
      state: 'executed',
      resultPreview: 'Выполнено',
    });

    queryClient.setQueryData<AssistantMessageList>(assistantKeys.messages(SESSION_A), {
      items: [makeMessage(MSG_1, [oldAction])],
      nextCursor: null,
      compactions: [],
    });

    useAssistantStore.getState().startLive({
      runId: 'run-2',
      sessionId: SESSION_A,
      userText: 'Новый вопрос',
      userMessageId: null,
    });
    useAssistantStore.getState().patchLive({ messageId: MSG_2 }, 'run-2');

    h.api.mockResolvedValue({ action: updatedAction, continuationRunId: null });

    const { result } = renderHook(() => useExecuteAssistantAction(SESSION_A), {
      wrapper: makeWrapper(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync('action-old');
    });

    // В живом буфере сообщения #2 исторической карточки нет.
    expect(useAssistantStore.getState().live?.actions).toEqual([]);
    // В кэше истории сообщение #1 обновлено сразу.
    const cached = queryClient.getQueryData<AssistantMessageList>(
      assistantKeys.messages(SESSION_A),
    );
    expect(cached?.items[0]?.actions[0]).toMatchObject({
      id: 'action-old',
      state: 'executed',
      resultPreview: 'Выполнено',
    });
  });

  it('карточка из другой сессии B не попадает в live.actions сессии A', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const foreignAction = makeAction({ id: 'action-b', messageId: MSG_2, state: 'executed' });

    useAssistantStore.getState().startLive({
      runId: 'run-a',
      sessionId: SESSION_A,
      userText: 'Вопрос в A',
      userMessageId: null,
    });
    useAssistantStore.getState().patchLive({ messageId: MSG_2 }, 'run-a');

    h.api.mockResolvedValue({ action: foreignAction, continuationRunId: null });

    const { result } = renderHook(() => useExecuteAssistantAction(SESSION_B), {
      wrapper: makeWrapper(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync('action-b');
    });

    expect(useAssistantStore.getState().live?.actions).toEqual([]);
  });

  it('карточка текущего live-сообщения обновляется в live.actions и в кэше ленты', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const initialAction = makeAction({ id: 'action-live', messageId: MSG_2, state: 'proposed' });
    const liveAction = makeAction({
      id: 'action-live',
      messageId: MSG_2,
      state: 'executed',
      resultPreview: 'Готово',
    });

    queryClient.setQueryData<AssistantMessageList>(assistantKeys.messages(SESSION_A), {
      items: [makeMessage(MSG_2, [initialAction])],
      nextCursor: null,
      compactions: [],
    });

    useAssistantStore.getState().startLive({
      runId: 'run-live',
      sessionId: SESSION_A,
      userText: 'Вопрос',
      userMessageId: null,
    });
    useAssistantStore.getState().patchLive({ messageId: MSG_2 }, 'run-live');

    h.api.mockResolvedValue({ action: liveAction, continuationRunId: null });

    const { result } = renderHook(() => useExecuteAssistantAction(SESSION_A), {
      wrapper: makeWrapper(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync('action-live');
    });

    await waitFor(() => expect(useAssistantStore.getState().live?.actions).toHaveLength(1));
    expect(useAssistantStore.getState().live?.actions[0]).toMatchObject({
      id: 'action-live',
      state: 'executed',
    });
    const cached = queryClient.getQueryData<AssistantMessageList>(
      assistantKeys.messages(SESSION_A),
    );
    expect(cached?.items[0]?.actions[0]).toMatchObject({
      id: 'action-live',
      state: 'executed',
      resultPreview: 'Готово',
    });
  });
});
