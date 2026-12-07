// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ui } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RegistryAnnulDialog } from './registry-annul-dialog.js';

const mutateAsync = vi.fn();

vi.mock('../api/registries-api.js', () => ({
  useAnnulRegistryRow: () => ({ mutateAsync, isPending: false }),
}));

describe('RegistryAnnulDialog (#557)', () => {
  afterEach(() => cleanup());

  it('требует причину ≥ 3 символов, отправляет запрос аннулирования и обрабатывает ошибку', async () => {
    mutateAsync.mockReset();
    mutateAsync.mockResolvedValueOnce({ id: 'row-1' });
    const onClose = vi.fn();

    render(
      <RegistryAnnulDialog
        open
        registryId="reg-1"
        rowId="row-1"
        rowTitle="01-26"
        onClose={onClose}
      />,
    );

    const confirm = screen.getByRole('button', {
      name: ui.registries.annulConfirm,
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    const textarea = screen.getByLabelText(ui.registries.annulReasonLabel);
    fireEvent.change(textarea, { target: { value: 'Ош' } });
    expect(confirm.disabled).toBe(true);

    fireEvent.change(textarea, { target: { value: 'Ошибочный номер выпуска' } });
    expect(confirm.disabled).toBe(false);

    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        rowId: 'row-1',
        body: { reason: 'Ошибочный номер выпуска' },
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    // Ошибка мутации показывается в диалоге без закрытия.
    mutateAsync.mockRejectedValueOnce(new Error('Нет прав нормоконтроля'));
    fireEvent.change(textarea, { target: { value: 'Повторная попытка' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByText('Нет прав нормоконтроля')).toBeTruthy());
  });
});
