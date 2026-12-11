// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type LetterDetail } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openCard: vi.fn(),
  useLetterDetail: vi.fn(),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => mocks.openCard,
}));
vi.mock('../api/letters-queries.js', () => ({
  useLetterDetail: (id: string) => mocks.useLetterDetail(id),
}));

import { LetterHoverPreview, LetterLinkPreview } from './letter-link-preview.js';

/** Тесты инлайн-ссылки и hover-сводки письма (#55, #1412). */

const LETTER_ID = '22222222-2222-4222-8222-222222222222';

/** Фикстура карточки письма для unit-тестов превью. */
function letterFixture(overrides: Partial<LetterDetail> = {}): LetterDetail {
  return {
    id: LETTER_ID,
    regNumber: 'Вх-118',
    subject: 'Согласование технических условий подключения',
    direction: 'incoming',
    type: {
      id: 'type-letter-1',
      code: 'incoming',
      category: 'letter',
      name: 'Входящее',
      icon: 'file-text',
      color: 'info',
    },
    stage: {
      id: 'stage-letter-1',
      name: 'На рассмотрении',
      order: 1,
      systemState: 'active',
      color: 'warning',
    },
    counterparty: {
      id: 'cp-1',
      name: 'ОАО «Проектный институт»',
    },
    ...overrides,
  } as LetterDetail;
}

/** Настройка возвращаемого значения хука `useLetterDetail`. */
function mockLetter(state: { data?: LetterDetail; isLoading?: boolean; isError?: boolean }): void {
  mocks.useLetterDetail.mockReturnValue({
    data: state.data,
    isLoading: state.isLoading ?? false,
    isError: state.isError ?? false,
  });
}

beforeEach(() => {
  mocks.openCard.mockReset();
  mocks.useLetterDetail.mockReset();
});

afterEach(cleanup);

describe('LetterLinkPreview (инлайн-ссылка и hover-сводка #55, #1412)', () => {
  it('рендерит активную инлайн-ссылку и открывает карточку письма по клику', () => {
    mockLetter({ data: letterFixture() });
    const parentClick = vi.fn();
    render(
      <div onClick={parentClick}>
        <LetterLinkPreview id={LETTER_ID} />
      </div>,
    );

    const link = screen.getByRole('link', { name: 'Согласование технических условий подключения' });
    expect(link.getAttribute('href')).toBe(`?cards=letter:${LETTER_ID}`);
    fireEvent.click(link);
    expect(mocks.openCard).toHaveBeenCalledWith({ kind: 'letter', id: LETTER_ID });
    expect(parentClick).not.toHaveBeenCalled();
  });

  it('в режиме passive рендерит span без вложенной ссылки', () => {
    mockLetter({ data: letterFixture() });
    const { container } = render(<LetterLinkPreview id={LETTER_ID} passive />);

    expect(container.querySelector('[data-slot="entity-inline-passive"]')).not.toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.textContent).toContain('Согласование технических условий подключения');
  });

  it('нет доступа или письмо удалено — нейтральная заглушка без утечки темы', () => {
    mockLetter({ isError: true });
    render(<LetterLinkPreview id={LETTER_ID} />);

    expect(screen.getByText(ui.letters.card.notFound)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('загрузка — инлайн-скелетон без текста', () => {
    mockLetter({ isLoading: true });
    const { container } = render(<LetterLinkPreview id={LETTER_ID} />);

    expect(container.textContent).toBe('');
    expect(container.querySelector('[data-slot="entity-inline-skeleton"]')).not.toBeNull();
  });

  it('LetterHoverPreview показывает тип, рег. номер, тему, стадию и контрагента', () => {
    render(<LetterHoverPreview letter={letterFixture()} />);

    expect(screen.getByText('Входящее')).toBeTruthy();
    expect(screen.getByText('Вх-118')).toBeTruthy();
    expect(screen.getByText('Согласование технических условий подключения')).toBeTruthy();
    expect(screen.getByText('На рассмотрении')).toBeTruthy();
    expect(screen.getByText('ОАО «Проектный институт»')).toBeTruthy();
  });
});
