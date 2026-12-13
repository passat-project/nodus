// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { TimelinePeriodNav } from './timeline-period-nav.js';
import { TimelinePeriodPicker } from './timeline-period-picker.js';

afterEach(cleanup);

const props = { anchor: '2026-12-10', label: 'Декабрь 2026', onPick: vi.fn() };

describe('пикер периода (#1097)', () => {
  it('месяц выбирает месяц, а не дату', () => {
    const onPick = vi.fn();
    render(<TimelinePeriodPicker scale="month" {...props} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: /Перейти к дате/ }));
    fireEvent.click(screen.getByRole('button', { name: /^март/i }));
    expect(onPick).toHaveBeenCalledWith('2026-03-01');
  });

  it('год листается сеткой по 9 лет внутри пикера и синхронизируется с anchor', () => {
    const onPick = vi.fn();
    render(<TimelinePeriodPicker scale="year" {...props} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: /Перейти к дате/ }));
    expect(screen.getByRole('button', { name: '2026' }).getAttribute('aria-current')).toBe('date');
    fireEvent.click(screen.getByRole('button', { name: 'Следующие годы' }));
    fireEvent.click(screen.getByRole('button', { name: '2035' }));
    expect(onPick).toHaveBeenCalledWith('2035-01-01');
  });

  it('день и неделя открывают календарь даты', () => {
    render(<TimelinePeriodPicker scale="week" {...props} label="7–13 декабря 2026" />);
    expect(screen.getByRole('button', { name: /Перейти к дате/ })).toBeTruthy();
  });
});

describe('навигация периода: одна на календарь, отсутствия и ресурсы (#471)', () => {
  const sizers = () => [
    ...document.querySelectorAll<HTMLElement>('[data-period-nav] [data-label]'),
  ];

  it('стрелки листают период, подпись не обрезается и держит место под самую широкую', () => {
    const onShift = vi.fn();
    render(
      <TimelinePeriodNav scale="week" anchor="2026-12-02" onShift={onShift} onPick={vi.fn()} />,
    );
    const label = screen.getByText('30.11.26 – 06.12.26');
    expect(label.className).not.toContain('truncate');
    expect(sizers().map((node) => node.dataset.label)).toContain('20–26 сентября 2026');
    expect(sizers().every((node) => node.textContent === '')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: ui.absences.prevPeriod }));
    fireEvent.click(screen.getByRole('button', { name: ui.absences.nextPeriod }));
    expect(onShift.mock.calls).toEqual([[-1], [1]]);
  });

  it('в угловой ячейке таймлайна подпись занимает место между стрелками без образцов ширины', () => {
    render(
      <TimelinePeriodNav
        scale="month"
        anchor="2026-12-10"
        stretch
        onShift={vi.fn()}
        onPick={vi.fn()}
      />,
    );
    expect(sizers()).toHaveLength(0);
    expect(
      screen.getByRole('button', { name: /Перейти к дате: Декабрь 2026/ }).className,
    ).toContain('flex-1');
  });
});
