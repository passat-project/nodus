// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ChatMessage } from '@nodus/contracts';

import { registerCardBridge } from '../lib/card-bridge.js';
import { EmployeeCardNavProvider, takeEmployeeCardTab } from './employee-card-nav.js';
import { MessageReactions } from './message-reactions.js';

/**
 * Список поставивших реакцию (#1792): строка человека в тултипе — кнопка,
 * открывающая карточку сотрудника тем же мостом, что аватар и @упоминание.
 * Стартовая вкладка — из контекста беседы (ЛС → «Задачи», группа → «Чат»).
 */

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

// Radix Popper (тултип) измеряет контент через ResizeObserver — в jsdom его нет.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub;

const reactionMessage = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'a1', displayName: 'Автор', avatarUrl: null },
  text: 'текст',
  replyToId: null,
  reply: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [
    {
      emoji: '👍',
      count: 2,
      mine: false,
      users: [
        { id: U1, displayName: 'Иван Петров', avatarUrl: null },
        { id: U2, displayName: 'Пётр Сидоров', avatarUrl: null, status: 'deactivated' },
      ],
    },
  ],
  attachments: [],
  editedAt: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-12-23T09:00:00Z',
  ...overrides,
});

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderReactions(
  options: { conversationType?: 'direct' | 'group'; onParentClick?: () => void } = {},
) {
  const node = (
    <div onClick={options.onParentClick}>
      <MessageReactions message={reactionMessage()} />
    </div>
  );
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {options.conversationType ? (
          <EmployeeCardNavProvider conversationType={options.conversationType}>
            {node}
          </EmployeeCardNavProvider>
        ) : (
          node
        )}
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

async function openTooltip(container: HTMLElement) {
  const chip = container.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
  fireEvent.pointerMove(chip, { pointerType: 'mouse' });
  return screen.findByRole('button', {
    name: `Иван Петров, ${ui.chat.openEmployeeCard}`,
  });
}

afterEach(() => {
  cleanup();
  takeEmployeeCardTab(U1);
  takeEmployeeCardTab(U2);
});

describe('MessageReactions — карточка сотрудника из списка поставивших (#1792)', () => {
  it('строка списка — кнопка с именем, действием и бейджем «Уволен»', async () => {
    const { container } = renderReactions();
    const row = await openTooltip(container);

    expect(row.getAttribute('type')).toBe('button');
    expect(row.getAttribute('data-slot')).toBe('reaction-user');
    expect(row.getAttribute('title')).toBe('Иван Петров');
    expect(row.textContent).toContain('Иван Петров');
    expect(row.className).toContain('cursor-pointer');
    expect(row.className).toContain('focus-visible:ring-1');
    expect(row.className).not.toContain('ring-2');

    const dismissed = screen.getByRole('button', {
      name: `Пётр Сидоров, ${ui.chat.openEmployeeCard}`,
    });
    expect(dismissed.textContent).toContain('Уволен');
  });

  it('клик в групповом чате открывает карточку на вкладке «Чат» и не всплывает', async () => {
    const opener = vi.fn();
    const close = registerCardBridge(opener);
    const onParentClick = vi.fn();
    const { container } = renderReactions({ conversationType: 'group', onParentClick });
    const row = await openTooltip(container);

    fireEvent.click(row);

    expect(onParentClick).not.toHaveBeenCalled();
    expect(opener).toHaveBeenCalledTimes(1);
    const [ref, rect] = opener.mock.calls[0]!;
    expect(ref).toEqual({ kind: 'employee', id: U1 });
    expect(rect).toMatchObject({
      x: expect.any(Number),
      y: expect.any(Number),
      width: expect.any(Number),
      height: expect.any(Number),
    });
    expect(takeEmployeeCardTab(U1)).toBe('chat');
    // Тултип закрывается сразу после выбора сотрудника и не висит поверх карточки (#1822).
    expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
    expect(
      screen.queryByRole('button', { name: `Иван Петров, ${ui.chat.openEmployeeCard}` }),
    ).toBeNull();
    close();
  });

  it('клик в личном чате открывает карточку на вкладке «Задачи»', async () => {
    const opener = vi.fn();
    const close = registerCardBridge(opener);
    const { container } = renderReactions({ conversationType: 'direct' });
    const row = await openTooltip(container);

    fireEvent.click(row);

    expect(opener).toHaveBeenCalledWith(
      { kind: 'employee', id: U1 },
      expect.objectContaining({ x: expect.any(Number) }),
    );
    expect(takeEmployeeCardTab(U1)).toBe('tasks');
    close();
  });

  it('уволенный сотрудник тоже открывает карточку', async () => {
    const opener = vi.fn();
    const close = registerCardBridge(opener);
    const { container } = renderReactions();
    await openTooltip(container);

    const row = screen.getByRole('button', {
      name: `Пётр Сидоров, ${ui.chat.openEmployeeCard}`,
    });
    fireEvent.click(row);

    expect(opener).toHaveBeenCalledWith(
      { kind: 'employee', id: U2 },
      expect.objectContaining({ x: expect.any(Number) }),
    );
    expect(takeEmployeeCardTab(U2)).toBe('chat');
    close();
  });

  it('реакция без users рендерит чип без тултипа и без ошибок', () => {
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <MessageReactions
            message={reactionMessage({
              reactions: [{ emoji: '🔥', count: 2, mine: false } as never],
            })}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(container.querySelector('button[aria-pressed]')).not.toBeNull();
    expect(container.querySelector('[data-slot="reaction-user"]')).toBeNull();
  });
});
