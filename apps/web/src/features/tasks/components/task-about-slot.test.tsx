// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail } from '@nodus/contracts';

vi.mock('./task-about-drawer.js', () => ({
  TaskAboutDrawer: () => <div data-testid="about-drawer" />,
}));
vi.mock('../../../shared/chat/chat-search-panel.js', () => ({
  ChatSearchPanel: ({ active }: { active: boolean }) => (
    <div data-testid="search-panel" data-active={String(active)}>
      <input aria-label="search-input" />
    </div>
  ),
}));

import { TaskAboutSlot } from './task-about-slot.js';

afterEach(cleanup);

const task = { id: 'task-1' } as unknown as TaskDetail;

describe('TaskAboutSlot — закрытие поиска по Escape (#1964)', () => {
  it('Escape вне поля ввода вызывает onSearchBack при overFiles=true и onClose при overFiles=false', () => {
    const onSearchBack = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <TaskAboutSlot
        open
        mounted
        animateWidth={false}
        width={360}
        task={task}
        conversationId="conv-1"
        view="search"
        overFiles
        onSearchBack={onSearchBack}
        onClose={onClose}
      />,
    );

    // Внутри поля ввода Escape не перехватывается слотом (его обрабатывает сам input).
    const input = document.querySelector('input')!;
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onSearchBack).not.toHaveBeenCalled();

    // Вне поля ввода при overFiles=true возвращается к «О задаче».
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onSearchBack).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    // При overFiles=false закрывает колонку полностью.
    rerender(
      <TaskAboutSlot
        open
        mounted
        animateWidth={false}
        width={360}
        task={task}
        conversationId="conv-1"
        view="search"
        overFiles={false}
        onSearchBack={onSearchBack}
        onClose={onClose}
      />,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
