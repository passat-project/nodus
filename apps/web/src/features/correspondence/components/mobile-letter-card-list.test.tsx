// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterListItem } from '@nodus/contracts';

import { MobileLetterCardList } from './mobile-letter-card-list.js';

function makeLetter(overrides: Partial<LetterListItem> = {}): LetterListItem {
  return {
    id: 'letter-1',
    regNumber: 'Вх-104/26',
    regDate: '2026-12-05',
    receivedAt: '2026-12-05T09:15:00.000Z',
    subject: 'Запрос исходных данных по разделу ОВ',
    source: 'mail',
    mailFromName: 'Минскпроект',
    mailFromAddress: 'info@minskproject.by',
    counterparty: { id: 'cp-1', name: 'УП Минскпроект' },
    stage: {
      id: 'st-1',
      name: 'На резолюции',
      color: 'warning',
      systemState: 'in_progress',
      outcome: null,
      order: 1,
    },
    confidential: false,
    viewed: true,
    requiresMyAction: true,
    hasUnreadChat: false,
    responseDeadline: null,
    attachmentCount: 2,
    ...overrides,
  } as unknown as LetterListItem;
}

describe('MobileLetterCardList', () => {
  afterEach(() => {
    cleanup();
  });

  it('рендерит карточки писем с номером, темой, корреспондентом, вложениями и открывает письмо', () => {
    const onOpenLetter = vi.fn();
    render(
      <MobileLetterCardList
        box="incoming"
        letters={[makeLetter()]}
        isLoading={false}
        onLoadMore={vi.fn()}
        onOpenLetter={onOpenLetter}
        emptyTitle="Ничего не найдено"
      />,
    );

    expect(screen.getByText('Вх-104/26')).toBeTruthy();
    expect(screen.getByText('Запрос исходных данных по разделу ОВ')).toBeTruthy();
    expect(screen.getByText('УП Минскпроект')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button'));
    expect(onOpenLetter).toHaveBeenCalledWith('letter-1');
  });

  it('показывает пустое состояние при пустом списке', () => {
    render(
      <MobileLetterCardList
        box="new"
        letters={[]}
        isLoading={false}
        onLoadMore={vi.fn()}
        onOpenLetter={vi.fn()}
        emptyTitle="Писем нет"
      />,
    );
    expect(screen.getByText('Писем нет')).toBeTruthy();
  });
});
