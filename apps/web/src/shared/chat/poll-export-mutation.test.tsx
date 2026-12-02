// @vitest-environment jsdom
import { ui } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiBlobMock, toastMock } = vi.hoisted(() => ({
  apiBlobMock: vi.fn<(path: string) => Promise<{ blob: Blob; fileName: string | null }>>(),
  toastMock: { error: vi.fn(), success: vi.fn() },
}));

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
  apiBlob: apiBlobMock,
  ApiError: class ApiError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  },
}));
vi.mock('sonner', () => ({ toast: toastMock }));

import { usePollExport } from './poll-mutations.js';

const CONV = '55555555-5555-4555-8555-555555555555';
const MESSAGE = '44444444-4444-4444-8444-444444444444';

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { wrapper };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('выгрузка опроса (#1121)', () => {
  it('файл сохраняется с именем из ответа', async () => {
    apiBlobMock.mockResolvedValue({ blob: new Blob(['xlsx']), fileName: 'Опрос.xlsx' });
    Object.defineProperty(URL, 'createObjectURL', {
      writable: true,
      value: vi.fn(() => 'blob:poll'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, value: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { wrapper } = setup();

    const { result } = renderHook(() => usePollExport(CONV), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ messageId: MESSAGE });
    });

    expect(apiBlobMock).toHaveBeenCalledWith(
      `/chat/conversations/${CONV}/messages/${MESSAGE}/poll/export.xlsx`,
    );
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('ошибка — сообщение', async () => {
    apiBlobMock.mockRejectedValue(new Error('forbidden'));
    const { wrapper } = setup();

    const { result } = renderHook(() => usePollExport(CONV), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync({ messageId: MESSAGE })).rejects.toThrow();
    });
    expect(toastMock.error).toHaveBeenCalledWith(ui.chat.poll.exportError);
  });
});
