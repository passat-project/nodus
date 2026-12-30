// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AssistantSession } from '@nodus/contracts';

import { useChatDrafts } from '../../../shared/chat/chat-drafts.js';
import { resetSessionState } from '../../../shared/session-reset.js';
import { useAssistantStore } from '../model/assistant-store.js';
import { SESSION } from './assistant-body.fixture.js';

const h = vi.hoisted(() => ({
  sessions: vi.fn(),
  messages: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
  cancel: vi.fn(),
  isRunActive: vi.fn(),
  isStreamActive: vi.fn(),
  stopStream: vi.fn(),
  clearPendingAttach: vi.fn(),
  recover: vi.fn(),
  merge: vi.fn(),
  context: vi.fn(),
  createAsync: vi.fn(),
  sendMutate: vi.fn(),
  cancelAsync: vi.fn(),
}));

vi.mock('../api/assistant-api.js', () => ({
  useAssistantSessions: h.sessions,
  useAssistantMessages: h.messages,
  useCreateAssistantSession: h.create,
  useSendAssistantMessage: h.send,
  useCancelAssistantRun: h.cancel,
  useIsRunActive: h.isRunActive,
  isRunStreamActive: h.isStreamActive,
  mergeLiveMessage: h.merge,
  recoverAssistantRun: h.recover,
  stopRunStream: h.stopStream,
  clearPendingAttach: h.clearPendingAttach,
}));

vi.mock('../model/use-assistant-context.js', () => ({
  useAssistantContext: h.context,
}));

vi.mock('./assistant-feed.js', () => ({
  AssistantGlyph: () => <span data-testid="assistant-glyph" />,
  AssistantFeed: () => <div data-testid="assistant-feed" />,
}));

vi.mock('./assistant-memory-picker.js', () => ({
  AssistantMemoryPicker: () => <button type="button">блокнот</button>,
}));

vi.mock('./assistant-session-picker.js', () => ({
  AssistantSessionPicker: () => <button type="button">выбрать диалог</button>,
}));

vi.mock('./assistant-welcome.js', () => ({
  AssistantWelcome: () => <div data-testid="assistant-welcome" />,
}));

vi.mock('../../../shared/chat/chat-composer.js', () => ({
  ChatComposer: (props: { onSubmit: (submit: { text: string }) => void }) => (
    <div data-testid="composer">
      <textarea data-testid="composer-input" />
      <button
        type="button"
        onClick={() => {
          const input = document.querySelector(
            '[data-testid="composer-input"]',
          ) as HTMLTextAreaElement | null;
          props.onSubmit({ text: input?.value ?? '' });
        }}
      >
        отправить
      </button>
    </div>
  ),
}));

import { AssistantBody } from './assistant-body.js';

function setSessions(items: AssistantSession[]) {
  h.sessions.mockReturnValue({ data: { items }, isLoading: false, isError: false });
}

async function submitText(text: string) {
  const input = screen.getByTestId('composer-input') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'отправить' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  useAssistantStore.setState({ open: true, activeId: 's-1', pending: null, live: null });
  useChatDrafts.setState({ drafts: {} });
  setSessions([SESSION]);
  h.messages.mockReturnValue({ data: { items: [], compactions: [] }, isLoading: false });
  h.create.mockReturnValue({ mutateAsync: h.createAsync, isPending: false });
  h.send.mockReturnValue({ mutate: h.sendMutate, isPending: false });
  h.cancel.mockReturnValue({ mutateAsync: h.cancelAsync });
  h.isRunActive.mockReturnValue(false);
  h.isStreamActive.mockReturnValue(false);
  h.merge.mockImplementation((items: unknown[]) => items);
  h.context.mockReturnValue({ moduleId: null, cardKind: null, cardId: null });
});

afterEach(() => {
  cleanup();
});

