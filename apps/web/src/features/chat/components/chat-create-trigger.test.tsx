// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({ isMobile: true }));

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));

import { ChatCreateTrigger } from './chat-create-trigger.js';

/** Тесты триггера создания чата: на телефоне открывает Bottom Sheet, на десктопе — DropdownMenu (#1283). */
describe('ChatCreateTrigger', () => {
  beforeEach(() => {
    h.isMobile = true;
  });
  afterEach(cleanup);

  it('на мобильном открывает полноширинную шторку снизу и выбирает тип чата', () => {
    const onSelectKind = vi.fn();
    render(<ChatCreateTrigger onSelectKind={onSelectKind} />);

    fireEvent.click(screen.getByRole('button', { name: ui.chat.createChat }));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.createGroupChat }));
    expect(onSelectKind).toHaveBeenCalledWith('group');

    fireEvent.click(screen.getByRole('button', { name: ui.chat.createChat }));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.createChannel }));
    expect(onSelectKind).toHaveBeenCalledWith('project_channel');
  });

  it('в режиме fab рендерит плавающую кнопку создания и открывает шторку', () => {
    const onSelectKind = vi.fn();
    render(<ChatCreateTrigger variant="fab" onSelectKind={onSelectKind} />);

    const fab = screen.getByRole('button', { name: ui.chat.createChat });
    expect(fab.hasAttribute('data-mobile-fab')).toBe(true);
    fireEvent.click(fab);
    fireEvent.click(screen.getByRole('button', { name: ui.chat.createGroupChat }));
    expect(onSelectKind).toHaveBeenCalledWith('group');
  });

  it('на десктопе рендерит штатный DropdownMenu-триггер', () => {
    h.isMobile = false;
    render(<ChatCreateTrigger onSelectKind={vi.fn()} />);
    expect(screen.getByRole('button', { name: ui.chat.createChat })).toBeTruthy();
  });
});
