// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { formatPeriodTriggerLabel } from './dashboard-period-calendar.js';
import { DashboardPeriodPicker } from './dashboard-period-picker.js';

afterEach(cleanup);

describe('DashboardPeriodPicker (#1616)', () => {
  it('отображает полный календарный месяц и листает месяцы стрелками ←/→', () => {
    const onPeriodChange = vi.fn();
    const onCustomRangeChange = vi.fn();

    render(
      <DashboardPeriodPicker
        globalPeriod="custom"
        customRange={{ from: '2026-12-01', to: '2026-12-31' }}
        onPeriodChange={onPeriodChange}
        onCustomRangeChange={onCustomRangeChange}
      />,
    );

    expect(screen.getByText('Декабрь 2026')).toBeTruthy();

    fireEvent.click(screen.getByLabelText(ui.reports.filters.prevPeriodAria));
    expect(onCustomRangeChange).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-11-30' });

    fireEvent.click(screen.getByLabelText(ui.reports.filters.nextPeriodAria));
    expect(onCustomRangeChange).toHaveBeenCalledWith({ from: '2027-01-01', to: '2027-01-31' });
  });

  it('отображает полный календарный год и листает годы стрелками ←/→', () => {
    const onPeriodChange = vi.fn();
    const onCustomRangeChange = vi.fn();

    render(
      <DashboardPeriodPicker
        globalPeriod="custom"
        customRange={{ from: '2026-01-01', to: '2026-12-31' }}
        onPeriodChange={onPeriodChange}
        onCustomRangeChange={onCustomRangeChange}
      />,
    );

    expect(screen.getByText(`2026 ${ui.reports.filters.yearSuffix}`)).toBeTruthy();

    fireEvent.click(screen.getByLabelText(ui.reports.filters.prevPeriodAria));
    expect(onCustomRangeChange).toHaveBeenCalledWith({ from: '2025-01-01', to: '2025-12-31' });
  });

  it('позволяет выбрать месяц и год через поповер', () => {
    const onPeriodChange = vi.fn();
    const onCustomRangeChange = vi.fn();

    render(
      <DashboardPeriodPicker
        globalPeriod="this_month"
        onPeriodChange={onPeriodChange}
        onCustomRangeChange={onCustomRangeChange}
      />,
    );

    fireEvent.click(screen.getByLabelText(ui.home.dashboard.inspector.fieldPeriod));
    fireEvent.click(screen.getByText(ui.reports.filters.selectMonth));
    fireEvent.click(screen.getByText('Фев'));

    const year = new Date().getFullYear();
    const lastDay = new Date(Date.UTC(year, 2, 0)).getUTCDate();
    expect(onPeriodChange).toHaveBeenCalledWith('custom');
    expect(onCustomRangeChange).toHaveBeenCalledWith({
      from: `${year}-02-01`,
      to: `${year}-02-${String(lastDay).padStart(2, '0')}`,
    });
  });

  it('игнорирует очистку поля даты и нормализует from > to без отправки HTTP 400 (#1616)', () => {
    const onPeriodChange = vi.fn();
    const onCustomRangeChange = vi.fn();

    render(
      <DashboardPeriodPicker
        globalPeriod="custom"
        customRange={{ from: '2026-12-01', to: '2026-12-10' }}
        onPeriodChange={onPeriodChange}
        onCustomRangeChange={onCustomRangeChange}
      />,
    );

    fireEvent.click(screen.getByLabelText(ui.home.dashboard.inspector.fieldPeriod));
    const fromInput = screen.getByLabelText(ui.reports.filters.from);
    const toInput = screen.getByLabelText(ui.reports.filters.to);

    // Очистка инпута не отправляет пустую строку.
    fireEvent.change(fromInput, { target: { value: '' } });
    expect(onCustomRangeChange).not.toHaveBeenCalled();

    // Ввод from > to выравнивает to = from.
    fireEvent.change(fromInput, { target: { value: '2026-12-20' } });
    expect(onCustomRangeChange).toHaveBeenLastCalledWith({
      from: '2026-12-20',
      to: '2026-12-20',
    });

    // Ввод to < from выравнивает from = to.
    fireEvent.change(toInput, { target: { value: '2026-11-15' } });
    expect(onCustomRangeChange).toHaveBeenLastCalledWith({
      from: '2026-11-15',
      to: '2026-11-15',
    });
  });

  it('не склеивает старый customRange после перехода на пресет и синхронизирует вкладку при открытии (#1616)', () => {
    const onPeriodChange = vi.fn();
    const onCustomRangeChange = vi.fn();

    const { rerender } = render(
      <DashboardPeriodPicker
        globalPeriod="custom"
        customRange={{ from: '2024-01-01', to: '2024-01-31' }}
        onPeriodChange={onPeriodChange}
        onCustomRangeChange={onCustomRangeChange}
      />,
    );

    // Переключили на пресет, но в родительском стейте остался старый customRange за 2024 год.
    rerender(
      <DashboardPeriodPicker
        globalPeriod="this_month"
        customRange={{ from: '2024-01-01', to: '2024-01-31' }}
        onPeriodChange={onPeriodChange}
        onCustomRangeChange={onCustomRangeChange}
      />,
    );

    // Открываем поповер: вкладка сброшена на «Быстрые», инпут «По» пуст и не берёт 2024-01-01.
    fireEvent.click(screen.getByLabelText(ui.home.dashboard.inspector.fieldPeriod));
    const toInput = screen.getByLabelText(ui.reports.filters.to) as HTMLInputElement;
    expect(toInput.value).toBe('');
    fireEvent.change(toInput, { target: { value: '2026-12-20' } });
    expect(onCustomRangeChange).toHaveBeenCalledWith({ from: '2026-12-20', to: '2026-12-20' });
  });

  it('поддерживает быстрые пресеты Сегодня / Вчера / Эта неделя / Прошлая неделя и листает дни и недели стрелками ←/→ (#1843)', () => {
    const onPeriodChange = vi.fn();
    const onCustomRangeChange = vi.fn();

    const { rerender } = render(
      <DashboardPeriodPicker
        globalPeriod="custom"
        customRange={{ from: '2026-12-24', to: '2026-12-24' }}
        onPeriodChange={onPeriodChange}
        onCustomRangeChange={onCustomRangeChange}
      />,
    );

    // Один день отображается короткой датой и листается на ±1 день.
    expect(screen.getByText('24.12.2026')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(ui.reports.filters.prevPeriodAria));
    expect(onCustomRangeChange).toHaveBeenLastCalledWith({
      from: '2026-12-23',
      to: '2026-12-23',
    });
    fireEvent.click(screen.getByLabelText(ui.reports.filters.nextPeriodAria));
    expect(onCustomRangeChange).toHaveBeenLastCalledWith({
      from: '2026-12-25',
      to: '2026-12-25',
    });

    // Полная неделя (пн–вс) листается на ±7 дней.
    rerender(
      <DashboardPeriodPicker
        globalPeriod="custom"
        customRange={{ from: '2026-12-21', to: '2026-12-27' }}
        onPeriodChange={onPeriodChange}
        onCustomRangeChange={onCustomRangeChange}
      />,
    );
    expect(screen.getByText('21.12 – 27.12.2026')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(ui.reports.filters.prevPeriodAria));
    expect(onCustomRangeChange).toHaveBeenLastCalledWith({
      from: '2026-12-14',
      to: '2026-12-20',
    });

    // Пресеты доступны в поповере.
    fireEvent.click(screen.getByLabelText(ui.home.dashboard.inspector.fieldPeriod));
    expect(screen.getByText(ui.home.dashboard.periods.today)).toBeTruthy();
    expect(screen.getByText(ui.home.dashboard.periods.this_week)).toBeTruthy();
    fireEvent.click(screen.getByText(ui.home.dashboard.periods.today));
    expect(onPeriodChange).toHaveBeenCalledWith('today');
  });

  it('для this_month и prev_month показывает конкретный месяц и год, включая границу года (#2061)', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-15T10:00:00.000Z'));
      expect(formatPeriodTriggerLabel('this_month', null)).toBe('Декабрь 2026');
      expect(formatPeriodTriggerLabel('prev_month', null)).toBe('Ноябрь 2026');

      vi.setSystemTime(new Date('2027-01-10T10:00:00.000Z'));
      expect(formatPeriodTriggerLabel('this_month', null)).toBe('Январь 2027');
      expect(formatPeriodTriggerLabel('prev_month', null)).toBe('Декабрь 2026');
    } finally {
      vi.useRealTimers();
    }
  });
});
