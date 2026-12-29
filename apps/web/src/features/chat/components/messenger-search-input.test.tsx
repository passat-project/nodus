// @vitest-environment jsdom
import { useRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { MessengerSearchInput, useOutsideDismiss } from './messenger-search-input.js';

afterEach(cleanup);

function OutsideHarness({ active, onDismiss }: { active: boolean; onDismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useOutsideDismiss(ref, active, onDismiss);
  return (
    <div>
      <div ref={ref} data-testid="inside">
        Внутри
      </div>
      <div data-testid="outside">Снаружи</div>
    </div>
  );
}

describe('MessengerSearchInput (#1589)', () => {
  it('сбрасывает текст по крестику или снимает фокус при пустом значении', () => {
    const onChange = vi.fn();
    const onDismissSearch = vi.fn();
    const { rerender } = render(
      <MessengerSearchInput
        value="анна"
        placeholder="Поиск"
        unreadOnly={false}
        searchFocused
        onChange={onChange}
        onDismissSearch={onDismissSearch}
        onToggleUnreadOnly={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(onDismissSearch).not.toHaveBeenCalled();

    rerender(
      <MessengerSearchInput
        value=""
        placeholder="Поиск"
        unreadOnly={false}
        searchFocused
        onChange={onChange}
        onDismissSearch={onDismissSearch}
        onToggleUnreadOnly={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    expect(onDismissSearch).toHaveBeenCalledTimes(1);
  });

  it('сбрасывает ввод и режим списка сотрудников по Escape', () => {
    const onChange = vi.fn();
    const onDismissSearch = vi.fn();
    render(
      <MessengerSearchInput
        value="грин"
        placeholder="Поиск"
        unreadOnly={false}
        searchFocused
        onChange={onChange}
        onDismissSearch={onDismissSearch}
        onToggleUnreadOnly={vi.fn()}
      />,
    );

    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onChange).toHaveBeenCalledWith('');
    expect(onDismissSearch).toHaveBeenCalledTimes(1);
  });

  it('скрывает «• Новые» и схлопывает правый отступ без непрочитанных (#2000)', () => {
    const { rerender } = render(
      <MessengerSearchInput
        value=""
        placeholder="Поиск"
        unreadOnly={false}
        showUnreadToggle={false}
        searchFocused={false}
        onChange={vi.fn()}
        onToggleUnreadOnly={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }),
    ).toBeNull();
    expect(screen.getByRole('textbox').className).toContain('pr-3');

    rerender(
      <MessengerSearchInput
        value=""
        placeholder="Поиск"
        unreadOnly={false}
        showUnreadToggle
        searchFocused={false}
        onChange={vi.fn()}
        onToggleUnreadOnly={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: ui.chat.projectSpace.unreadOnlyToggle }),
    ).toBeTruthy();
    expect(screen.getByRole('textbox').className).toContain('pr-[4.75rem]');
  });

  it('useOutsideDismiss закрывает поиск только при клике вне контейнера', () => {
    const onDismiss = vi.fn();
    render(<OutsideHarness active onDismiss={onDismiss} />);

    fireEvent(screen.getByTestId('inside'), new Event('pointerdown', { bubbles: true }));
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent(screen.getByTestId('outside'), new Event('pointerdown', { bubbles: true }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
