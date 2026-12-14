// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, ui, type ChatUnreadSummary } from '@nodus/contracts';

import { MobileChatFilterPills } from './mobile-chat-filter-pills.js';

describe('MobileChatFilterPills', () => {
  afterEach(() => {
    cleanup();
  });

  it('отображает 2 вкладки мессенджера с бейджами и переключает их по нажатию', () => {
    const onTabChange = vi.fn();
    const unread: ChatUnreadSummary = {
      chats: { urgent: 0, important: 4, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 3, quiet: 0 },
      total: { urgent: 0, important: 4, normal: 3, quiet: 0 },
    };
    render(<MobileChatFilterPills tab="chats" unread={unread} onTabChange={onTabChange} />);

    expect(screen.getByText(ui.mobile.chat.all)).toBeTruthy();
    expect(screen.getByText(ui.mobile.chat.projects)).toBeTruthy();
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.mobile.chat.projects) }));
    expect(onTabChange).toHaveBeenCalledWith('projects');
  });

  it('смена вида не открывает отдельный поиск', () => {
    const empty: ChatUnreadSummary = {
      chats: EMPTY_UNREAD_BUCKETS,
      projects: EMPTY_UNREAD_BUCKETS,
      total: EMPTY_UNREAD_BUCKETS,
    };
    render(<MobileChatFilterPills tab="projects" unread={empty} onTabChange={vi.fn()} />);
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe(ui.mobile.chat.projects);
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
