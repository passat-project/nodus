// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Permission, ui, type LetterDetail } from '@nodus/contracts';

import { useAuthStore } from '../../../../shared/auth-store.js';

vi.mock('../../api/letters-mutations.js', () => ({
  useUpdateLetter: () => ({ mutate: vi.fn() }),
}));

import { LetterAttachedRefsBlock } from './letter-attached-refs.js';

/** Создаёт минимальную фикстуру карточки письма для проверки прав блока «Приложенные письма». */
function makeLetter(patch: Partial<LetterDetail> = {}): LetterDetail {
  return {
    id: 'l-1',
    direction: 'outgoing',
    attachedRefs: [],
    access: {
      canEdit: true,
      canDeleteSpam: false,
      canJoin: false,
      isParticipant: true,
      canEditFiles: true,
      canUploadSignedScan: false,
      canReply: false,
      canInvite: true,
    },
    ...patch,
  } as unknown as LetterDetail;
}

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
});

describe('LetterAttachedRefsBlock (W1-06-2, #1920)', () => {
  it('автор черновика исходящего без `correspondence.register` не видит редактирования приложенных писем', () => {
    useAuthStore.setState({
      user: { id: 'u-author', permissions: [] } as never,
    });
    const { container } = render(<LetterAttachedRefsBlock letter={makeLetter()} />);
    // Пустой блок для пользователя без права регистрации скрыт целиком.
    expect(container.innerHTML).toBe('');

    // Если приложенные ссылки есть, они отображаются только для чтения без кнопки добавления.
    cleanup();
    render(
      <LetterAttachedRefsBlock
        letter={makeLetter({
          attachedRefs: [
            {
              id: 'r-1',
              number: '12/3',
              counterparty: { id: 'c-1', name: 'ООО Тест' },
              date: '2026-10-01',
            },
          ],
        })}
      />,
    );
    expect(screen.getByText(/12\/3/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.letters.attached.add })).toBeNull();
  });

  it('пользователь с правом `correspondence.register` и `access.canEdit` видит кнопку добавления', () => {
    useAuthStore.setState({
      user: { id: 'u-reg', permissions: [Permission.CORRESPONDENCE_REGISTER] } as never,
    });
    render(<LetterAttachedRefsBlock letter={makeLetter()} />);
    expect(screen.getByRole('button', { name: ui.letters.attached.add })).toBeTruthy();
  });
});