describe('AssistantBody: защита эпохи сессии при отправке и создании диалога', () => {
  it('сброс сессии во время создания диалога не восстанавливает чужой черновик', async () => {
    let resolveCreate!: (value: { id: string }) => void;
    let rejectCreate!: (err: Error) => void;
    h.createAsync.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    useAssistantStore.setState({ activeId: null });
    setSessions([]);
    render(<AssistantBody />);

    await submitText('Вопрос старого пользователя');
    act(() => resetSessionState('user-old'));
    await act(async () => resolveCreate({ id: 's-stale' }));

    expect(useAssistantStore.getState().activeId).toBeNull();
    expect(h.sendMutate).not.toHaveBeenCalled();
    expect(useChatDrafts.getState().drafts['assistant:new']).toBeUndefined();

    h.createAsync.mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectCreate = reject;
      }),
    );
    act(() => useAssistantStore.setState({ open: true, activeId: null }));
    await submitText('Вопрос перед сбоем');
    act(() => resetSessionState('user-old'));
    await act(async () => {
      rejectCreate(new Error('network'));
    });

    expect(useChatDrafts.getState().drafts['assistant:new']).toBeUndefined();
  });

  it('сброс сессии до ошибки отправки сообщения не возвращает чужой черновик', async () => {
    let savedOnError: (() => void) | undefined;
    h.send.mockReturnValue({
      mutate: vi.fn((_input: unknown, options: { onError?: () => void }) => {
        savedOnError = options.onError;
      }),
      isPending: false,
    });
    useAssistantStore.setState({ open: true, activeId: 's-new-user' });
    setSessions([{ ...SESSION, id: 's-new-user' }]);
    render(<AssistantBody />);

    await submitText('Черновик до выхода');
    act(() => resetSessionState('user-2'));
    act(() => savedOnError?.());

    expect(useChatDrafts.getState().drafts['assistant:s-new-user']).toBeUndefined();
  });

  it('ручное переключение activeId во время создания сессии не перезаписывается', async () => {
    let resolveCreate!: (value: { id: string }) => void;
    h.createAsync.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    useAssistantStore.setState({ activeId: null });
    setSessions([SESSION]);
    render(<AssistantBody />);

    await submitText('Первый вопрос');
    act(() => useAssistantStore.getState().setActive('s-1'));
    await act(async () => resolveCreate({ id: 's-created' }));

    await waitFor(() => expect(h.sendMutate).toHaveBeenCalled());
    expect(useAssistantStore.getState().activeId).toBe('s-1');
  });

  it('упавшая отправка в существующей сессии возвращает текст в поле', async () => {
    h.send.mockReturnValue({
      mutate: vi.fn((_input: unknown, options: { onError?: () => void }) => {
        options.onError?.();
      }),
      isPending: false,
    });
    render(<AssistantBody />);

    await submitText('Верни меня');

    await waitFor(() =>
      expect(useChatDrafts.getState().drafts['assistant:s-1']?.text).toBe('Верни меня'),
    );
  });

  it('возврат на исходный диалог повторно подхватывает recoverAssistantRun', async () => {
    const streamingMsg = {
      id: 'msg-streaming',
      role: 'assistant',
      text: '',
      reasoning: null,
      createdAt: SESSION.createdAt,
      runId: 'run-streaming',
      streaming: true,
      errorCode: null,
      toolCalls: [],
      notes: [],
      workMs: null,
      actions: [],
      actionBatch: null,
    };
    h.messages.mockImplementation((sessionId: string | null) => ({
      data: { items: sessionId === 's-1' ? [streamingMsg] : [], compactions: [] },
      isPending: false,
      isLoading: false,
    }));
    setSessions([SESSION, { ...SESSION, id: 's-2', title: 'Другой диалог' }]);

    render(<AssistantBody />);

    await waitFor(() => expect(h.recover).toHaveBeenCalledTimes(1));
    expect(h.recover).toHaveBeenLastCalledWith('run-streaming', 's-1', 'msg-streaming');

    act(() => useAssistantStore.getState().setActive('s-2'));
    act(() => useAssistantStore.getState().setActive('s-1'));

    await waitFor(() => expect(h.recover).toHaveBeenCalledTimes(2));
    expect(h.recover).toHaveBeenLastCalledWith('run-streaming', 's-1', 'msg-streaming');
  });
});
