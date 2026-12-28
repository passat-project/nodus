// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mockMessages = vi.hoisted(() => ({
  items: [
    {
      id: 'm-1',
      text: '@[Иван Иванов](user:550e8400-e29b-41d4-a716-446655440000) проверь **чертёж**',
      author: { id: 'u-1', displayName: 'Петров Пётр Сергеевич' },
      attachments: [],
      deletedAt: null,
      kind: 'user',
    },
  ],
}));

vi.mock('../../chat/chat-queries.js', () => ({
  useConversationMessages: () => ({ data: mockMessages, isLoading: false }),
}));

import { ChatMessagePicker } from './chat-message-picker.js';

afterEach(cleanup);

describe('ChatMessagePicker: очистка rich-text разметки и упоминаний (#1968)', () => {
  it('показывает читаемый текст без @[Имя](user:uuid) в строке и aria-label чекбокса', () => {
    render(<ChatMessagePicker conversationId="conv-1" selected={[]} onToggle={vi.fn()} />);

    expect(screen.getByText('Иван Иванов проверь чертёж')).toBeTruthy();
    expect(screen.queryByText(/user:550e8400/)).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Иван Иванов проверь чертёж' })).toBeTruthy();
  });

  it('ищет по очищенному имени упомянутого и не находит по сырому UUID', () => {
    render(<ChatMessagePicker conversationId="conv-1" selected={[]} onToggle={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: ui.tasks.window.searchMessages });

    fireEvent.change(input, { target: { value: '550e8400' } });
    expect(screen.getByText(ui.tasks.window.messagesEmpty)).toBeTruthy();

    fireEvent.change(input, { target: { value: 'Иван Иванов' } });
    expect(screen.getByText('Иван Иванов проверь чертёж')).toBeTruthy();
  });
});
