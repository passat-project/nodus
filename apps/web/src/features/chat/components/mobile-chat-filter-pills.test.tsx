// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { MobileChatFilterPills } from './mobile-chat-filter-pills.js';

describe('MobileChatFilterPills', () => {
  afterEach(() => {
    cleanup();
  });

  it('отображает вкладки мессенджера с бейджами и переключает их по нажатию', () => {
    const onTabChange = vi.fn();
    render(
      <MobileChatFilterPills
        tab="chats"
        chatsUnread={4}
        entitiesUnread={2}
        onTabChange={onTabChange}
      />,
    );

    expect(screen.getByText(ui.chat.tabChats)).toBeTruthy();
    expect(screen.getByText(ui.chat.tabTaskChats)).toBeTruthy();
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.chat.tabTaskChats) }));
    expect(onTabChange).toHaveBeenCalledWith('tasks');
  });

  it('рендерит полноценную строку поиска под вкладками и очищает ввод кнопкой сброса', () => {
    const onQueryChange = vi.fn();
    const { rerender } = render(
      <MobileChatFilterPills
        tab="chats"
        chatsUnread={0}
        entitiesUnread={0}
        onTabChange={vi.fn()}
        query=""
        onQueryChange={onQueryChange}
      />,
    );

    const input = screen.getByPlaceholderText(ui.common.search);
    fireEvent.change(input, { target: { value: 'Анна' } });
    expect(onQueryChange).toHaveBeenCalledWith('Анна');

    rerender(
      <MobileChatFilterPills
        tab="chats"
        chatsUnread={0}
        entitiesUnread={0}
        onTabChange={vi.fn()}
        query="Анна"
        onQueryChange={onQueryChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    expect(onQueryChange).toHaveBeenCalledWith('');
  });
});
