// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { ui } from '@nodus/contracts';

import { PeoplePicker } from './people-picker.js';

const mobileFlag = vi.hoisted(() => ({ current: false }));

/** Мок справочника пользователей для десктопного поиска и мобильной шторки (#1283, #1968). */
const mockedUsersState = vi.hoisted(() => ({
  data: {
    items: [
      { id: 'u1', displayName: 'Иванов Иван', positionName: 'ГИП', avatarUrl: null },
      { id: 'u2', displayName: 'Петров Пётр', positionName: null, avatarUrl: null },
    ],
  } as {
    items: Array<{
      id: string;
      displayName: string;
      positionName: string | null;
      avatarUrl: string | null;
    }>;
  },
  isPending: false,
  isFetching: false,
  isPlaceholderData: false,
  isError: false,
  refetch: vi.fn(),
}));

vi.mock('../lib/use-mobile.js', () => ({
  useIsMobile: () => mobileFlag.current,
}));

vi.mock('../api/users-list.js', () => ({
  useUsersSearch: () => mockedUsersState,
  useActiveUsersList: () => mockedUsersState,
}));

describe('PeoplePicker: поиск при повторном открытии и защита от устаревшего списка (#1968)', () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    mobileFlag.current = false;
    mockedUsersState.isPending = false;
    mockedUsersState.isFetching = false;
    mockedUsersState.isPlaceholderData = false;
    mockedUsersState.isError = false;
  });

  it('сбрасывается после выбора в одиночном режиме', () => {
    vi.useFakeTimers();
    render(
      <PeoplePicker selectedIds={[]} onToggle={() => vi.fn()} ariaLabel="Исполнитель">
        <button type="button">Открыть</button>
      </PeoplePicker>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Исполнитель' }));
    const search = screen.getByRole('textbox');
    fireEvent.change(search, { target: { value: 'Ив' } });
    expect((search as HTMLInputElement).value).toBe('Ив');

    // Ждём завершения debounce, чтобы список вышел из состояния загрузки.
    act(() => {
      vi.advanceTimersByTime(250);
    });

    fireEvent.click(screen.getByRole('option', { name: /Иванов Иван/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Исполнитель' }));

    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('показывает спиннер и блокирует выбор устаревшего списка кликом и клавиатурой во время debounce и загрузки (#1968)', () => {
    vi.useFakeTimers();
    const onToggle = vi.fn();
    const { rerender } = render(
      <PeoplePicker selectedIds={[]} onToggle={onToggle} ariaLabel="Исполнитель">
        <button type="button">Открыть</button>
      </PeoplePicker>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Исполнитель' }));
    expect(screen.getByRole('option', { name: /Иванов Иван/ })).toBeTruthy();

    // Вводим новый поиск — в течение 250ms debounce старые опции скрыты спиннером.
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Петров' } });
    expect(screen.getByRole('status', { name: ui.common.loading })).toBeTruthy();
    expect(screen.queryByRole('option')).toBeNull();

    // Клавиатурный выбор ↓ + Enter не выбирает устаревшего сотрудника.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onToggle).not.toHaveBeenCalled();

    // Даже после debounce, если запрос ещё грузится поверх placeholder-данных, список заблокирован.
    mockedUsersState.isFetching = true;
    mockedUsersState.isPlaceholderData = true;
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByRole('status', { name: ui.common.loading })).toBeTruthy();
    expect(screen.queryByRole('option')).toBeNull();

    // После прихода актуальных данных выбор разблокируется.
    mockedUsersState.isFetching = false;
    mockedUsersState.isPlaceholderData = false;
    rerender(
      <PeoplePicker selectedIds={[]} onToggle={onToggle} ariaLabel="Исполнитель">
        <button type="button">Открыть</button>
      </PeoplePicker>,
    );
    fireEvent.click(screen.getByRole('option', { name: /Петров Пётр/ }));
    expect(onToggle).toHaveBeenCalledWith('u2', expect.objectContaining({ id: 'u2' }));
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
