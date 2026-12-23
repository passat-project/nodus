// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, ui, type FilterOp, type FilterRule } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { AdvancedFilterRuleRow } from './advanced-filter-rule-row.js';
import type { FilterFieldDef } from './list-filters.js';

/** Набор полей всех поддерживаемых типов для проверки смены поля, оператора и редактора значения. */
const ALL_DEFS: FilterFieldDef<unknown>[] = [
  { id: 'title', label: 'Название', type: 'text', match: () => true },
  {
    id: 'stage',
    label: 'Статус',
    type: 'select',
    options: [
      { value: 'open', label: 'Открыта' },
      { value: 'done', label: 'Закрыта' },
    ],
    match: () => true,
  },
  {
    id: 'isUrgent',
    label: 'Срочно',
    type: 'select',
    booleanValue: true,
    options: [
      { value: 'true', label: 'Да' },
      { value: 'false', label: 'Нет' },
    ],
    match: () => true,
  },
  { id: 'assignee', label: 'Ответственный', type: 'person', match: () => true },
  {
    id: 'counterparty',
    label: 'Контрагент',
    type: 'entityRef',
    refKind: 'counterparty',
    match: () => true,
  },
  { id: 'deadline', label: 'Крайний срок', type: 'dateRange', match: () => true },
  { id: 'spent', label: 'Трудозатраты', type: 'numberRange', match: () => true },
];

/** Оборачивает `AdvancedFilterRuleRow` в обязательные провайдеры с поддержкой `rerender`. */
function renderRow(
  rule: FilterRule,
  onChange = vi.fn(),
  onRemove = vi.fn(),
  extra: Partial<Parameters<typeof AdvancedFilterRuleRow>[0]> = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const node = (r: FilterRule) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AdvancedFilterRuleRow
          rule={r}
          defs={ALL_DEFS}
          onChange={onChange}
          onRemove={onRemove}
          {...extra}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
  const res = render(node(rule));
  return {
    onChange,
    onRemove,
    rerenderRule: (next: FilterRule) => res.rerender(node(next)),
    ...res,
  };
}

/** Открывает Radix Select по индексу триггера (`0` — поле, `1` — оператор, `2` — пресет даты) и выбирает пункт. */
async function selectOption(comboboxIndex: number, optionLabel: string) {
  const triggers = screen.getAllByRole('combobox');
  const trigger = triggers[comboboxIndex]!;
  fireEvent.focus(trigger);
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const listbox = await screen.findByRole('listbox');
  fireEvent.click(within(listbox).getByText(optionLabel));
}

beforeEach(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => cleanup());

