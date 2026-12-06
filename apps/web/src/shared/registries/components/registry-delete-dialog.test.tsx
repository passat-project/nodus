// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mutateAsync = vi.fn();

vi.mock('../api/registries-api.js', () => ({
  useDeleteRegistryRow: () => ({
    mutateAsync,
    isPending: false,
  }),
}));

import { RegistryDeleteDialog } from './registry-delete-dialog.js';

afterEach(() => {
  cleanup();
  mutateAsync.mockReset();
});

describe('RegistryDeleteDialog (#636)', () => {
  it('подтверждает удаление строки и вызывает мутацию удаления', async () => {
    mutateAsync.mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    render(
      <RegistryDeleteDialog
        open
        registryId="11111111-1111-4111-8111-111111111111"
        rowId="22222222-2222-4222-8222-222222222222"
        rowTitle="01-26"
        onClose={onClose}
      />,
    );

    expect(screen.getByText(ui.registries.deleteRowTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.registries.deleteConfirm }));

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222');
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
