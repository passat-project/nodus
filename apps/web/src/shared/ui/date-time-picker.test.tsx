// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { DateTimePicker } from './date-time-picker.js';

afterEach(cleanup);

describe('DateTimePicker: подпись триггера', () => {
  it('берёт время из value, а не из дефолтного состояния поповера', () => {
    render(
      <DateTimePicker
        value={new Date(2026, 10, 12, 9, 30)}
        onChange={() => vi.fn()}
        ariaLabel="Срок"
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Срок' });
    expect(trigger.textContent).toContain('09:30');
    expect(trigger.textContent).not.toContain('17:00');
  });

  it('full — дата с годом в подписи (день рождения, #923)', () => {
    render(
      <DateTimePicker
        value={new Date(1990, 0, 12)}
        onChange={() => vi.fn()}
        ariaLabel="Дата рождения"
        withTime={false}
        format="full"
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Дата рождения' });
    expect(trigger.textContent).toContain('12.01.1990');
    expect(trigger.textContent).not.toContain('января');
  });

  it('short — показывает год ДД.ММ.ГГГГ, если год значения отличается от текущего (#2078)', () => {
    const nextYear = new Date().getFullYear() + 1;
    const { rerender } = render(
      <DateTimePicker
        value={new Date(nextYear, 1, 12, 17, 0)}
        onChange={() => vi.fn()}
        ariaLabel="Срок следующего года"
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Срок следующего года' });
    expect(trigger.textContent).toContain(`12.02.${nextYear}, 17:00`);

    rerender(
      <DateTimePicker
        value={new Date(nextYear, 1, 12)}
        onChange={() => vi.fn()}
        ariaLabel="Срок следующего года"
        withTime={false}
      />,
    );
    expect(trigger.textContent).toContain(`12.02.${nextYear}`);
    expect(trigger.textContent).not.toContain('февраля');
  });
});

describe('DateTimePicker: выбор года (#923)', () => {
  it('шапка открывает сетку лет, выбор года возвращает календарь месяца', () => {
    render(
      <DateTimePicker
        value={new Date(1990, 0, 12)}
        onChange={() => vi.fn()}
        ariaLabel="Дата рождения"
        withTime={false}
        format="full"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Дата рождения' }));
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать год' }));
    // Блок 1984–1999 (год значения — 1990).
    const year = screen.getByRole('button', { name: '1985' });
    fireEvent.click(year);
    // Вернулись к календарю: снова видны дни месяца, сетки лет нет.
    expect(screen.queryByRole('button', { name: '1985' })).toBeNull();
    expect(screen.getByRole('button', { name: '15' })).not.toBeNull();
  });

  it('стрелки календаря имеют понятные русские подписи, а минуты не кратные 5 не теряются', () => {
    render(
      <DateTimePicker
        value={new Date(2026, 11, 10, 9, 13)}
        onChange={() => vi.fn()}
        ariaLabel="Время начала"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Время начала' }));
    expect(screen.getByRole('button', { name: 'Предыдущий месяц' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Следующий месяц' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Время: минуты' }).textContent).toBe('13');
  });

  it('смена часа или минуты сразу вызывает onChange без повторного клика по дате', () => {
    const onChange = vi.fn();
    render(
      <DateTimePicker
        value={new Date(2026, 11, 10, 9, 0)}
        onChange={onChange}
        ariaLabel="Время начала"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Время начала' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Время: часы' }));
    const listbox = screen.getByRole('listbox');
    const content = listbox.closest('[data-slot="time-select-content"]');
    expect(content?.className).toContain('min-w-0');
    expect(content?.className).toContain('w-(--radix-popover-trigger-width)');
    // Обе компактные стрелки прокрутки (h-5) всегда в DOM — список не прыгает на краях.
    expect(content?.querySelector('[data-slot="time-scroll-up"]')?.className).toContain('h-5');
    expect(content?.querySelector('[data-slot="time-scroll-down"]')?.className).toContain('h-5');
    const option09 = screen.getByRole('option', { name: '09' });
    expect(option09.className).toContain('text-sm');
    expect(option09.className).toContain('bg-accent');
    expect(option09.querySelector('svg')).toBeNull();
    const option15 = screen.getByRole('option', { name: '15' });
    fireEvent.click(option15);
    expect(onChange).toHaveBeenCalledTimes(1);
    const updatedHour = onChange.mock.calls[0]?.[0] as Date;
    expect(updatedHour.getHours()).toBe(15);
    expect(updatedHour.getMinutes()).toBe(0);

    fireEvent.click(screen.getByRole('combobox', { name: 'Время: минуты' }));
    fireEvent.click(screen.getByRole('option', { name: '30' }));
    expect(onChange).toHaveBeenCalledTimes(2);
    const updatedMin = onChange.mock.calls[1]?.[0] as Date;
    expect(updatedMin.getHours()).toBe(15);
    expect(updatedMin.getMinutes()).toBe(30);
  });

  it('кастомный триггер сохраняет собственный aria-label, а без него получает ariaLabel пикера', () => {
    render(
      <>
        <DateTimePicker
          value={new Date(2026, 11, 10)}
          onChange={() => vi.fn()}
          ariaLabel="Период с"
          withTime={false}
        >
          <button type="button">10.12.2026</button>
        </DateTimePicker>
        <DateTimePicker
          value={new Date(2026, 11, 10)}
          onChange={() => vi.fn()}
          ariaLabel="Общий лейбл"
          withTime={false}
        >
          <button type="button" aria-label="Свой лейбл">
            10.12.2026
          </button>
        </DateTimePicker>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Период с' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Свой лейбл' })).toBeTruthy();
  });
});

describe('DateTimePicker: пикер времени — колесо и вставка (#1100)', () => {
  it('колесо мыши по часам и минутам меняет время без раскрытия списка', () => {
    const onChange = vi.fn();
    render(
      <DateTimePicker
        value={new Date(2026, 11, 10, 9, 10)}
        onChange={onChange}
        ariaLabel="Крайний срок"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Крайний срок' }));

    const hoursTrigger = screen.getByRole('combobox', { name: 'Время: часы' });
    const hourWheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    fireEvent(hoursTrigger, hourWheel);
    expect(hourWheel.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0]?.[0] as Date).getHours()).toBe(10);
    expect((onChange.mock.calls[0]?.[0] as Date).getMinutes()).toBe(10);

    const minutesTrigger = screen.getByRole('combobox', { name: 'Время: минуты' });
    const minWheel = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
    fireEvent(minutesTrigger, minWheel);
    expect(minWheel.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect((onChange.mock.calls[1]?.[0] as Date).getHours()).toBe(10);
    expect((onChange.mock.calls[1]?.[0] as Date).getMinutes()).toBe(5);
  });

  it('вставка «1700» и «7:5» нормализует время, а «25:00» отклоняется', () => {
    const onChange = vi.fn();
    render(
      <DateTimePicker
        value={new Date(2026, 11, 10, 9, 0)}
        onChange={onChange}
        ariaLabel="Крайний срок"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Крайний срок' }));
    const hoursTrigger = screen.getByRole('combobox', { name: 'Время: часы' });

    fireEvent.paste(hoursTrigger, { clipboardData: { getData: () => '1700' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0]?.[0] as Date).getHours()).toBe(17);
    expect((onChange.mock.calls[0]?.[0] as Date).getMinutes()).toBe(0);

    fireEvent.paste(hoursTrigger, { clipboardData: { getData: () => '7:5' } });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect((onChange.mock.calls[1]?.[0] as Date).getHours()).toBe(7);
    expect((onChange.mock.calls[1]?.[0] as Date).getMinutes()).toBe(5);

    fireEvent.paste(hoursTrigger, { clipboardData: { getData: () => '25:00' } });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('стрелки клавиатуры меняют часы, а кнопки прокрутки сдвигают список без исчезновения', () => {
    const onChange = vi.fn();
    render(
      <DateTimePicker
        value={new Date(2026, 11, 10, 9, 0)}
        onChange={onChange}
        ariaLabel="Крайний срок"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Крайний срок' }));
    const hoursTrigger = screen.getByRole('combobox', { name: 'Время: часы' });

    fireEvent.keyDown(hoursTrigger, { key: 'ArrowDown' });
    expect((onChange.mock.calls[0]?.[0] as Date).getHours()).toBe(10);
    fireEvent.keyDown(hoursTrigger, { key: 'ArrowUp' });
    expect((onChange.mock.calls[1]?.[0] as Date).getHours()).toBe(9);

    fireEvent.click(hoursTrigger);
    const listbox = screen.getByRole('listbox');
    Object.defineProperty(listbox, 'clientHeight', { value: 144, configurable: true });
    Object.defineProperty(listbox, 'scrollHeight', { value: 672, configurable: true });
    listbox.scrollTop = 100;
    fireEvent.scroll(listbox);

    const content = listbox.closest('[data-slot="time-select-content"]')!;
    const upBtn = content.querySelector('[data-slot="time-scroll-up"]') as HTMLButtonElement;
    const downBtn = content.querySelector('[data-slot="time-scroll-down"]') as HTMLButtonElement;
    expect(upBtn.disabled).toBe(false);
    expect(downBtn.disabled).toBe(false);

    fireEvent.click(downBtn);
    expect(listbox.scrollTop).toBeGreaterThan(100);
    fireEvent.click(upBtn);
    expect(listbox.scrollTop).toBe(100);
  });

  it('блокирует дни строго раньше minDate и не вызывает onChange при клике (#437)', () => {
    const onChange = vi.fn();
    render(
      <DateTimePicker
        value={new Date(2026, 11, 20)}
        onChange={onChange}
        ariaLabel="Дата переработки"
        withTime={false}
        minDate="2026-12-15"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Дата переработки' }));

    const pastDay = screen.getByRole('button', { name: '14' }) as HTMLButtonElement;
    expect(pastDay.disabled).toBe(true);
    fireEvent.click(pastDay);
    expect(onChange).not.toHaveBeenCalled();

    const allowedDay = screen.getByRole('button', { name: '15' }) as HTMLButtonElement;
    expect(allowedDay.disabled).toBe(false);
    fireEvent.click(allowedDay);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0]?.[0] as Date).getDate()).toBe(15);
  });

  it('не падает на Invalid Date и показывает clearLabel при showQuickOptions=false (W16-30)', () => {
    const onChange = vi.fn();
    render(
      <DateTimePicker
        value={new Date('invalid')}
        onChange={onChange}
        ariaLabel="Битая дата"
        placeholder="Без даты"
      />,
    );
    expect(screen.getByRole('button', { name: 'Битая дата' }).textContent).toContain('Без даты');

    cleanup();
    render(
      <DateTimePicker
        value={new Date(2026, 11, 20)}
        onChange={onChange}
        ariaLabel="Дата рождения"
        withTime={false}
        showQuickOptions={false}
        clearLabel="Убрать дату"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Дата рождения' }));
    fireEvent.click(screen.getByRole('button', { name: 'Убрать дату' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
