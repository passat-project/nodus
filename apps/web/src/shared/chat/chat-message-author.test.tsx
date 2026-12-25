// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const insertSpy = vi.hoisted(() => vi.fn());
vi.mock('./composer-insert-registry.js', () => ({
  insertMentionIntoComposer: insertSpy,
}));

import { AuthorNameRow, MentionTargetProvider } from './chat-message-author.js';

/** Фабрика минимального сообщения для проверки строки автора (#1873). */
const makeMessage = (status: 'active' | 'deactivated'): ChatMessage =>
  ({
    id: 'msg-1',
    author: {
      id: '00000000-0000-4000-8000-000000000001',
      displayName: 'Иванов Иван Иванович',
      avatarUrl: null,
      status,
    },
  }) as unknown as ChatMessage;

afterEach(() => {
  cleanup();
  insertSpy.mockReset();
});

describe('AuthorNameRow / AuthorMentionButton (#1873)', () => {
  it('активный автор кликабелен и вставляет @упоминание, бейджа «Уволен» нет', () => {
    render(
      <MentionTargetProvider focusId="conv-1">
        <AuthorNameRow message={makeMessage('active')} />
      </MentionTargetProvider>,
    );
    const btn = screen.getByRole('button');
    fireEvent.click(btn);
    expect(insertSpy).toHaveBeenCalledWith('conv-1', {
      id: '00000000-0000-4000-8000-000000000001',
      label: 'Иванов Иван Иванович',
    });
    expect(screen.queryByText(ui.employees.statusDeactivated)).toBeNull();
  });

  it('уволенный автор отмечен бейджем «Уволен» и не вставляет @упоминание при клике', () => {
    render(
      <MentionTargetProvider focusId="conv-1">
        <AuthorNameRow message={makeMessage('deactivated')} />
      </MentionTargetProvider>,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(ui.employees.statusDeactivated)).toBeDefined();
    expect(insertSpy).not.toHaveBeenCalled();
  });
});
