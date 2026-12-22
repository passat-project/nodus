// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import {
  ErrorCode,
  errorMessages,
  ui,
  type AssistantMessage,
  type AssistantSession,
} from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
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
  recover: vi.fn(),
  merge: vi.fn(),
  context: vi.fn(),
  createAsync: vi.fn(),
  sendMutate: vi.fn(),
  cancelAsync: vi.fn(),
  transcribeApi: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  composerProps: { current: null as Record<string, unknown> | null },
}));

vi.mock('sonner', () => ({ toast: { error: h.toastError, info: h.toastInfo } }));
vi.mock('../api/assistant-voice-api.js', () => ({
  transcribeAssistantVoice: h.transcribeApi,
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
  clearPendingAttach: vi.fn(),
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
  ChatComposer: (props: Record<string, unknown>) => {
    h.composerProps.current = props;
    return <div data-testid="composer" />;
  },
}));

import { AssistantBody } from './assistant-body.js';
import { useAssistantStore } from '../model/assistant-store.js';
import { useChatDrafts } from '../../../shared/chat/chat-drafts.js';

/** Голосовой ввод в теле ИИ-ассистента (#1300). */

const session: AssistantSession = SESSION;

function getTranscribe() {
  return h.composerProps.current?.voiceTranscribe as (
    file: File,
    durationMs: number,
    signal?: AbortSignal,
  ) => Promise<string | null>;
}

function makeFile(): File {
  return new File([new Uint8Array([1])], 'voice.webm', { type: 'audio/webm' });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.composerProps.current = null;
  h.sessions.mockReturnValue({ data: { items: [session] }, isPending: false });
  h.messages.mockReturnValue({ data: { items: [] as AssistantMessage[] }, isPending: false });
  h.create.mockReturnValue({ mutateAsync: h.createAsync, isPending: false });
  h.send.mockReturnValue({ mutate: h.sendMutate, isPending: false });
  h.cancel.mockReturnValue({ mutateAsync: h.cancelAsync });
  h.isRunActive.mockReturnValue(false);
  h.isStreamActive.mockReturnValue(false);
  h.merge.mockImplementation((items: AssistantMessage[]) => [...items]);
  h.context.mockReturnValue({ moduleId: 'tasks', cardKind: 'task', cardId: 'card-1' });
  useAssistantStore.setState({
    open: true,
    activeId: 's-1',
    live: null,
    pending: null,
    dragging: false,
    width: 420,
  });
  useChatDrafts.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  useAssistantStore.setState({ open: false, activeId: null, live: null, pending: null });
  useChatDrafts.setState({ drafts: {} });
});

describe('AssistantBody: голосовой ввод (#1300)', () => {
  it('возвращает распознанный текст; пустой ответ — тост «Речь не распознана»', async () => {
    render(<AssistantBody />);
    const transcribe = getTranscribe();
    const file = makeFile();

    h.transcribeApi.mockResolvedValueOnce('  Поставь задачу на завтра  ');
    await expect(transcribe(file, 1_000)).resolves.toBe('  Поставь задачу на завтра  ');

    h.transcribeApi.mockResolvedValueOnce('   ');
    await expect(transcribe(file, 1_000)).resolves.toBeNull();
    expect(h.toastInfo).toHaveBeenCalledWith(ui.assistant.voice.empty);
  });

  it('показывает профильные тосты ошибок, а отмену гасит молча', async () => {
    render(<AssistantBody />);
    const transcribe = getTranscribe();
    const file = makeFile();

    h.transcribeApi.mockRejectedValueOnce(
      new ApiError(ErrorCode.ASSISTANT_STT_UNAVAILABLE, 'Speech recognition is disabled', 503),
    );
    await expect(transcribe(file, 1_000)).resolves.toBeNull();
    expect(h.toastError).toHaveBeenCalledWith(errorMessages[ErrorCode.ASSISTANT_STT_UNAVAILABLE]);

    h.toastError.mockClear();
    h.transcribeApi.mockRejectedValueOnce(
      new ApiError(ErrorCode.INTERNAL_ERROR, 'Network error', 0),
    );
    await expect(transcribe(file, 1_000)).resolves.toBeNull();
    expect(h.toastError).toHaveBeenCalledWith(ui.chat.voiceTranscribeError);

    h.toastError.mockClear();
    h.transcribeApi.mockRejectedValueOnce(
      Object.assign(new Error('Aborted'), { name: 'AbortError' }),
    );
    const controller = new AbortController();
    controller.abort();
    await expect(transcribe(file, 1_000, controller.signal)).resolves.toBeNull();
    expect(h.toastError).not.toHaveBeenCalled();

    h.toastError.mockClear();
    h.transcribeApi.mockRejectedValueOnce(
      Object.assign(new Error('Aborted'), { name: 'AbortError' }),
    );
    await expect(transcribe(file, 1_000, new AbortController().signal)).resolves.toBeNull();
    expect(h.toastError).toHaveBeenCalledWith(ui.chat.voiceTranscribeError);
  });
});
