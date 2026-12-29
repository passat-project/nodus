// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { useForwardMessages } from './forward-mutation.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE_ID = '22222222-2222-4222-8222-222222222222';

/** Создаёт обёртку провайдера TanStack Query для тестирования хука пересылки. */
const makeWrapper = (client: QueryClient) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };

/** Формирует JSON-ответ ошибки API для мока fetch. */
const errRes = (code: ErrorCode, status: number) =>
  new Response(JSON.stringify({ code, message: 'Server error', traceId: 'tr-1' }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('useForwardMessages — отображение доменных ошибок пересылки (#2006)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('показывает русскую причину из errorMessages при запрете пересылки и общий тост при 500', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(errRes(ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN, 403))
        .mockResolvedValueOnce(errRes(ErrorCode.CHAT_POLL_FORWARD_FORBIDDEN, 400))
        .mockResolvedValueOnce(errRes(ErrorCode.INTERNAL_ERROR, 500)),
    );

    const { result } = renderHook(() => useForwardMessages(), { wrapper: makeWrapper(client) });
    const run = () =>
      act(async () => {
        await result.current
          .mutateAsync({
            targetId: CONV_ID,
            body: { sourceConversationId: SOURCE_ID, messageIds: ['s1'], threadRootId: null },
          })
          .catch(() => undefined);
      });

    await run();
    expect(toastSpy).toHaveBeenLastCalledWith(
      errorMessages[ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN],
    );

    await run();
    expect(toastSpy).toHaveBeenLastCalledWith(errorMessages[ErrorCode.CHAT_POLL_FORWARD_FORBIDDEN]);

    await run();
    expect(toastSpy).toHaveBeenLastCalledWith(ui.common.sendError);
  });
});
