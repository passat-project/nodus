// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import type { TaskCreatePrefill } from '../tasks/task-create-draft.js';
import { useTaskCreateStore } from '../tasks/task-create-store.js';
import { chatKeys } from './chat-keys.js';
import { useMessageToTask } from './conversation-actions.js';

const MESSAGE_ID = '60000000-0000-4000-8000-000000000001';
const CONVERSATION_ID = '60000000-0000-4000-8000-000000000002';

/** Вызов «Создать задачу»; кэш бесед — пустой, если тест не положил строку. */
function open(
  text: string,
  conversation?: { type: string; project: { id: string } | null },
): TaskCreatePrefill {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (conversation) {
    queryClient.setQueryData(chatKeys.conversations(), {
      items: [{ id: CONVERSATION_ID, ...conversation }],
      nextCursor: null,
    });
  }
  const localWrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  useTaskCreateStore.getState().close();
  const { result } = renderHook(() => useMessageToTask(), { wrapper: localWrapper });
  act(() => {
    result.current({
      id: MESSAGE_ID,
      text,
      conversationId: CONVERSATION_ID,
      threadRootId: null,
    });
  });
  const prefill = useTaskCreateStore.getState().prefill;
  expect(prefill).not.toBeNull();
  return prefill!;
}

afterEach(() => useTaskCreateStore.getState().close());

describe('useMessageToTask (#863): «Создать задачу» — всегда окно создания', () => {
  it('не создаёт задачу сразу: открывает окно с названием и описанием', () => {
    const prefill = open('Проверить узел\nподробности ниже');

    expect(prefill.title).toBe('Проверить узел');
    expect(prefill.sourceMessageId).toBe(MESSAGE_ID);
    expect(prefill.contextLabel).toBe(ui.taskCreate.contextFromMessage);
    expect(prefill.description).toBe(
      `${ui.chat.toTaskDescriptionHeader}\n\n` +
        `> Проверить узел\n> подробности ниже\n\n` +
        `${ui.chat.toTaskSourceLink} ${window.location.origin}/chat/${CONVERSATION_ID}?message=${MESSAGE_ID}`,
    );
  });

  it('сообщение без текста — название-заглушка, описание из шапки и ссылки', () => {
    const prefill = open('');

    expect(prefill.title).toBe(ui.chat.toTaskUntitled);
    expect(prefill.description).toBe(
      `${ui.chat.toTaskDescriptionHeader}\n\n` +
        `${ui.chat.toTaskSourceLink} ${window.location.origin}/chat/${CONVERSATION_ID}?message=${MESSAGE_ID}`,
    );
  });

  it('беседа с проектом — проект подставляется, ссылка несёт вкладку по типу', () => {
    const prefill = open('Задача из канала', {
      type: 'task',
      project: { id: '70000000-0000-4000-8000-000000000001' },
    });

    expect(prefill.projectId).toBe('70000000-0000-4000-8000-000000000001');
    expect(prefill.description).toContain(
      `${window.location.origin}/chat/${CONVERSATION_ID}?tab=tasks&message=${MESSAGE_ID}`,
    );
  });
});
