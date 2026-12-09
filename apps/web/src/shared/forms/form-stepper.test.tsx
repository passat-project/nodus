// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  dialogWidthClass,
  FormStepperHeader,
  FormUnsavedCloseDialog,
  WindowWidthToggle,
} from './form-stepper.js';

describe('form-stepper (#468)', () => {
  afterEach(() => cleanup());

  it('dialogWidthClass различает normal/wide и мобильный fullscreen для многостраничных форм', () => {
    expect(dialogWidthClass('normal', false)).toContain('max-w-2xl');
    expect(dialogWidthClass('normal', false)).not.toContain('max-sm:h-[100dvh]');
    expect(dialogWidthClass('normal', true)).toContain('max-sm:h-[100dvh]');
    expect(dialogWidthClass('wide', false)).toContain('max-w-[1040px]');
    expect(dialogWidthClass('wide', false)).toContain('max-sm:h-[100dvh]');
  });

  it('WindowWidthToggle переключает ширину окна', () => {
    const onChange = vi.fn();
    render(<WindowWidthToggle value="normal" disabled={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: /Широкое/i }));
    expect(onChange).toHaveBeenCalledWith('wide');
  });

  it('FormStepperHeader скрывается при 1 странице и даёт вернуться только на пройденные шаги', () => {
    const onSelect = vi.fn();
    const { container, rerender } = render(
      <FormStepperHeader pages={[{ title: 'Шаг 1' }]} currentIndex={0} onSelectPage={onSelect} />,
    );
    expect(container.innerHTML).toBe('');

    rerender(
      <FormStepperHeader
        pages={[{ title: 'Основное' }, { label: 'Состав' }, { title: 'Исполнители' }]}
        currentIndex={1}
        onSelectPage={onSelect}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Основное/i }));
    expect(onSelect).toHaveBeenCalledWith(0);
    expect(
      (screen.getByRole('button', { name: /Исполнители/i }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('FormUnsavedCloseDialog вызывает onStay и onDiscard', () => {
    const onStay = vi.fn();
    const onDiscard = vi.fn();
    render(<FormUnsavedCloseDialog open onStay={onStay} onDiscard={onDiscard} />);
    fireEvent.click(screen.getByRole('button', { name: /Остаться/i }));
    expect(onStay).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Закрыть/i }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
});
