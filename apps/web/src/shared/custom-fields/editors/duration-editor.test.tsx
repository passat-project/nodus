// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';

import { DurationEditor } from './duration-editor.js';

afterEach(cleanup);

const DEF = {
  id: '00000000-0000-4000-8000-0000000000cf',
  name: 'Длительность проверки',
  type: 'duration',
} as CustomFieldDefinition;

describe('DurationEditor: кастомное поле «Продолжительность» (#1265)', () => {
  it('inline: принимает «2ч 45м» и «2» (часы), не стирает неверный ввод', () => {
    const onCommit = vi.fn();
    render(
      <DurationEditor
        definition={DEF}
        value={90}
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: DEF.name }));
    const input = screen.getByLabelText(DEF.name) as HTMLInputElement;
    expect(input.value).toBe('1:30');

    // Неверный ввод держит текст и показывает ошибку без коммита.
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe('abc');
    expect(screen.getByRole('alert')).toBeTruthy();

    // Русская составная запись сохраняется в целых минутах.
    fireEvent.change(input, { target: { value: '2ч 45м' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(165);
  });

  it('form: голое число трактуется как часы, Enter без правки не шлёт commit, очистка шлёт null', () => {
    const onCommit = vi.fn();
    render(
      <DurationEditor
        definition={DEF}
        value={120}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={onCommit}
      />,
    );

    const input = screen.getByLabelText(DEF.name) as HTMLInputElement;
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '24' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(1440);

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(null);
  });
});
