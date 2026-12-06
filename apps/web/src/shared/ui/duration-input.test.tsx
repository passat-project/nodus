// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { DurationDraftInput } from './duration-draft-input.js';
import { DurationInput } from './duration-input.js';

afterEach(cleanup);

describe('DurationInput: умный ввод длительности (#1265)', () => {
  it('при фокусе на пустом поле показывает быстрые пресеты и сохраняет выбранный кликом', () => {
    const onCommit = vi.fn();
    render(<DurationInput value={null} onCommit={onCommit} ariaLabel={ui.tasks.plannedTime} />);
    const input = screen.getByLabelText(ui.tasks.plannedTime) as HTMLInputElement;

    fireEvent.focus(input);
    expect(screen.getByText(ui.duration.presetsTitle)).toBeTruthy();
    expect(screen.getByText(ui.duration.formatsHint)).toBeTruthy();

    const preset2h = screen.getByRole('option', { name: /2 ч/ });
    fireEvent.mouseDown(preset2h);
    fireEvent.click(preset2h);

    expect(onCommit).toHaveBeenCalledWith(120);
    expect(input.value).toBe('2 ч');
  });

  it('позволяет выбрать пресет клавиатурой (ArrowDown / ArrowUp + Enter)', () => {
    const onCommit = vi.fn();
    render(<DurationInput value={null} onCommit={onCommit} ariaLabel={ui.tasks.plannedTime} />);
    const input = screen.getByLabelText(ui.tasks.plannedTime);

    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onCommit).toHaveBeenCalledWith(30);
  });

  it('для голого числа «24» позволяет переключиться стрелкой на «24 ч»', () => {
    const onCommit = vi.fn();
    render(<DurationInput value={null} onCommit={onCommit} ariaLabel={ui.tasks.plannedTime} />);
    const input = screen.getByLabelText(ui.tasks.plannedTime);

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '24' } });
    expect(screen.getByText(ui.duration.variantsTitle)).toBeTruthy();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onCommit).toHaveBeenCalledWith(1440);
  });

  it('для «1.30» предлагает альтернативу «как 1:30» и применяет её по клику', () => {
    const onCommit = vi.fn();
    render(<DurationInput value={null} onCommit={onCommit} ariaLabel={ui.tasks.plannedTime} />);
    const input = screen.getByLabelText(ui.tasks.plannedTime) as HTMLInputElement;

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '1.30' } });

    const clockOption = screen.getByRole('option', { name: /1 ч 30 м/ });
    fireEvent.mouseDown(clockOption);
    fireEvent.click(clockOption);

    expect(onCommit).toHaveBeenCalledWith(90);
    expect(input.value).toBe('1 ч 30 м');
  });

  it('показывает живой предпросмотр составной записи «2 часа 45 минут» и пояснение для «1д»', () => {
    const onCommit = vi.fn();
    render(<DurationInput value={null} onCommit={onCommit} ariaLabel={ui.tasks.plannedTime} />);
    const input = screen.getByLabelText(ui.tasks.plannedTime);

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '2 часа 45 минут' } });
    expect(screen.getByText('2 ч 45 м')).toBeTruthy();

    fireEvent.change(input, { target: { value: '1д' } });
    expect(screen.getByText(ui.duration.workdayNote)).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(480);
  });

  it('при ошибке (секунды, >59 мин, мусор) не стирает текст и объясняет точную причину', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(
      <DurationInput
        value={60}
        onCommit={onCommit}
        onCancel={onCancel}
        ariaLabel={ui.tasks.plannedTime}
        errorPlacement="inline"
      />,
    );
    const input = screen.getByLabelText(ui.tasks.plannedTime) as HTMLInputElement;

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '30с' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe('30с');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe(ui.duration.errorSecondsUnsupported);

    fireEvent.change(input, { target: { value: '1:75' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toBe(ui.duration.errorMinutesOverflow);

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('1 ч');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('синхронизирует внешнее изменение value, когда поле не в фокусе', () => {
    const onCommit = vi.fn();
    const { rerender } = render(
      <DurationInput value={60} onCommit={onCommit} ariaLabel={ui.tasks.plannedTime} />,
    );
    const input = screen.getByLabelText(ui.tasks.plannedTime) as HTMLInputElement;
    expect(input.value).toBe('1 ч');

    rerender(<DurationInput value={150} onCommit={onCommit} ariaLabel={ui.tasks.plannedTime} />);
    expect(input.value).toBe('2 ч 30 м');
  });

  it('в постоянной форме не теряет ввод на blur после пресета, Enter и Escape без повторного focus', () => {
    const onCommit = vi.fn();
    render(<DurationInput value={null} onCommit={onCommit} ariaLabel={ui.tasks.plannedTime} />);
    const input = screen.getByLabelText(ui.tasks.plannedTime);

    // 1. Клик по пресету → правка текста без повторного focus → blur сохраняет новое значение.
    fireEvent.focus(input);
    const preset1h = screen.getByRole('option', { name: /1 ч/ });
    fireEvent.mouseDown(preset1h);
    fireEvent.click(preset1h);
    expect(onCommit).toHaveBeenLastCalledWith(60);

    fireEvent.change(input, { target: { value: '2ч 30м' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith(150);

    // 2. Enter → правка текста без повторного focus → blur сохраняет новое значение.
    fireEvent.change(input, { target: { value: '1ч' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenLastCalledWith(60);

    fireEvent.change(input, { target: { value: '45м' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith(45);

    // 3. Escape → правка текста без повторного focus → blur сохраняет новое значение.
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.change(input, { target: { value: '3ч' } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith(180);

    // 4. Немедленный blur сразу после клика по пресету (без нового ввода) не дублирует onCommit.
    onCommit.mockClear();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '' } });
    const preset2h = screen.getByRole('option', { name: /2 ч/ });
    fireEvent.mouseDown(preset2h);
    fireEvent.click(preset2h);
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(120);
  });
});

describe('DurationDraftInput: поле списания времени с подсказками (#1265)', () => {
  it('подставляет пресет кликом и вариант стрелками + Enter', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <DurationDraftInput value="" onChange={onChange} ariaLabel={ui.tasks.timeAdd} />,
    );
    const input = screen.getByLabelText(ui.tasks.timeAdd);

    fireEvent.focus(input);
    const preset15m = screen.getByRole('option', { name: /15 м/ });
    fireEvent.mouseDown(preset15m);
    fireEvent.click(preset15m);
    expect(onChange).toHaveBeenCalledWith('15 м');

    rerender(<DurationDraftInput value="2" onChange={onChange} ariaLabel={ui.tasks.timeAdd} />);
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('2 м');

    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
