// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeKind } from '@nodus/contracts';
import { projectColorSchema, ui } from '@nodus/contracts';

const updateMutate = vi.fn();
const archiveMutate = vi.fn();

vi.mock('../api/node-kinds-api.js', () => ({
  useUpdateNodeKind: () => ({ mutate: updateMutate }),
  useArchiveNodeKind: () => ({ mutate: archiveMutate }),
}));
vi.mock('./node-kind-form-section.js', () => ({
  NodeKindFormSection: ({ onSave }: { onSave: (form: unknown) => void }) => (
    <button type="button" onClick={() => onSave({ code: 'optional', fields: [] })}>
      save-form
    </button>
  ),
}));
vi.mock('./node-kind-capabilities-section.js', () => ({
  NodeKindCapabilitiesSection: ({ onToggle }: { onToggle: (caps: unknown) => void }) => (
    <button type="button" onClick={() => onToggle({ tasks: true, files: true, chat: false })}>
      save-caps
    </button>
  ),
}));

import { NodeKindPanel } from './node-kind-panel.js';

const KIND = {
  id: 'kind-1',
  name: 'Комплект',
  icon: 'folder',
  color: 'blue',
  archivedAt: null,
  form: { code: 'optional', fields: [] },
  capabilities: { tasks: true, files: true, chat: false },
} as unknown as NodeKind;

afterEach(() => {
  vi.useRealTimers();
  updateMutate.mockReset();
  archiveMutate.mockReset();
  cleanup();
});

describe('NodeKindPanel: удержание содержимого на закрытии и разделы (#1266)', () => {
  it('удерживает поля вида на время закрытия SidePanel и размонтирует после анимации', () => {
    vi.useFakeTimers();
    const { rerender, container } = render(
      <NodeKindPanel kind={null} canSetup canCreateField={false} onClose={vi.fn()} />,
    );
    expect(screen.queryByDisplayValue('Комплект')).toBeNull();

    rerender(<NodeKindPanel kind={KIND} canSetup canCreateField={false} onClose={vi.fn()} />);
    expect(screen.getByDisplayValue('Комплект')).not.toBeNull();

    // Закрываем панель: обёртка уходит в w-0, но поля остаются видимы во время анимации.
    rerender(<NodeKindPanel kind={null} canSetup canCreateField={false} onClose={vi.fn()} />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByDisplayValue('Комплект')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(screen.queryByDisplayValue('Комплект')).toBeNull();
  });

  it('не сбрасывает вложенный раздел в корень при закрытии, сбрасывает только при повторном открытии', () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <NodeKindPanel kind={KIND} canSetup canCreateField={false} onClose={vi.fn()} />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(ui.nodeKinds.panel.formSection) }),
    );
    expect(screen.getByRole('button', { name: 'save-form' })).not.toBeNull();

    // Закрытие: в течение 240 мс остаётся экран формы, а не перескок в корень.
    rerender(<NodeKindPanel kind={null} canSetup canCreateField={false} onClose={vi.fn()} />);
    expect(screen.getByText('save-form')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(screen.queryByText('save-form')).toBeNull();

    // Повторное открытие открывает корень панели.
    rerender(<NodeKindPanel kind={KIND} canSetup canCreateField={false} onClose={vi.fn()} />);
    expect(screen.getByDisplayValue('Комплект')).not.toBeNull();
  });

  it('обновляет атрибуты вида и переключает разделы формы и возможностей', () => {
    const { rerender } = render(
      <NodeKindPanel kind={KIND} canSetup canCreateField={false} onClose={vi.fn()} />,
    );

    const nameInput = screen.getByDisplayValue('Комплект');
    fireEvent.change(nameInput, { target: { value: 'Раздел' } });
    fireEvent.blur(nameInput);
    expect(updateMutate).toHaveBeenCalledWith({ id: 'kind-1', name: 'Раздел' });

    fireEvent.click(screen.getByRole('button', { name: ui.structure.iconNames.layers }));
    expect(updateMutate).toHaveBeenCalledWith({ id: 'kind-1', icon: 'layers' });

    const nextColor = projectColorSchema.options.find((c) => c !== 'blue')!;
    fireEvent.click(screen.getByRole('button', { name: ui.structure.colorNames[nextColor] }));
    expect(updateMutate).toHaveBeenCalledWith({ id: 'kind-1', color: nextColor });

    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.nodeKinds.panel.archive) }));
    expect(archiveMutate).toHaveBeenCalledWith({ id: 'kind-1', archived: true });

    // Раздел формы и сохранение.
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(ui.nodeKinds.panel.formSection) }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'save-form' }));
    expect(updateMutate).toHaveBeenCalledWith({
      id: 'kind-1',
      form: { code: 'optional', fields: [] },
    });

    // Назад в корень → раздел возможностей → сохранение.
    fireEvent.click(screen.getByRole('button', { name: ui.common.back }));
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(ui.nodeKinds.panel.capabilitiesSection) }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'save-caps' }));
    expect(updateMutate).toHaveBeenCalledWith({
      id: 'kind-1',
      capabilities: { tasks: true, files: true, chat: false },
    });

    // Восстановление из архива.
    fireEvent.click(screen.getByRole('button', { name: ui.common.back }));
    rerender(
      <NodeKindPanel
        kind={{ ...KIND, archivedAt: '2026-12-01T00:00:00.000Z' } as unknown as NodeKind}
        canSetup
        canCreateField={false}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.nodeKinds.panel.restore) }));
    expect(archiveMutate).toHaveBeenCalledWith({ id: 'kind-1', archived: false });
  });
});
