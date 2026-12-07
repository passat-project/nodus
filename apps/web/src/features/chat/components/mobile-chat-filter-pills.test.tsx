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

    expect(screen.getByText(ui.mobile.chat.all)).toBeTruthy();
    expect(screen.getByText(ui.mobile.chat.work)).toBeTruthy();
    expect(screen.getByText('6')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.mobile.chat.work) }));
    expect(onTabChange).toHaveBeenCalledWith('tasks');
  });

  it('смена вида не открывает отдельный поиск', () => {
    render(
      <MobileChatFilterPills
        tab="tasks"
        chatsUnread={0}
        entitiesUnread={0}
        onTabChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe(ui.mobile.chat.work);
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
