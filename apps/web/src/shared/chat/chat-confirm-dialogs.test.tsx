// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

const state = vi.hoisted(() => ({
  leaveMutate: vi.fn(),
  deleteMutate: vi.fn(),
  leavePending: false,
  deletePending: false,
}));

vi.mock('../auth-store.js', () => ({
  useAuthStore: (sel: (s: { user: { id: string } }) => unknown) => sel({ user: { id: 'me' } }),
}));
vi.mock('./manage-api.js', () => ({
  useLeaveConversation: () => ({ mutate: state.leaveMutate, isPending: state.leavePending }),
  useDeleteConversation: () => ({ mutate: state.deleteMutate, isPending: state.deletePending }),
}));

import { AdminDeleteConversationDialog, LeaveConversationDialog } from './chat-confirm-dialogs.js';

const groupConv = {
  id: 'c1',
  type: 'group',
  title: 'Рабочий чат',
  myRole: 'owner',
} as ConversationListItem;

const channelConv = {
  id: 'c2',
  type: 'project_channel',
  title: 'Канал отдела',
  myRole: 'member',
} as ConversationListItem;

describe('chat-confirm-dialogs (#1687, #1688)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.leavePending = false;
    state.deletePending = false;
  });

  afterEach(() => {
    cleanup();
  });

  it('LeaveConversationDialog показывает подсказку владельца, подтверждает и закрывает диалог', () => {
    const onOpenChange = vi.fn();
    const onCompleted = vi.fn();
    state.leaveMutate.mockImplementation((_vars: unknown, opts: { onSuccess?: () => void }) =>
      opts.onSuccess?.(),
    );

    render(
      <LeaveConversationDialog
        conversation={groupConv}
        open
        onOpenChange={onOpenChange}
        onCompleted={onCompleted}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Покинуть чат' }));
    expect(state.leaveMutate).toHaveBeenCalledWith(
      { id: 'c1', isChannel: false },
      expect.any(Object),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('LeaveConversationDialog закрывается по «Отмена», но заблокирован во время запроса', () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <LeaveConversationDialog conversation={channelConv} open onOpenChange={onOpenChange} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    state.leavePending = true;
    rerender(
      <LeaveConversationDialog conversation={channelConv} open onOpenChange={onOpenChange} />,
    );
    expect((screen.getByRole('button', { name: 'Отмена' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('AdminDeleteConversationDialog требует чекбокс, сбрасывает его при смене беседы и вызывает удаление', () => {
    const onOpenChange = vi.fn();
    const onCompleted = vi.fn();
    state.deleteMutate.mockImplementation((_vars: unknown, opts: { onSuccess?: () => void }) =>
      opts.onSuccess?.(),
    );

    const { rerender } = render(
      <AdminDeleteConversationDialog
        conversation={groupConv}
        open
        onOpenChange={onOpenChange}
        onCompleted={onCompleted}
      />,
    );

    const submit = screen.getByRole('button', { name: 'Удалить навсегда' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox'));
    expect(submit.disabled).toBe(false);

    // Смена беседы сбрасывает галочку подтверждения.
    rerender(
      <AdminDeleteConversationDialog
        conversation={channelConv}
        open
        onOpenChange={onOpenChange}
        onCompleted={onCompleted}
      />,
    );
    expect(submit.disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(submit);
    expect(state.deleteMutate).toHaveBeenCalledWith(
      { id: 'c2', isChannel: true },
      expect.any(Object),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('AdminDeleteConversationDialog сбрасывает состояние при нажатии «Отмена»', () => {
    const onOpenChange = vi.fn();
    render(
      <AdminDeleteConversationDialog conversation={groupConv} open onOpenChange={onOpenChange} />,
    );
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
