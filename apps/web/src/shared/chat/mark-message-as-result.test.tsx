// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api-client.js', () => ({
  api: vi.fn(async () => ({ id: 'res-1' })),
}));

import { api } from '../api-client.js';
import { useMarkMessageAsResult } from './conversation-actions.js';

const TASK_ID = '70000000-0000-4000-8000-000000000001';
const MESSAGE_ID = '60000000-0000-4000-8000-000000000001';

afterEach(() => {
  vi.clearAllMocks();
});

describe('useMarkMessageAsResult (#1699, #1848, #2090)', () => {
  it('сохраняет текст сообщения в result.text вместе со ссылкой messageIds', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useMarkMessageAsResult(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        taskId: TASK_ID,
        message: {
          id: MESSAGE_ID,
          text: '  **Итог**\n\\- 150 мм\n{c:green}Готово{/c}  ',
          textFormat: 'markdown',
        },
      });
    });
    expect(vi.mocked(api)).toHaveBeenLastCalledWith(`/tasks/${TASK_ID}/results`, {
      method: 'POST',
      body: {
        text: '**Итог**\n\\- 150 мм\n{c:green}Готово{/c}',
        messageIds: [MESSAGE_ID],
      },
    });
  });

  it('ограничивает длину текста 5000 символами и допускает сообщение без текста (только файлы)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useMarkMessageAsResult(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        taskId: TASK_ID,
        message: { id: MESSAGE_ID, text: 'а'.repeat(5100) },
      });
    });
    expect(vi.mocked(api)).toHaveBeenLastCalledWith(`/tasks/${TASK_ID}/results`, {
      method: 'POST',
      body: { text: 'а'.repeat(5000), messageIds: [MESSAGE_ID] },
    });

    await act(async () => {
      await result.current.mutateAsync({
        taskId: TASK_ID,
        message: { id: MESSAGE_ID, text: '   ' },
      });
    });
    expect(vi.mocked(api)).toHaveBeenLastCalledWith(`/tasks/${TASK_ID}/results`, {
      method: 'POST',
      body: { text: '', messageIds: [MESSAGE_ID] },
    });
  });
});
