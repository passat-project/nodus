// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type AssistantSession } from '@nodus/contracts';

import { EMPTY_DRAFT, useChatDrafts } from '../../../shared/chat/chat-drafts.js';
import { useAssistantStore } from '../model/assistant-store.js';
import { SESSION } from './assistant-body.fixture.js';

const h = vi.hoisted(() => ({
  sessions: vi.fn(),
  messages: vi.fn(),
  isRunActive: vi.fn(),
  sendMutate: vi.fn(),
  composerProps: { current: null as Record<string, unknown> | null },
}));

vi.mock('../api/assistant-api.js', () => ({
  useAssistantSessions: h.sessions,
  useAssistantMessages: h.messages,
  useCreateAssistantSession: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSendAssistantMessage: () => ({ mutate: h.sendMutate, isPending: false }),
  useCancelAssistantRun: () => ({ mutateAsync: vi.fn() }),
  useIsRunActive: h.isRunActive,
  isRunStreamActive: vi.fn(() => false),
  mergeLiveMessage: (items: unknown[]) => items,
  recoverAssistantRun: vi.fn(),
  stopRunStream: vi.fn(),
  clearPendingAttach: vi.fn(),
}));
vi.mock('../model/use-assistant-context.js', () => ({
  useAssistantContext: () => ({ moduleId: 'tasks', cardKind: null, cardId: null }),
}));
vi.mock('../../../shared/chat/chat-composer.js', () => ({
  ChatComposer: (props: Record<string, unknown>) => {
    h.composerProps.current = props;
    return (
      <div>
        <textarea data-testid="composer-input" />
        <button
          type="button"
          onClick={() =>
            (props.onSubmit as ((submit: { text: string }) => void) | undefined)?.({
              text: 'Текст',
            })
          }
        >
          Отправить
        </button>
      </div>
    );
  },
}));
vi.mock('./assistant-feed.js', () => ({
  AssistantGlyph: () => null,
  AssistantFeed: () => <div data-testid="assistant-feed" />,
}));
vi.mock('./assistant-action-batch.js', () => ({ AssistantActionBatchBar: () => null }));
vi.mock('./assistant-action-card.js', () => ({ AssistantActionCard: () => null }));
vi.mock('./assistant-batch-strip.js', () => ({ AssistantBatchStrip: () => null }));
vi.mock('./assistant-bypass-button.js', () => ({ AssistantBypassButton: () => null }));
vi.mock('./assistant-memory-picker.js', () => ({ AssistantMemoryPicker: () => null }));
vi.mock('./assistant-session-picker.js', () => ({ AssistantSessionPicker: () => null }));
vi.mock('./assistant-welcome.js', () => ({ AssistantWelcome: () => null }));

import { AssistantBody } from './assistant-body.js';

beforeEach(() => {
  vi.clearAllMocks();
  h.composerProps.current = null;
  const session: AssistantSession = SESSION;
  h.sessions.mockReturnValue({ data: { items: [session] }, isPending: false });
  h.messages.mockReturnValue({
    data: { items: [], nextCursor: null, compactions: [] },
    isPending: false,
  });
  h.isRunActive.mockReturnValue(false);
  useAssistantStore.setState({
    open: true,
    activeId: 's-1',
    live: null,
    pending: null,
    bypass: false,
  });
  useChatDrafts.setState({ drafts: {} });
  useAssistantStore.getState().startLive({
    runId: 'run-compacting',
    sessionId: 's-1',
    userText: '',
    userMessageId: null,
  });
  useAssistantStore.getState().patchLive({ compacting: true });
  useChatDrafts.setState({
    drafts: { assistant: { ...EMPTY_DRAFT, text: 'Мой черновик' } },
  });
});

afterEach(() => {
  cleanup();
  useAssistantStore.setState({ open: false, activeId: null, live: null });
  useChatDrafts.setState({ drafts: {} });
});

describe('AssistantBody: дневная граница и блокировка сжатия (#1489)', () => {
  it('первое открытие: сегодняшний последний диалог открывается', () => {
    useAssistantStore.setState({ activeId: null, live: null });
    const now = new Date().toISOString();
    h.sessions.mockReturnValue({
      data: { items: [{ ...SESSION, id: 's-3', lastMessageAt: now }] },
      isPending: false,
    });
    render(<AssistantBody />);
    expect(useAssistantStore.getState().activeId).toBe('s-3');
  });

  it('первое открытие: вчерашний диалог не открывается — остаётся «Новый диалог»', () => {
    useAssistantStore.setState({ activeId: null, live: null });
    const yesterday = {
      ...SESSION,
      createdAt: '2026-11-17T08:00:00.000Z',
      lastMessageAt: '2026-11-17T09:00:00.000Z',
    };
    h.sessions.mockReturnValue({ data: { items: [yesterday] }, isPending: false });
    render(<AssistantBody />);
    expect(useAssistantStore.getState().activeId).toBeNull();
  });

  it('в новый день открытая вчерашняя сессия сбрасывается на «Новый диалог»', () => {
    const yesterday = {
      ...SESSION,
      createdAt: '2026-11-17T08:00:00.000Z',
      lastMessageAt: '2026-11-17T09:00:00.000Z',
    };
    h.sessions.mockReturnValue({ data: { items: [yesterday] }, isPending: false });
    useAssistantStore.setState({ open: true, activeId: 's-1', live: null });
    render(<AssistantBody />);
    expect(useAssistantStore.getState().activeId).toBeNull();
  });

  it('во время сжатия поле заблокировано, «Стоп» скрыт, черновик не теряется', () => {
    render(<AssistantBody />);
    expect(h.composerProps.current?.disabledPlaceholder).toBe(
      ui.assistant.compactingComposerPlaceholder,
    );
    expect(h.composerProps.current?.running).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    expect(h.sendMutate).not.toHaveBeenCalled();
    expect(useChatDrafts.getState().drafts.assistant?.text).toBe('Мой черновик');
  });
});
