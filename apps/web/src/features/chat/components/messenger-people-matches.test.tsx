// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserListItem } from '@nodus/contracts';

vi.mock('../../../shared/ui/person-avatar.js', () => ({
  PersonAvatar: ({ name }: { name: string }) => <span data-avatar={name} />,
}));

import { MessengerPeopleMatches } from './messenger-people-matches.js';

/** Тесты секции найденных сотрудников при поиске в мессенджере (#1283). */
describe('MessengerPeopleMatches', () => {
  afterEach(cleanup);

  it('возвращает null при пустом списке и выбирает сотрудника по клику', () => {
    const onPick = vi.fn();
    const { rerender, container } = render(<MessengerPeopleMatches people={[]} onPick={onPick} />);
    expect(container.textContent).toBe('');

    const users = [
      {
        id: 'u-1',
        displayName: 'Гринюк (Ермакович) Анна Сергеевна',
        avatarUrl: null,
        positionName: 'Ведущий инженер',
        departmentName: 'Отдел ГИП',
      },
    ] as unknown as UserListItem[];
    rerender(<MessengerPeopleMatches people={users} heading="Все сотрудники" onPick={onPick} />);

    expect(screen.getByText('Все сотрудники')).not.toBeNull();
    expect(screen.getByText('Гринюк (Ермакович) Анна')).not.toBeNull();
    expect(screen.getByText('Ведущий инженер')).not.toBeNull();
    expect(screen.getByText('Отдел ГИП')).not.toBeNull();
    fireEvent.click(screen.getByRole('button'));
    expect(onPick).toHaveBeenCalledWith('u-1');
  });
});