describe('AdvancedFilterRuleRow и RuleValueEditor (#1319)', () => {
  const ops = filtersStrings.operators;

  it('меняет поле и операторы для text (contains / empty / not_empty) и вызывает onRemove', async () => {
    const onChange = vi.fn();
    const onRemove = vi.fn();
    const { rerenderRule } = renderRow(
      { kind: 'rule', field: 'cf_title', op: 'contains', value: '' },
      onChange,
      onRemove,
      {
        fieldKeyMap: { title: 'cf_title', stage: 'cf_stage' },
        reverseKeyMap: { cf_title: 'title', cf_stage: 'stage' },
      },
    );

    const input = screen.getByPlaceholderText(filtersStrings.advanced.enterValue);
    fireEvent.change(input, { target: { value: 'Акт' } });
    expect(onChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'cf_title',
      op: 'contains',
      value: 'Акт',
    });

    await selectOption(1, ops.empty);
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'rule', field: 'cf_title', op: 'empty' });

    rerenderRule({ kind: 'rule', field: 'cf_title', op: 'not_empty' });
    expect(screen.getAllByText(ops.not_empty)).toHaveLength(2);

    await selectOption(0, 'Статус');
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'rule', field: 'cf_stage', op: 'eq' });

    fireEvent.click(screen.getByLabelText(filtersStrings.advanced.removeRule));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('поддерживает select (обычный и booleanValue: true), person и entityRef', async () => {
    const onChange = vi.fn();
    renderRow({ kind: 'rule', field: 'stage', op: 'eq' }, onChange);

    // Обычный select через FilterCombobox.
    fireEvent.click(screen.getByLabelText('Статус'));
    fireEvent.click(await screen.findByText('Открыта'));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'stage',
      op: 'eq',
      value: 'open',
    });
    cleanup();

    // select с booleanValue: true преобразует 'true' в boolean true.
    const onBoolChange = vi.fn();
    renderRow({ kind: 'rule', field: 'isUrgent', op: 'eq' }, onBoolChange);
    fireEvent.click(screen.getByLabelText('Срочно'));
    fireEvent.click(await screen.findByText('Да'));
    expect(onBoolChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'isUrgent',
      op: 'eq',
      value: true,
    });
    cleanup();

    // person и смена оператора (выбранные значения сохраняются при переключении in ↔ not_in).
    const onPersonChange = vi.fn();
    renderRow(
      { kind: 'rule', field: 'assignee', op: 'in', value: [{ kind: 'me' }] },
      onPersonChange,
    );
    expect(screen.getByRole('button', { name: 'Ответственный' })).toBeDefined();
    await selectOption(1, ops.not_in);
    expect(onPersonChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'assignee',
      op: 'not_in',
      value: [{ kind: 'me' }],
    });
    cleanup();

    // entityRef рендерит EntityRefFilterPicker и сменяет оператор с сохранением массива значений.
    const onRefChange = vi.fn();
    renderRow({ kind: 'rule', field: 'counterparty', op: 'in', value: [] }, onRefChange);
    expect(screen.getByRole('button', { name: 'Контрагент' })).toBeDefined();
    await selectOption(1, ops.not_in);
    expect(onRefChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'counterparty',
      op: 'not_in',
      value: [],
    });
  });

  it('поддерживает dateRange (eq, between, date_relative + last_n_days) и numberRange (between, gt)', async () => {
    const onDateChange = vi.fn();
    renderRow({ kind: 'rule', field: 'deadline', op: 'eq' }, onDateChange);

    // Точная дата через быстрый вариант «Сегодня».
    fireEvent.click(screen.getByRole('button', { name: 'Крайний срок' }));
    fireEvent.click(await screen.findByText(ui.common.dateToday));
    expect(onDateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ field: 'deadline', op: 'eq', value: expect.any(String) }),
    );

    // Смена оператора на between и проверка двух пикеров От/До.
    await selectOption(1, ops.between);
    expect(onDateChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'deadline',
      op: 'between',
      value: {},
    });
    cleanup();

    renderRow({ kind: 'rule', field: 'deadline', op: 'between', value: {} }, onDateChange);
    expect(
      screen.getByRole('button', { name: filtersStrings.panel.fromPlaceholder }),
    ).toBeDefined();
    expect(screen.getByRole('button', { name: filtersStrings.panel.toPlaceholder })).toBeDefined();

    // Смена на date_relative ставит last_n_days и даёт менять количество дней и пресет.
    await selectOption(1, ops.date_relative);
    expect(onDateChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'deadline',
      op: 'date_relative',
      value: { preset: 'last_n_days', days: 14 },
    });
    cleanup();

    renderRow(
      {
        kind: 'rule',
        field: 'deadline',
        op: 'date_relative',
        value: { preset: 'last_n_days', days: 14 },
      },
      onDateChange,
    );
    fireEvent.change(screen.getByDisplayValue('14'), { target: { value: '7' } });
    expect(onDateChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'deadline',
      op: 'date_relative',
      value: { preset: 'last_n_days', days: 7 },
    });
    await selectOption(2, filtersStrings.relativeDates.today);
    expect(onDateChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'deadline',
      op: 'date_relative',
      value: { preset: 'today' },
    });
    cleanup();

    // numberRange: between и gt.
    const onNumChange = vi.fn();
    renderRow({ kind: 'rule', field: 'spent', op: 'between', value: {} }, onNumChange);
    fireEvent.change(screen.getByPlaceholderText(filtersStrings.panel.fromPlaceholder), {
      target: { value: '10' },
    });
    expect(onNumChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'spent',
      op: 'between',
      value: { from: 10 },
    });
    fireEvent.change(screen.getByPlaceholderText(filtersStrings.panel.toPlaceholder), {
      target: { value: '20' },
    });
    expect(onNumChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'spent',
      op: 'between',
      value: { to: 20 },
    });
    cleanup();

    renderRow({ kind: 'rule', field: 'spent', op: 'gt' as FilterOp }, onNumChange);
    fireEvent.change(screen.getByPlaceholderText(filtersStrings.advanced.enterValue), {
      target: { value: '5' },
    });
    expect(onNumChange).toHaveBeenLastCalledWith({
      kind: 'rule',
      field: 'spent',
      op: 'gt',
      value: 5,
    });
  });
});
