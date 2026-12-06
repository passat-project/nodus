// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({ isMobile: true }));

vi.mock('../lib/use-mobile.js', () => ({
  useIsMobile: () => h.isMobile,
}));

import { DateTimePicker } from './date-time-picker.js';

/** Тесты мобильного пикера даты и времени в полноширинной шторке (#1283). */
describe('DateTimePicker (mobile sheet)', () => {
  beforeEach(() => {
    h.isMobile = true;
  });
  afterEach(cleanup);

  it('открывает полноширинную шторку снизу, выбирает быструю дату и очищает значение', () => {
    const onChange = vi.fn();
    render(
      <DateTimePicker
        value={new Date(2026, 11, 6, 0, 0)}
        onChange={onChange}
        withTime={false}
        format="full"
        ariaLabel="Крайний срок"
        clearLabel={ui.filters.reset}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Крайний срок' }));
    // Выбираем быстрый вариант «Сегодня»
    fireEvent.click(screen.getByRole('button', { name: ui.common.dateToday }));
    expect(onChange).toHaveBeenCalledTimes(1);

    // Открываем снова, переключаемся на выбор года и нажимаем «Сбросить»
    fireEvent.click(screen.getByRole('button', { name: 'Крайний срок' }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.pickYear }));
    fireEvent.click(screen.getByRole('button', { name: '2026' }));
    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});
