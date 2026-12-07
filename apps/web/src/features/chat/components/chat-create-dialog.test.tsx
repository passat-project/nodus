// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

const USERS = [
  {
    id: 'me',
    displayName: 'Я Сам',
    status: 'active',
    avatarUrl: null,
    positionName: null,
    departmentName: null,
    email: 'me@test.local',
    managerId: null,
    departmentId: null,
    positionId: null,
  },
  {
    id: 'active-1',
    displayName: 'Иван Петров',
    status: 'active',
    avatarUrl: null,
    positionName: null,
    departmentName: null,
    email: 'ivan@test.local',
    managerId: null,
    departmentId: null,
    positionId: null,
  },
  {
    id: 'fired',
    displayName: 'Анна Ночная',
    status: 'deactivated',
    avatarUrl: null,
    positionName: null,
    departmentName: null,
    email: 'anna@test.local',
    managerId: null,
    departmentId: null,
    positionId: null,
  },
] as const;

const device = vi.hoisted(() => ({ mobile: false }));
vi.mock('../../../shared/lib/use-mobile.js', () => ({ useIsMobile: () => device.mobile }));

vi.mock('../api/chat-api.js', () => ({
  useCreateConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../shared/chat/manage-api.js', () => ({
  useSetConversationAvatar: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (state: { user: unknown }) => unknown) =>
    selector({ user: { id: 'me', displayName: 'Я Сам', avatarUrl: null } }),
}));
vi.mock('../../../shared/api/users-list.js', () => ({
  // #1016: диалог берёт действующих сотрудников — useActiveUsersList.
  // Незакрытый «fired» в списке — осознанно: кандидатов фильтрует
  // chatParticipantCandidates (status === 'active'), тест это и проверяет.
  // useUsersList остаётся: его тянет use-person-avatar-url.
  useUsersList: () => ({ data: { items: USERS } }),
  useActiveUsersList: () => ({ data: { items: USERS } }),
}));

import { ChatCreateDialog } from './chat-create-dialog.js';

afterEach(cleanup);

function mount() {
  render(<ChatCreateDialog kind="group" onCreated={vi.fn()} onClose={vi.fn()} />);
}

describe('ChatCreateDialog: участники (#1013)', () => {
  it('уволенный не предлагается, активный находится по имени', () => {
    mount();
    fireEvent.click(screen.getByText(ui.chat.addParticipant));

    const search = screen.getByLabelText(ui.chat.participantSearch);
    fireEvent.change(search, { target: { value: 'Анна' } });
    expect(screen.queryByText('Анна Ночная')).toBeNull();

    fireEvent.change(search, { target: { value: 'Иван' } });
    expect(screen.getByText('Иван Петров')).toBeTruthy();
  });

  it('на телефоне выбирает участников отдельным шагом: отмена не добавляет человека, готово сохраняет выбор и название', () => {
    device.mobile = true;
    try {
      mount();
      fireEvent.change(screen.getByLabelText(ui.chat.chatTitlePlaceholder), {
        target: { value: 'Рабочий чат' },
      });
      const enter = () =>
        fireEvent.click(screen.getByRole('button', { name: ui.chat.participants }));
      enter();
      expect(screen.queryByText('Анна Ночная')).toBeNull();
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Петр' } });
      fireEvent.click(screen.getByRole('button', { name: 'Иван Петров' }));
      fireEvent.keyDown(screen.getByRole('dialog', { name: ui.chat.participants }), {
        key: 'Escape',
      });
      expect(screen.queryByText('ИП')).toBeNull();
      enter();
      fireEvent.click(screen.getByRole('button', { name: 'Иван Петров' }));
      fireEvent.click(screen.getByRole('button', { name: /Готово/ }));
      expect(screen.getByText('ИП')).toBeTruthy();
      expect((screen.getByLabelText(ui.chat.chatTitlePlaceholder) as HTMLInputElement).value).toBe(
        'Рабочий чат',
      );
    } finally {
      device.mobile = false;
    }
  });
});
