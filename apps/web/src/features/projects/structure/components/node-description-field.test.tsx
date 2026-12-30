// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NodeDescriptionField } from './node-description-field.js';

afterEach(cleanup);

vi.mock('../../../../shared/rich-text/rich-text-editor.js', () => ({
  RichTextEditor: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value: string;
    onChange: (v: string) => void;
    ariaLabel?: string;
  }) => (
    <textarea aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

vi.mock('../../../../shared/rich-text/rich-text-view.js', () => ({
  RichTextView: ({ markdown }: { markdown: string }) => <div>{markdown}</div>,
}));

describe('NodeDescriptionField (#2068)', () => {
  it('не рендерит пустой блок, если у пользователя нет права правки', () => {
    const { container } = render(
      <NodeDescriptionField
        nodeId="n-1"
        description=""
        canEdit={false}
        cancelSignal={0}
        onSave={vi.fn()}
        onEditingChange={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('открывает редактор, сохраняет описание и уведомляет о состоянии редактирования', () => {
    const onSave = vi.fn();
    const onEditingChange = vi.fn();
    render(
      <NodeDescriptionField
        nodeId="n-1"
        description=""
        canEdit={true}
        cancelSignal={0}
        onSave={onSave}
        onEditingChange={onEditingChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Добавить описание папки' }));
    expect(onEditingChange).toHaveBeenCalledWith(true);

    const textarea = screen.getByRole('textbox', { name: 'Описание' });
    fireEvent.change(textarea, { target: { value: 'НРР-2022 · стройка 244' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(onSave).toHaveBeenCalledWith('НРР-2022 · стройка 244');
  });

  it('сбрасывает редактор при внешнем сигнале Esc (cancelSignal)', () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <NodeDescriptionField
        nodeId="n-1"
        description="Исходное описание"
        canEdit={true}
        cancelSignal={0}
        onSave={onSave}
        onEditingChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText('Исходное описание'));
    expect(screen.getByRole('textbox', { name: 'Описание' })).toBeTruthy();

    rerender(
      <NodeDescriptionField
        nodeId="n-1"
        description="Исходное описание"
        canEdit={true}
        cancelSignal={1}
        onSave={onSave}
        onEditingChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole('textbox', { name: 'Описание' })).toBeNull();
    expect(onSave).not.toHaveBeenCalled();

    // Кнопка «Отмена» внутри редактора тоже закрывает правку без сохранения.
    fireEvent.click(screen.getByText('Исходное описание'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Описание' }), {
      target: { value: 'Черновик' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(screen.queryByRole('textbox', { name: 'Описание' })).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });
});
