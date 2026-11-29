// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { AbsencesPeriodPicker } from './absences-period-picker.js';

afterEach(cleanup);

const props = { anchor: '2026-12-10', label: 'Декабрь 2026', onPick: vi.fn() };

describe('пикер периода (#1097)', () => {
  it('месяц выбирает месяц, а не дату', () => {
    const onPick = vi.fn();
    render(<AbsencesPeriodPicker scale="month" {...props} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: /Перейти к дате/ }));
    fireEvent.click(screen.getByRole('button', { name: /^март/i }));
    expect(onPick).toHaveBeenCalledWith('2026-03-01');
  });

  it('год листается внутри пикера и выбирает год', () => {
    const onPick = vi.fn();
    render(<AbsencesPeriodPicker scale="year" {...props} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: /Перейти к дате/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Следующий период' }));
    fireEvent.click(screen.getByRole('button', { name: '2027' }));
    expect(onPick).toHaveBeenCalledWith('2027-01-01');
  });

  it('день и неделя открывают календарь даты', () => {
    render(<AbsencesPeriodPicker scale="week" {...props} label="7 – 13 декабря 2026" />);
    expect(screen.getByRole('button', { name: /Перейти к дате/ })).toBeTruthy();
  });
});
