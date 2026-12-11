// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type AssistantMessage, type AssistantToolCall } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { AssistantFeed } from './assistant-feed.js';

vi.mock('../../../shared/ui/use-person-avatar-url.js', () => ({
  usePersonAvatarUrl: () => null,
}));
vi.mock('../../../shared/chat/favorites-api.js', () => ({
  useFavoriteIds: () => new Set<string>(),
  useNotesConversationId: () => null,
}));

/**
 * Лента и ход работы (#1422): у готового ответа в ленте вопрос, одна строка
 * хода и ответ; вживую реплика и вызовы идут над пузырём в порядке событий;
 * промежуточная реплика никогда не рисуется пузырём ответа.
 */

let messageSeq = 0;

function message(
  role: AssistantMessage['role'],
  overrides: Partial<AssistantMessage> = {},
): AssistantMessage {
  messageSeq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(messageSeq).padStart(12, '0')}`,
    role,
    text: '',
    reasoning: null,
    createdAt: '2026-11-17T09:00:00.000Z',
    runId: null,
    streaming: false,
    errorCode: null,
    toolCalls: [],
    notes: [],
    workMs: null,
    actions: [],
    actionBatch: null,
    ...overrides,
  };
}

function tool(overrides: Partial<AssistantToolCall> = {}): AssistantToolCall {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    toolId: 'tasks.list',
    title: 'Задачи: список',
    step: 1,
    status: 'done',
    args: null,
    resultPreview: null,
    durationMs: null,
    errorCode: null,
    href: null,
    hrefLabel: null,
    ...overrides,
  };
}

function renderFeed(messages: AssistantMessage[]) {
  return render(
    <AssistantFeed
      messages={messages}
      live={null}
      activeSessionId="s-1"
      onRetry={() => undefined}
    />,
  );
}

function runs(container: HTMLElement): Element[] {
  return Array.from(container.querySelectorAll('[data-slot="message-run"]'));
}

beforeEach(() => {
  messageSeq = 0;
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test-token',
    user: {
      id: '30000000-0000-4000-8000-000000000001',
      email: 'me@nodus.by',
      displayName: 'Мария Смирнова',
      permissions: [],
      modules: [],
    } as never,
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null, accessToken: null, status: 'unknown' });
});

describe('AssistantFeed: ход работы (#1422)', () => {
  it('готовый ответ: в ленте вопрос, одна строка хода работы и ответ (#1422)', () => {
    const { container } = renderFeed([
      message('user', { text: 'Что у меня просрочено?' }),
      message('assistant', {
        text: 'Просрочены две задачи.',
        reasoning: 'Нужен список задач.',
        notes: [{ step: 1, text: 'Сейчас посмотрю задачи.' }],
        toolCalls: [tool()],
        workMs: 8_200,
      }),
    ]);

    const fold = container.querySelector('[data-assistant-work-log]')!;
    expect(fold.textContent).toContain(ui.assistant.workLogTitle);
    expect(fold.textContent).toContain('1 действие');
    // Реплика — не пузырь и не ответ: до раскрытия её в ленте нет.
    expect(runs(container)).toHaveLength(2);
    expect(screen.queryByText('Сейчас посмотрю задачи.')).toBeNull();
    expect(screen.queryByText('Задачи: список')).toBeNull();

    fireEvent.click(fold);
    expect(screen.getByText('Сейчас посмотрю задачи.')).toBeTruthy();
    expect(screen.getByText('Задачи: список')).toBeTruthy();
    // Раскрытый ход пузырей не добавляет: ответ по-прежнему один.
    expect(runs(container)).toHaveLength(2);
  });

  it('ответ готовится: реплика и вызовы видны над пузырём в порядке событий (#1422)', () => {
    const { container } = renderFeed([
      message('assistant', {
        text: 'Просрочены две',
        streaming: true,
        notes: [{ step: 1, text: 'Сейчас посмотрю задачи.' }],
        toolCalls: [tool({ status: 'running' })],
      }),
    ]);

    expect(container.querySelector('[data-assistant-work-log]')).toBeNull();
    const text = container.textContent ?? '';
    const note = text.indexOf('Сейчас посмотрю задачи.');
    const call = text.indexOf('Задачи: список');
    const answer = text.indexOf('Просрочены две');
    expect(note).toBeGreaterThanOrEqual(0);
    expect(call).toBeGreaterThan(note);
    expect(answer).toBeGreaterThan(call);
  });

  it('реплика без текста ответа: ход работы есть, пустого пузыря нет (#1422)', () => {
    const { container } = renderFeed([
      message('assistant', {
        streaming: true,
        notes: [{ step: 1, text: 'Сейчас посмотрю задачи.' }],
      }),
    ]);
    expect(runs(container)).toHaveLength(0);
    expect(screen.getByText('Сейчас посмотрю задачи.')).toBeTruthy();
  });
});
