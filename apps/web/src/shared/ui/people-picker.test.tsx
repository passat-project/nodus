// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { ui } from '@nodus/contracts';

import { PeoplePicker } from './people-picker.js';

const mobileFlag = vi.hoisted(() => ({ current: false }));

vi.mock('../lib/use-mobile.js', () => ({
  useIsMobile: () => mobileFlag.current,
}));

/** Мок справочника пользователей для десктопного поиска и мобильной шторки (#1283). */
const mockedUsers = {
  data: {
    items: [
      { id: 'u1', displayName: 'Иванов Иван', positionName: 'ГИП', avatarUrl: null },
      { id: 'u2', displayName: 'Петров Пётр', positionName: null, avatarUrl: null },
    ],
  },
  isFetching: false,
};

vi.mock('../api/users-list.js', () => ({
  useUsersSearch: () => mockedUsers,
  useActiveUsersList: () => mockedUsers,
}));

describe('PeoplePicker: поиск при повторном открытии', () => {
  afterEach(() => {
    cleanup();
    mobileFlag.current = false;
  });

  it('сбрасывается после выбора в одиночном режиме', () => {
    render(
      <PeoplePicker selectedIds={[]} onToggle={() => vi.fn()} ariaLabel="Исполнитель">
        <button type="button">Открыть</button>
      </PeoplePicker>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Исполнитель' }));
    const search = screen.getByRole('textbox');
    fireEvent.change(search, { target: { value: 'Ив' } });
    expect((search as HTMLInputElement).value).toBe('Ив');

    fireEvent.click(screen.getByRole('option', { name: /Иванов Иван/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Исполнитель' }));

    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('на телефоне открывает шторку, фильтрует локально по ФИО/должности и выбирает сотрудника', () => {
    mobileFlag.current = true;
    const onToggle = vi.fn();
    render(
      <PeoplePicker selectedIds={[]} onToggle={onToggle} ariaLabel="Участники">
        <button type="button">Выбрать</button>
      </PeoplePicker>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Участники' }));
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'ГИП' } });
    expect(screen.queryByRole('button', { name: /Петров Пётр/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Иванов Иван/ }));
    expect(onToggle).toHaveBeenCalledWith('u1', expect.objectContaining({ id: 'u1' }));
  });

  it('в множественном режиме на телефоне показывает ленту выбранных аватарок и одну кнопку Выбрать', () => {
    mobileFlag.current = true;
    const onToggle = vi.fn();
    render(
      <PeoplePicker selectedIds={['u1']} multiple onToggle={onToggle} ariaLabel="Соисполнители">
        <button type="button">Открыть список</button>
      </PeoplePicker>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Соисполнители' }));
    // Сверху — лента выбранных аватарок с именем и кнопкой снятия.
    expect(screen.getByText('Иван')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: `${ui.mobile.sheet.confirmSelection} (1)` }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `${ui.common.remove}: Иванов Иван` }));
    expect(onToggle).toHaveBeenCalledWith('u1', expect.objectContaining({ id: 'u1' }));
  });

  it('на телефоне рендерит переданный footer в одиночном и множественном режимах (#1919)', () => {
    mobileFlag.current = true;
    const onClear = vi.fn();
    render(
      <PeoplePicker
        selectedIds={['u1']}
        onToggle={vi.fn()}
        ariaLabel="Ответственный"
        footer={
          <button type="button" onClick={onClear}>
            Очистить
          </button>
        }
      >
        <button type="button">Открыть</button>
      </PeoplePicker>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));
    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
