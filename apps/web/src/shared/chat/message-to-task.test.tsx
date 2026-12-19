// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { tasksKeys } from '../api/tasks-keys.js';
import type { TaskCreatePrefill } from '../tasks/task-create-draft.js';
import { useTaskCreateStore } from '../tasks/task-create-store.js';
import { chatKeys } from './chat-keys.js';
import { useMessageToTask } from './conversation-actions.js';

const MESSAGE_ID = '60000000-0000-4000-8000-000000000001';
const CONVERSATION_ID = '60000000-0000-4000-8000-000000000002';
const TASK_ID = '70000000-0000-4000-8000-000000000001';
const PROJECT_ID = '70000000-0000-4000-8000-000000000002';

interface ConversationSeed {
  type: string;
  project: { id: string } | null;
  task?: { id: string; number: number; title: string } | null;
}

/** Вызов «Создать задачу»; кэш бесед — пустой, если тест не положил строку. */
async function open(text: string, conversation?: ConversationSeed): Promise<TaskCreatePrefill> {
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
  await act(async () => {
    await result.current({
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

afterEach(() => {
  useTaskCreateStore.getState().close();
  vi.unstubAllGlobals();
});

describe('useMessageToTask (#863): «Создать задачу» — всегда окно создания', () => {
  it('не создаёт задачу сразу: открывает окно с названием и описанием', async () => {
    const prefill = await open('Проверить узел\nподробности ниже');

    expect(prefill.title).toBe('Проверить узел');
    expect(prefill.sourceMessageId).toBe(MESSAGE_ID);
    expect(prefill.contextLabel).toBe(ui.taskCreate.contextFromMessage);
    expect(prefill.description).toBe(
      `${ui.chat.toTaskDescriptionHeader}\n\n> Проверить узел\n> подробности ниже`,
    );
    expect(prefill.source?.url).toBe(
      `${window.location.origin}/chat/${CONVERSATION_ID}?message=${MESSAGE_ID}`,
    );
  });

  it('сообщение без текста — название-заглушка, описание из шапки и ссылки', async () => {
    const prefill = await open('');

    expect(prefill.title).toBe(ui.chat.toTaskUntitled);
    expect(prefill.description).toBe(ui.chat.toTaskDescriptionHeader);
    expect(prefill.source?.url).toBe(
      `${window.location.origin}/chat/${CONVERSATION_ID}?message=${MESSAGE_ID}`,
    );
  });

  it('канал проекта — проект из строки беседы', async () => {
    const prefill = await open('Задача из канала', {
      type: 'project_channel',
      project: { id: PROJECT_ID },
    });

    expect(prefill.projectId).toBe(PROJECT_ID);
    expect(prefill.source?.url).toContain(
      `${window.location.origin}/chat/${CONVERSATION_ID}?message=${MESSAGE_ID}`,
    );
  });

  it('чат задачи — проект берётся из детали задачи (кэш), если в строке его нет', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(tasksKeys.detail(TASK_ID), { project: { id: PROJECT_ID } });
    // Кэш задачи живёт в том же клиенте, что и список бесед: собираем wrapper
    // руками, чтобы проверить именно кэшевый путь без сети.
    const localWrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    queryClient.setQueryData(chatKeys.conversations(), {
      items: [
        {
          id: CONVERSATION_ID,
          type: 'task',
          project: null,
          task: { id: TASK_ID, number: 7, title: 'Задача' },
        },
      ],
      nextCursor: null,
    });
    const { result } = renderHook(() => useMessageToTask(), { wrapper: localWrapper });
    await act(async () => {
      await result.current({
        id: MESSAGE_ID,
        text: 'Из чата задачи',
        conversationId: CONVERSATION_ID,
        threadRootId: null,
      });
    });

    expect(useTaskCreateStore.getState().prefill?.projectId).toBe(PROJECT_ID);
  });

  it('чат задачи без кэша — проект запрашивается деталью задачи', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith(`/tasks/${TASK_ID}`)
        ? new Response(JSON.stringify({ id: TASK_ID, project: { id: PROJECT_ID } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const prefill = await open('Из чата задачи', {
      type: 'task',
      project: null,
      task: { id: TASK_ID, number: 7, title: 'Задача' },
    });

    expect(prefill.projectId).toBe(PROJECT_ID);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('очищает Markdown и экранирующие слэши для markdown-сообщения (#1699)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const localWrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    useTaskCreateStore.getState().close();
    const { result } = renderHook(() => useMessageToTask(), { wrapper: localWrapper });
    await act(async () => {
      await result.current({
        id: MESSAGE_ID,
        text: '**Срочно**: \\- 150 мм\n{c:red}Проверить{/c} 2\\*3',
        textFormat: 'markdown',
        conversationId: CONVERSATION_ID,
        threadRootId: null,
      });
    });

    const prefill = useTaskCreateStore.getState().prefill!;
    expect(prefill.title).toBe('Срочно: - 150 мм');
    expect(prefill.description).toBe(
      `${ui.chat.toTaskDescriptionHeader}\n\n> Срочно: - 150 мм\n> Проверить 2*3`,
    );
  });
});
