// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type AssistantCompaction, type AssistantMessage } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import type { AssistantLiveRun } from '../model/assistant-store.js';
import { AssistantFeed } from './assistant-feed.js';

vi.mock('../../../shared/ui/use-person-avatar-url.js', () => ({
  usePersonAvatarUrl: () => null,
}));
vi.mock('../../../shared/chat/favorites-api.js', () => ({
  useFavoriteIds: () => new Set<string>(),
  useNotesConversationId: () => null,
}));

/** Чип сжатия контекста (#1489): живой индикатор, шеврон и ошибка. */

const MESSAGE_ID = '30000000-0000-4000-8000-000000000001';

function message(role: AssistantMessage['role'], text: string): AssistantMessage {
  return {
    id: role === 'assistant' ? MESSAGE_ID : '30000000-0000-4000-8000-000000000002',
    role,
    text,
    reasoning: null,
    createdAt: '2026-12-13T09:00:00.000Z',
    runId: null,
    streaming: false,
    errorCode: null,
    toolCalls: [],
    notes: [],
    workMs: null,
    actions: [],
    actionBatch: null,
  };
}

function live(overrides: Partial<AssistantLiveRun> = {}): AssistantLiveRun {
  return {
    runId: '20000000-0000-4000-8000-000000000001',
    sessionId: 's-1',
    messageId: MESSAGE_ID,
    userText: '',
    userMessageId: null,
    startedAt: Date.now(),
    text: 'Готовый ответ',
    reasoning: '',
    notes: [],
    workMs: 1200,
    tools: [],
    actions: [],
    status: 'running',
    compacting: false,
    compactionAfterMessageId: null,
    compaction: null,
    compactionError: null,
    errorCode: null,
    errorMessage: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    ...overrides,
  };
}

const compaction: AssistantCompaction = {
  id: '40000000-0000-4000-8000-000000000001',
  seq: 1,
  afterMessageId: MESSAGE_ID,
  digest: '### Вопросы и темы сотрудника\n- Задачи на сегодня',
  tokensBefore: 104_000,
  tokensAfter: 15_000,
  createdAt: '2026-12-13T09:01:00.000Z',
};

beforeEach(() => {
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test-token',
    user: {
      id: '50000000-0000-4000-8000-000000000001',
      email: 'me@nodus.by',
      displayName: 'Мария',
      permissions: [],
      modules: [],
    } as never,
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null, accessToken: null, status: 'unknown' });
});

describe('AssistantFeed: чип сжатия контекста (#1489)', () => {
  it('постоянный чип стоит после afterMessageId и раскрывает саммари', () => {
    render(
      <AssistantFeed
        messages={[message('user', 'Вопрос'), message('assistant', 'Ответ')]}
        compactions={[compaction]}
        live={null}
        activeSessionId="s-1"
        onRetry={vi.fn()}
      />,
    );
    const chip = document.querySelector(`[data-assistant-compaction="${compaction.id}"]`);
    expect(chip).toBeTruthy();
    expect(screen.getByRole('button', { name: /Контекст сжат/ })).toBeTruthy();
    expect(screen.queryByText(/Задачи на сегодня/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Контекст сжат/ }));

    expect(screen.getByText(/Задачи на сегодня/)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Контекст сжат/ }).getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('во время сжатия показывает живой чип и не показывает точки «думает»', () => {
    render(
      <AssistantFeed
        messages={[]}
        live={live({ compacting: true, compactionAfterMessageId: MESSAGE_ID })}
        activeSessionId="s-1"
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.assistant.compactingChip)).toBeTruthy();
    expect(screen.queryByLabelText(ui.assistant.thinking)).toBeNull();
  });

  it('ошибку сжатия показывает приглушённой строкой', () => {
    render(
      <AssistantFeed
        messages={[]}
        live={live({ compactionError: ui.assistant.compactionFailed })}
        activeSessionId="s-1"
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.assistant.compactionFailed)).toBeTruthy();
  });
});
