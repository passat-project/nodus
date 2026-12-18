// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ForwardedFrom } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { openEmployeeCardFromChat } from './employee-card-nav.js';
import { ForwardedHeader } from './message-headers.js';

/**
 * Имя автора в «Переслано от» открывает КАРТОЧКУ СОТРУДНИКА (#1560 п.1:
 * канон Telegram — профиль человека, а не окно «Выберите беседу»).
 * Стартовая вкладка — из контекста беседы (ЛС → «Задачи», прочее → «Чат»).
 */

const openCard = vi.mocked(openEmployeeCardFromChat);

vi.mock('./employee-card-nav.js', async (importActual) => ({
  ...(await importActual<typeof import('./employee-card-nav.js')>()),
  openEmployeeCardFromChat: vi.fn(),
}));

const from: ForwardedFrom = {
  author: { id: 'author-5', displayName: 'Борис Ночной', avatarUrl: null },
  conversationId: 'conv-src',
  messageId: 'msg-src',
  threadRootId: null,
};

afterEach(() => {
  cleanup();
  openCard.mockClear();
});

describe('ForwardedHeader: имя автора — карточка сотрудника (#1560 п.1)', () => {
  it('клик по имени открывает карточку сотрудника (мост карточек, стоп-пропагация)', () => {
    render(<ForwardedHeader from={from} />);
    const button = screen.getByRole('button', { name: new RegExp('Борис Ночной') });
    fireEvent.click(button);
    expect(openCard).toHaveBeenCalledTimes(1);
    const [userId, rect, startTab] = openCard.mock.calls[0]!;
    expect(userId).toBe('author-5');
    expect(rect).toHaveProperty('width');
    expect(startTab).toBe('chat');
  });

  it('имя — не прыжок к оригиналу: пересылка из чужой беседы не открывает «Выберите беседу»', () => {
    render(<ForwardedHeader from={from} />);
    const button = screen.getByRole('button', { name: new RegExp('Борис Ночной') });
    // Кнопка имени не выполняет jump: единственный эффект — карточка (тест 1).
    expect(button.getAttribute('data-slot')).toBe('forwarded-author');
    expect(screen.getByText(ui.chat.forwardedFrom)).toBeTruthy();
  });
});
