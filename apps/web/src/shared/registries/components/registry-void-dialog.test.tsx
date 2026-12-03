// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { RegistryVoidDialog } from './registry-void-dialog.js';

const mutateAsync = vi.fn();

vi.mock('../api/registries-api.js', () => ({
  useVoidRegistryRow: () => ({
    mutateAsync,
    isPending: false,
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RegistryVoidDialog (#636)', () => {
  it('не отправляет аннулирование с пустой причиной и показывает подсказку', async () => {
    const onClose = vi.fn();
    render(
      <RegistryVoidDialog
        open
        registryId="11111111-1111-4111-8111-111111111111"
        rowId="22222222-2222-4222-8222-222222222222"
        rowTitle="Строка №1"
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.registries.voidConfirm }));

    expect(await screen.findByText(ui.registries.voidReasonPlaceholder)).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('отправляет обрезанную причину и закрывает диалог после успеха', async () => {
    mutateAsync.mockResolvedValueOnce({});
    const onClose = vi.fn();
    render(
      <RegistryVoidDialog
        open
        registryId="11111111-1111-4111-8111-111111111111"
        rowId="22222222-2222-4222-8222-222222222222"
        rowTitle="Строка №1"
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByLabelText(ui.registries.voidReasonLabel), {
      target: { value: '  Ошибочный дубль  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.registries.voidConfirm }));

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith({
        rowId: '22222222-2222-4222-8222-222222222222',
        body: { reason: 'Ошибочный дубль' },
      });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
