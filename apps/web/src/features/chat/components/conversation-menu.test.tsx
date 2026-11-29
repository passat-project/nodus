// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({ api: vi.fn(async () => ({})), toast: vi.fn() }));
vi.mock('../../../shared/api-client.js', () => ({ api: h.api }));
vi.mock('sonner', () => ({ toast: h.toast }));

import { ConversationMenu } from './conversation-menu.js';

afterEach(() => {
  cleanup();
  h.api.mockClear();
  h.toast.mockClear();
});

describe('ConversationMenu — «Скрыть» (#1092)', () => {
  it('после скрытия — подсказка, как вернуть, с отменой', async () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <ConversationMenu
          conversation={
            { id: 'c1', pinned: false, muted: false, snoozed: false } as ConversationListItem
          }
        >
          <div>беседа</div>
        </ConversationMenu>
      </QueryClientProvider>,
    );
    fireEvent.contextMenu(screen.getByText('беседа'));
    fireEvent.click(await screen.findByText(ui.chat.convMenuHide));

    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
    expect(h.api).toHaveBeenCalledWith('/chat/conversations/c1', {
      method: 'PATCH',
      body: { hidden: true },
    });
    const [text, options] = h.toast.mock.calls[0] as unknown as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(text).toBe(ui.chat.convHiddenToast);
    options.action.onClick();
    await vi.waitFor(() =>
      expect(h.api).toHaveBeenCalledWith('/chat/conversations/c1', {
        method: 'PATCH',
        body: { hidden: false },
      }),
    );
  });
});
