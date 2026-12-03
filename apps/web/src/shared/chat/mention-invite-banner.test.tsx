// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ErrorCode, ui } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../api-client.js';
import { MentionInviteBanner } from './mention-invite-banner.js';
import { useMentionInviteStore } from './mention-invite-store.js';

const apiMock = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock('../api-client.js', async () => {
  const actual = await vi.importActual<typeof import('../api-client.js')>('../api-client.js');
  return {
    ...actual,
    api: (...args: unknown[]) => apiMock(...args),
  };
});

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const USER_1 = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Иванов Иван',
  avatarUrl: null,
};
const USER_2 = {
  id: '22222222-2222-4222-8222-222222222222',
  displayName: 'Петров Пётр',
  avatarUrl: null,
};
const TASK_ID = '33333333-3333-4333-8333-333333333333';
const LETTER_ID = '44444444-4444-4444-8444-444444444444';
const SCOPE = 'conversation:conv-1';

/** Обёртка с чистым QueryClient для тестов плашки приглашения (#440). */
function renderBanner() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MentionInviteBanner scope={SCOPE} conversationId="conv-1" />
    </QueryClientProvider>,
  );
}

describe('MentionInviteBanner (#440)', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    apiMock.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    useMentionInviteStore.setState({ invites: {} });
  });

  it('добавляет упомянутых наблюдателями в задачу по клику «Добавить»', async () => {
    apiMock.mockResolvedValue({});
    useMentionInviteStore.getState().set(SCOPE, {
      entityType: 'task',
      entityId: TASK_ID,
      users: [USER_1, USER_2],
      canInvite: true,
    });

    renderBanner();
    expect(screen.getByText(/Иванов Иван и Петров Пётр/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.chat.mentionInvite.add }));

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledTimes(2);
    });
    expect(apiMock).toHaveBeenCalledWith(`/tasks/${TASK_ID}/participants`, {
      method: 'POST',
      body: { userId: USER_1.id, role: 'observer' },
    });
    expect(apiMock).toHaveBeenCalledWith(`/tasks/${TASK_ID}/participants`, {
      method: 'POST',
      body: { userId: USER_2.id, role: 'observer' },
    });
    expect(toastSuccess).toHaveBeenCalledWith(ui.chat.mentionInvite.addedToast);
    expect(useMentionInviteStore.getState().invites[SCOPE]).toBeUndefined();
  });

  it('добавляет упомянутых наблюдателями в письмо одним батч-запросом', async () => {
    apiMock.mockResolvedValue({});
    useMentionInviteStore.getState().set(SCOPE, {
      entityType: 'letter',
      entityId: LETTER_ID,
      users: [USER_1],
      canInvite: true,
    });

    renderBanner();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.mentionInvite.add }));

    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(`/letters/${LETTER_ID}/participants`, {
        method: 'POST',
        body: { userIds: [USER_1.id], role: 'observer' },
      });
    });
    expect(toastSuccess).toHaveBeenCalledWith(ui.chat.mentionInvite.addedToast);
  });

  it('при ошибке секретного проекта показывает понятную причину и оставляет плашку', async () => {
    apiMock.mockRejectedValue(
      new ApiError(ErrorCode.PROJECT_TASK_MEMBERS_INVALID, 'secret project', 422),
    );
    useMentionInviteStore.getState().set(SCOPE, {
      entityType: 'task',
      entityId: TASK_ID,
      users: [USER_1],
      canInvite: true,
    });

    renderBanner();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.mentionInvite.add }));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(ui.chat.mentionInvite.secretProjectError);
    });
    expect(useMentionInviteStore.getState().invites[SCOPE]?.users).toEqual([USER_1]);
  });

  it('кнопка «Нет» закрывает плашку без сетевых запросов', () => {
    useMentionInviteStore.getState().set(SCOPE, {
      entityType: 'task',
      entityId: TASK_ID,
      users: [USER_1],
      canInvite: true,
    });

    renderBanner();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.mentionInvite.dismiss }));
    expect(apiMock).not.toHaveBeenCalled();
    expect(useMentionInviteStore.getState().invites[SCOPE]).toBeUndefined();
  });

  it('без права приглашения показывает подсказку и кнопку закрытия без «Добавить»', () => {
    useMentionInviteStore.getState().set(SCOPE, {
      entityType: 'letter',
      entityId: LETTER_ID,
      users: [USER_1],
      canInvite: false,
    });

    renderBanner();
    expect(screen.getByText(new RegExp(ui.chat.mentionInvite.noRightsLetter))).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.chat.mentionInvite.add })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ui.chat.mentionInvite.close }));
    expect(useMentionInviteStore.getState().invites[SCOPE]).toBeUndefined();
  });
});
