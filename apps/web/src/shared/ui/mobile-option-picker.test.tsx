// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { MobileOptionPicker } from './mobile-option-picker.js';

describe('MobileOptionPicker', () => {
  afterEach(cleanup);

  const options = [
    { id: '1', label: 'Проект Альфа', detail: 'Активный' },
    { id: '2', label: 'Проект Бета' },
  ];

  it('открывает шторку, фильтрует варианты, выбирает значение и сбрасывает на плейсхолдер', () => {
    const choose = vi.fn();
    render(
      <MobileOptionPicker
        label="Проект"
        placeholder="Без проекта"
        options={options}
        value="1"
        choose={choose}
      />,
    );

    // В кнопке видна выбранная опция; клик открывает список без автофокуса клавиатуры.
    const trigger = screen.getByRole('button', { name: 'Проект' });
    expect(trigger.textContent).toContain('Проект Альфа');
    fireEvent.click(trigger);

    const search = screen.getByRole('searchbox', { name: ui.common.search });
    fireEvent.change(search, { target: { value: 'Бета' } });
    expect(screen.queryByRole('button', { name: /Проект Альфа/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Проект Бета/ }));
    expect(choose).toHaveBeenCalledWith('2');

    // Повторное открытие: строка поиска сброшена, доступна строка сброса.
    fireEvent.click(trigger);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Без проекта' }));
    expect(choose).toHaveBeenCalledWith(undefined);
  });

  it('не мигает «Ничего не найдено» при loading=true и запускает extra-действие и отмену', () => {
    const run = vi.fn();
    const { rerender } = render(
      <MobileOptionPicker
        label="Тип"
        placeholder="Выбрать"
        options={[]}
        loading
        choose={vi.fn()}
        extra={{ label: 'Создать новый', run }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Тип' }));
    expect(screen.queryByText(ui.filters.notFound)).toBeNull();

    rerender(
      <MobileOptionPicker
        label="Тип"
        placeholder="Выбрать"
        options={[]}
        loading={false}
        choose={vi.fn()}
        extra={{ label: 'Создать новый', run }}
      />,
    );
    expect(screen.getByText(ui.filters.notFound)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Создать новый' }));
    expect(run).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Тип' }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(screen.queryByRole('searchbox')).toBeNull();
  });
});
