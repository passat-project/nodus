// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilterRule } from '@nodus/contracts';

import { RuleValueEditor } from './advanced-filter-rule-value.js';
import { FilterFieldControl } from './filter-field-control.js';
import type { FilterFieldDef, FilterOption, FilterValue } from './list-filters.js';

/**
 * Сквозной антирегрессионный страж каскадного выбора статусов (#1661):
 * работает БЕЗ моков `FilterMultiSelect`, `FilterCombobox` и `FilterCascadeMenu`,
 * чтобы любая подмена селекта в быстрой панели или «Расширенном фильтре»
 * немедленно роняла тест, если каскад «Тип → Статусы» перестал отображаться.
 */

const STAGE_OPTIONS: FilterOption[] = [
  { value: 'st-wait', label: 'Стандартный · Ожидает', group: 'Стандартный', shortLabel: 'Ожидает' },
  {
    value: 'st-review',
    label: 'Стандартный · На утверждении',
    group: 'Стандартный',
    shortLabel: 'На утверждении',
  },
  {
    value: 'kit-work',
    label: 'Разработка комплекта · В работе',
    group: 'Разработка комплекта',
    shortLabel: 'В работе',
  },
  { value: 'arch-1', label: 'Архивный статус' },
];

const STAGE_DEF: FilterFieldDef<unknown> = {
  id: 'stage',
  label: 'Статус',
  type: 'select',
  defaultVisible: true,
  options: STAGE_OPTIONS,
  match: () => true,
};

/** Управляемая строка быстрой панели фильтров для проверки полного цикла мультивыбора. */
function ControlledQuickStage({ onChangeSpy }: { onChangeSpy: (v: FilterValue) => void }) {
  const [value, setValue] = useState<FilterValue>(undefined);
  return (
    <FilterFieldControl
      def={STAGE_DEF}
      value={value}
      enhanced
      onChange={(next) => {
        setValue(next);
        onChangeSpy(next);
      }}
    />
  );
}

beforeEach(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(cleanup);

describe('Сквозной страж каскада «Тип → Статусы» без моков (#1661)', () => {
  it('быстрая панель (FilterFieldControl enhanced) открывает каскад статусов и поддерживает мультивыбор из разных типов', () => {
    const spy = vi.fn<(v: FilterValue) => void>();
    render(<ControlledQuickStage onChangeSpy={spy} />);

    fireEvent.click(screen.getByRole('button', { name: 'Статус' }));

    // Регрессия #1985: плоский список «Стандартный · Ожидает» не должен появляться при пустом поиске.
    expect(screen.queryByText('Стандартный · Ожидает')).toBeNull();
    expect(screen.getByRole('button', { name: /Стандартный/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Разработка комплекта/ })).toBeTruthy();

    // Выбираем статус из первого типа.
    fireEvent.mouseEnter(screen.getByRole('button', { name: /Стандартный/ }));
    fireEvent.click(screen.getByRole('option', { name: 'На утверждении' }));
    expect(spy).toHaveBeenLastCalledWith('st-review');

    // Не закрывая поповер, наводим на второй тип и добавляем второй статус.
    fireEvent.mouseEnter(screen.getByRole('button', { name: /Разработка комплекта/ }));
    fireEvent.click(screen.getByRole('option', { name: 'В работе' }));
    expect(spy).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'in',
      value: ['st-review', 'kit-work'],
    });
  });

  it('окно «Расширенный фильтр» (RuleValueEditor op=in) также открывает каскад «Тип → Статусы»', () => {
    const onChange = vi.fn();
    const rule: FilterRule = { kind: 'rule', field: 'stage', op: 'in', value: [] };
    render(<RuleValueEditor rule={rule} def={STAGE_DEF} disabled={false} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Статус' }));

    expect(screen.queryByText('Стандартный · Ожидает')).toBeNull();
    expect(screen.getByRole('button', { name: /Стандартный/ })).toBeTruthy();

    fireEvent.mouseEnter(screen.getByRole('button', { name: /Разработка комплекта/ }));
    fireEvent.click(screen.getByRole('option', { name: 'В работе' }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'stage',
      op: 'in',
      value: ['kit-work'],
    });
  });

  it('окно «Расширенный фильтр» (RuleValueEditor op=eq) открывает одиночный каскад «Тип → Статусы»', () => {
    const onChange = vi.fn();
    const rule: FilterRule = { kind: 'rule', field: 'stage', op: 'eq', value: undefined };
    render(<RuleValueEditor rule={rule} def={STAGE_DEF} disabled={false} onChange={onChange} />);

    fireEvent.click(screen.getByRole('textbox', { name: 'Статус' }));

    expect(screen.queryByText('Стандартный · Ожидает')).toBeNull();
    expect(screen.getByRole('button', { name: /Стандартный/ })).toBeTruthy();

    fireEvent.mouseEnter(screen.getByRole('button', { name: /Стандартный/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Ожидает' }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'stage',
      op: 'eq',
      value: 'st-wait',
    });
  });
});
