// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mutateSpy = vi.fn();

vi.mock('./forward-mutation.js', () => ({
  useForwardMessages: () => ({ mutate: mutateSpy, isPending: false }),
}));

import * as typingEmitter from '../socket/typing-emitter.js';
import { EMPTY_DRAFT } from './chat-drafts.js';
import { useComposerSubmit } from './use-composer-submit.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const SOURCE = '00000000-0000-4000-8000-0000000000c2';
const ROOT = '00000000-0000-4000-8000-0000000000r1';

describe('useComposerSubmit: немедленное прочтение при пересылке (#1880)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mutateSpy.mockReset();
  });

  it('отправка пересылки без комментария триггерит notifyLocalReadActivity для целевой беседы/треда', () => {
    const notifySpy = vi.spyOn(typingEmitter, 'notifyLocalReadActivity');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(
      () =>
        useComposerSubmit({
          focusId: `conversation:${CONV}`,
          draft: EMPTY_DRAFT,
          draftMentions: [],
          pending: {
            scopeKey: `conversation:${CONV}`,
            conversationId: CONV,
            sourceConversationId: SOURCE,
            messageIds: ['m-1'],
            fromLabel: 'Иван',
            threadRootId: ROOT,
          },
          onSubmit: vi.fn(),
          richText: false,
          requestScrollEnd: vi.fn(),
        }),
      { wrapper },
    );

    act(() => {
      result.current.submit();
    });

    expect(notifySpy).toHaveBeenCalledWith(CONV, ROOT);
    expect(mutateSpy).toHaveBeenCalledTimes(1);
  });
});
