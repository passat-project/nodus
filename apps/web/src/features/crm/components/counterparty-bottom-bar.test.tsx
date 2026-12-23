// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  canManage: true,
  setArchived: vi.fn(),
  remove: vi.fn(),
  closeCard: vi.fn(),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useCloseCard: () => h.closeCard,
}));
vi.mock('../../../shared/counterparties/queries.js', () => ({
  useCounterpartyCard: () => ({ data: { id: 'cp-1', shortName: 'ООО Тест' } }),
}));
vi.mock('../../../shared/counterparties/use-crm-permissions.js', () => ({
  useCanManageCounterparties: () => h.canManage,
}));
vi.mock('../api/counterparty-edit.js', () => ({
  useSetCounterpartyArchived: () => ({ isPending: false, mutate: h.setArchived }),
  useDeleteCounterparty: () => ({ isPending: false, mutate: h.remove }),
}));
vi.mock('./counterparty-form-dialog.js', () => ({
  CounterpartyFormDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="cp-form-dialog" /> : null,
}));

import { ActionBarCompactProvider } from '../../../shared/ui/entity-card/action-bar-compact.js';
import { CounterpartyBottomBar } from './counterparty-bottom-bar.js';

/** Проверка нижнего бара действий карточки контрагента (#1283). */
describe('CounterpartyBottomBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.canManage = true;
  });

  afterEach(cleanup);

  it('без права управления скрывает кнопки, а для архива показывает подсказку', () => {
    h.canManage = false;
    const { rerender, container } = render(
      <CounterpartyBottomBar counterpartyId="cp-1" archived={false} />,
    );
    expect(container.textContent).toBe('');

    rerender(<CounterpartyBottomBar counterpartyId="cp-1" archived />);
    expect(screen.getByText(ui.counterparties.archivedHint)).toBeTruthy();
  });

  it('для активного контрагента открывает редактирование, архивирование и удаление', () => {
    render(<CounterpartyBottomBar counterpartyId="cp-1" archived={false} />);

    // Редактирование
    fireEvent.click(screen.getByRole('button', { name: ui.counterparties.edit }));
    expect(screen.getByTestId('cp-form-dialog')).toBeTruthy();

    // Подтверждение архивации и отмена/подтверждение
    fireEvent.click(screen.getByRole('button', { name: ui.counterparties.archive }));
    expect(screen.getByText('ООО Тест')).toBeTruthy();
    const cancelArchive = screen.getByRole('button', { name: ui.common.cancel });
    fireEvent.click(cancelArchive);

    fireEvent.click(screen.getByRole('button', { name: ui.counterparties.archive }));
    const archiveButtons = screen.getAllByRole('button', { name: ui.counterparties.archive });
    fireEvent.click(archiveButtons.at(-1)!);
    expect(h.setArchived).toHaveBeenCalledWith(
      { id: 'cp-1', archived: true },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    const archiveOpts = h.setArchived.mock.calls[0]?.[1] as { onSuccess: () => void };
    act(() => archiveOpts.onSuccess());

    // Подтверждение удаления и закрытие карточки
    fireEvent.click(screen.getByRole('button', { name: ui.counterparties.delete }));
    expect(screen.getByText('ООО Тест')).toBeTruthy();
    const cancelDelete = screen.getByRole('button', { name: ui.common.cancel });
    fireEvent.click(cancelDelete);

    fireEvent.click(screen.getByRole('button', { name: ui.counterparties.delete }));
    const deleteButtons = screen.getAllByRole('button', { name: ui.counterparties.delete });
    fireEvent.click(deleteButtons.at(-1)!);
    expect(h.remove).toHaveBeenCalledWith(
      'cp-1',
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    const removeOpts = h.remove.mock.calls[0]?.[1] as { onSuccess: () => void };
    act(() => removeOpts.onSuccess());
    expect(h.closeCard).toHaveBeenCalledTimes(1);
  });

  it('для архивного контрагента вызывает восстановление', () => {
    render(<CounterpartyBottomBar counterpartyId="cp-1" archived />);
    fireEvent.click(screen.getByRole('button', { name: ui.counterparties.restore }));
    expect(h.setArchived).toHaveBeenCalledWith({ id: 'cp-1', archived: false });
  });

  it('в компактном режиме вторичные кнопки — иконки с подсказками, главная остаётся полной (#1539)', () => {
    render(
      <ActionBarCompactProvider compact>
        <CounterpartyBottomBar counterpartyId="cp-1" archived={false} />
      </ActionBarCompactProvider>,
    );
    const edit = screen.getByRole('button', { name: ui.counterparties.edit });
    expect(edit.textContent).toContain(ui.counterparties.edit);
    expect(edit.getAttribute('data-action-primary')).toBe('');

    const archive = screen.getByRole('button', { name: ui.counterparties.archive });
    expect(archive.textContent).toBe('');
    expect(archive.getAttribute('title')).toBe(ui.counterparties.archive);

    const remove = screen.getByRole('button', { name: ui.counterparties.delete });
    expect(remove.textContent).toBe('');
    expect(remove.getAttribute('title')).toBe(ui.counterparties.delete);
  });
});
