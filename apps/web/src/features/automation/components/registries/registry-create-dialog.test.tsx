// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type Registry } from '@nodus/contracts';

const mutateAsync = vi.hoisted(() => vi.fn());

vi.mock('../../../../shared/registries/api/registries-api.js', () => ({
  useCreateRegistry: () => ({ mutateAsync, isPending: false }),
}));

import { RegistryCreateDialog } from './registry-create-dialog.js';

const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

const CREATED_FIXTURE: Registry = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Реестр задач',
  description: 'Описание',
  icon: null,
  color: null,
  titleFieldId: null,
  access: { view: EMPTY_RULE, create: EMPTY_RULE, edit: EMPTY_RULE, delete: EMPTY_RULE },
  form: { fields: [] },
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  viewer: { canView: true, canCreate: true, canEdit: true, canDelete: true, canManage: true },
};

afterEach(() => {
  cleanup();
  mutateAsync.mockReset();
});

describe('RegistryCreateDialog (#636)', () => {
  it('не отправляет форму с пустым именем и показывает подсказку', () => {
    const onClose = vi.fn();
    const onCreated = vi.fn();

    render(<RegistryCreateDialog open onClose={onClose} onCreated={onCreated} />);

    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    expect(screen.getByText(ui.registries.namePlaceholder)).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('создаёт реестр, сбрасывает поля, закрывает окно и вызывает onCreated', async () => {
    mutateAsync.mockResolvedValueOnce(CREATED_FIXTURE);
    const onClose = vi.fn();
    const onCreated = vi.fn();

    render(<RegistryCreateDialog open onClose={onClose} onCreated={onCreated} />);

    const nameInput = screen.getByLabelText(ui.registries.nameLabel) as HTMLInputElement;
    const descInput = screen.getByLabelText(ui.registries.descriptionLabel) as HTMLTextAreaElement;

    fireEvent.change(nameInput, { target: { value: '  Реестр задач  ' } });
    fireEvent.change(descInput, { target: { value: '  Описание  ' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith({
        name: 'Реестр задач',
        description: 'Описание',
      });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onCreated).toHaveBeenCalledWith(CREATED_FIXTURE);
    });
    expect(nameInput.value).toBe('');
    expect(descInput.value).toBe('');
  });

  it('показывает текст ошибки при падении запроса и сбрасывает ввод по отмене', async () => {
    mutateAsync.mockRejectedValueOnce(new Error('Дубликат имени'));
    const onClose = vi.fn();

    render(<RegistryCreateDialog open onClose={onClose} onCreated={vi.fn()} />);

    const nameInput = screen.getByLabelText(ui.registries.nameLabel) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Тест' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    await waitFor(() => {
      expect(screen.getByText('Дубликат имени')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(nameInput.value).toBe('');
    expect(screen.queryByText('Дубликат имени')).toBeNull();
  });
});
