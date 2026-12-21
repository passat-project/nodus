// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { LayoutInputs } from './builder-field-settings.js';
import { patchField, type BuilderItem } from './builder-model.js';

const b = ui.forms.builder;

/** Контролируемая обёртка, повторяющая раундтрип через `patchField` с `.trim()`. */
function Harness({
  initialLabel = null,
  initialHint = null,
}: {
  initialLabel?: string | null;
  initialHint?: string | null;
}) {
  const [items, setItems] = useState<BuilderItem<Record<string, never>>[]>([
    {
      kind: 'field',
      key: 'deadline',
      label: initialLabel,
      hint: initialHint,
      width: 'full',
      extra: {},
    },
  ]);
  const field = items[0]!;
  if (field.kind !== 'field') return null;
  return (
    <>
      <LayoutInputs
        label={field.label}
        hint={field.hint}
        defaultLabel="Срок"
        readOnly={false}
        onChange={(patch) => setItems((prev) => patchField(prev, 'deadline', patch))}
      />
      <button
        type="button"
        onClick={() =>
          setItems((prev) => patchField(prev, 'deadline', { label: 'Сброс', hint: 'Новая' }))
        }
      >
        reset
      </button>
      <output data-testid="stored-label">{field.label ?? ''}</output>
      <output data-testid="stored-hint">{field.hint ?? ''}</output>
    </>
  );
}

afterEach(cleanup);

describe('LayoutInputs: ввод пробелов в псевдониме и подсказке (#1379)', () => {
  it('сохраняет пробел в конце псевдонима и подсказки при наборе, а на blur обрезает края', () => {
    render(<LayoutInputsHarness />);
    const labelInput = screen.getByLabelText(b.label) as HTMLInputElement;
    const hintInput = screen.getByLabelText(b.hint) as HTMLInputElement;

    // Вводим слово с хвостовым пробелом — модель сохраняет ввод как набран,
    // финальный trim делает сериализатор формы (#1379, #1544).
    fireEvent.change(labelInput, { target: { value: 'Дата ' } });
    expect(labelInput.value).toBe('Дата ');
    expect(screen.getByTestId('stored-label').textContent).toBe('Дата ');

    // Продолжаем ввод второго слова после пробела.
    fireEvent.change(labelInput, { target: { value: 'Дата сдачи ' } });
    expect(labelInput.value).toBe('Дата сдачи ');
    expect(screen.getByTestId('stored-label').textContent).toBe('Дата сдачи ');

    // Потеря фокуса аккуратно убирает краевой пробел из поля ввода.
    fireEvent.blur(labelInput);
    expect(labelInput.value).toBe('Дата сдачи');

    // То же для подсказки поля.
    fireEvent.change(hintInput, { target: { value: 'Укажите ' } });
    expect(hintInput.value).toBe('Укажите ');
    expect(screen.getByTestId('stored-hint').textContent).toBe('Укажите ');
    fireEvent.change(hintInput, { target: { value: 'Укажите срок ' } });
    expect(hintInput.value).toBe('Укажите срок ');
    fireEvent.blur(hintInput);
    expect(hintInput.value).toBe('Укажите срок');
    expect(screen.getByTestId('stored-hint').textContent).toBe('Укажите срок');
  });

  it('внешний сброс значения обновляет поле ввода поверх локального буфера', () => {
    render(<Harness initialLabel="Исходное" />);
    const labelInput = screen.getByLabelText(b.label) as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: 'Черновик ' } });
    expect(labelInput.value).toBe('Черновик ');

    fireEvent.click(screen.getByRole('button', { name: 'reset' }));
    expect(labelInput.value).toBe('Сброс');
  });
});

function LayoutInputsHarness() {
  return <Harness />;
}
