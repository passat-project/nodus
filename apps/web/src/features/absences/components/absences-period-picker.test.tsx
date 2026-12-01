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

  it('год листается сеткой по 9 лет внутри пикера и синхронизируется с anchor', () => {
    const onPick = vi.fn();
    render(<AbsencesPeriodPicker scale="year" {...props} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: /Перейти к дате/ }));
    expect(screen.getByRole('button', { name: '2026' }).getAttribute('aria-current')).toBe('date');
    fireEvent.click(screen.getByRole('button', { name: 'Следующие годы' }));
    fireEvent.click(screen.getByRole('button', { name: '2035' }));
    expect(onPick).toHaveBeenCalledWith('2035-01-01');
  });

  it('день и неделя открывают календарь даты', () => {
    render(<AbsencesPeriodPicker scale="week" {...props} label="7 – 13 декабря 2026" />);
    expect(screen.getByRole('button', { name: /Перейти к дате/ })).toBeTruthy();
  });
});
