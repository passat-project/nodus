// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, ui } from '@nodus/contracts';

vi.mock('../ui/subject-picker/subject-picker-popover.js', () => ({
  SubjectPicker: (p: {
    ariaLabel?: string;
    onChange: (t: unknown[], l: Record<string, string>) => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => p.onChange([{ kind: 'me' }], { me: 'Я' })}
      >{`pick-actor:${p.ariaLabel}`}</button>
      <button
        type="button"
        onClick={() => p.onChange([], {})}
      >{`clear-actor:${p.ariaLabel}`}</button>
    </div>
  ),
}));

vi.mock('./entity-ref-filter-picker.js', () => ({
  EntityRefFilterPicker: (p: {
    ariaLabel: string;
    onChange: (ids: string[], l: Record<string, string>) => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => p.onChange(['ref-1'], { 'ref-1': 'Контрагент' })}
      >{`pick-ref:${p.ariaLabel}`}</button>
      <button type="button" onClick={() => p.onChange([], {})}>{`clear-ref:${p.ariaLabel}`}</button>
    </div>
  ),
}));

vi.mock('../ui/date-time-picker.js', () => ({
  DateTimePicker: (p: { ariaLabel: string; onChange: (d: Date | null) => void }) => (
    <div>
      <button
        type="button"
        onClick={() => p.onChange(new Date(2026, 4, 15))}
      >{`set-date:${p.ariaLabel}`}</button>
      <button type="button" onClick={() => p.onChange(null)}>{`clear-date:${p.ariaLabel}`}</button>
    </div>
  ),
}));

vi.mock('./filter-combobox.js', () => ({
  FilterCombobox: (p: { ariaLabel: string; onChange: (v: string | undefined) => void }) => (
    <div>
      <button type="button" onClick={() => p.onChange('opt-1')}>{`pick-opt:${p.ariaLabel}`}</button>
      <button
        type="button"
        onClick={() => p.onChange(undefined)}
      >{`clear-opt:${p.ariaLabel}`}</button>
    </div>
  ),
}));

vi.mock('./filter-multi-select.js', () => ({
  FilterMultiSelect: (p: {
    ariaLabel: string;
    values: readonly string[];
    onChange: (v: string[]) => void;
  }) => (
    <button
      type="button"
      data-vals={p.values.join(',')}
      onClick={() => p.onChange(['opt-1', 'opt-2'])}
    >
      {`pick-m2:${p.ariaLabel}`}
    </button>
  ),
}));

import { FilterFieldControl } from './filter-field-control.js';
import type { FilterFieldDef, FilterValue } from './list-filters.js';

/** Управляемая обёртка над `FilterFieldControl`, синхронизирующая `value` как в поповере. */
function ControlledField({
  def,
  initial,
  enhanced = false,
  onChangeSpy,
  onHide,
}: {
  def: FilterFieldDef<unknown>;
  initial?: FilterValue;
  enhanced?: boolean;
  onChangeSpy: (v: FilterValue) => void;
  onHide?: () => void;
}) {
  const [value, setValue] = useState<FilterValue>(initial);
  return (
    <FilterFieldControl
      def={def}
      value={value}
      enhanced={enhanced}
      onHide={onHide}
      onChange={(next) => {
        setValue(next);
        onChangeSpy(next);
      }}
    />
  );
}

/** Выбирает пункт в открытом Radix Select по его текстовой подписи. */
async function selectRadixOption(label: string) {
  const trigger = screen.getByRole('combobox');
  fireEvent.focus(trigger);
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const listbox = await screen.findByRole('listbox');
  fireEvent.click(within(listbox).getByText(label));
}

beforeEach(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => cleanup());

describe('FilterFieldControl: базовые и расширенные контролы', () => {
  it('toggle переключает значение относительно defaultChecked', () => {
    const spy = vi.fn();
    const def: FilterFieldDef<unknown> = {
      id: 'layer',
      label: 'Слой отпусков',
      type: 'toggle',
      defaultChecked: true,
      dotClassName: 'bg-primary',
      match: () => true,
    };
    render(<ControlledField def={def} onChangeSpy={spy} />);
    const cb = screen.getByRole('checkbox', { name: 'Слой отпусков' });
    fireEvent.click(cb);
    expect(spy).toHaveBeenLastCalledWith('hide');
    fireEvent.click(cb);
    expect(spy).toHaveBeenLastCalledWith(undefined);
  });

  it('person (enhanced) и onHide управляют токенами, операторами и скрытием', async () => {
    const spy = vi.fn<(v: FilterValue) => void>();
    const onHide = vi.fn();
    const def: FilterFieldDef<unknown> = {
      id: 'assignee',
      label: 'Исполнитель',
      type: 'person',
      match: () => true,
    };
    render(<ControlledField def={def} initial="me" enhanced onChangeSpy={spy} onHide={onHide} />);
    fireEvent.click(screen.getByText('pick-actor:Исполнитель'));
    expect(spy).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'in',
      value: [{ kind: 'me' }],
      labels: { me: 'Я' },
    });
    await selectRadixOption(filtersStrings.shortOperators.not_in);
    expect(spy).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'not_in',
      value: [{ kind: 'me' }],
      labels: { me: 'Я' },
    });
    await selectRadixOption(filtersStrings.shortOperators.empty);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'empty' });
    fireEvent.click(screen.getByLabelText(`${filtersStrings.panel.hideField}: Исполнитель`));
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('entityRef и select обрабатывают операторы и closedSlice', async () => {
    const spy = vi.fn();
    const cpDef: FilterFieldDef<unknown> = {
      id: 'cp',
      label: 'Контрагент',
      type: 'entityRef',
      refKind: 'counterparty',
      match: () => true,
    };
    const r1 = render(<ControlledField def={cpDef} initial="ref-0" enhanced onChangeSpy={spy} />);
    fireEvent.click(screen.getByText('pick-ref:Контрагент'));
    expect(spy).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'in',
      value: ['ref-1'],
      labels: { 'ref-1': 'Контрагент' },
    });
    fireEvent.click(screen.getByText('clear-ref:Контрагент'));
    expect(spy).toHaveBeenLastCalledWith(undefined);
    await selectRadixOption(filtersStrings.shortOperators.not_empty);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'not_empty' });
    r1.unmount();

    const sliceDef: FilterFieldDef<unknown> = {
      id: 'closedSlice',
      label: 'Завершённые',
      type: 'select',
      options: [{ value: '14', label: '14 дн.' }],
      match: () => true,
    };
    const r2 = render(<ControlledField def={sliceDef} initial="14" enhanced onChangeSpy={spy} />);
    await selectRadixOption(ui.filters.any);
    expect(spy).toHaveBeenLastCalledWith(undefined);
    r2.unmount();

    const selDef: FilterFieldDef<unknown> = {
      id: 'stage',
      label: 'Стадия',
      type: 'select',
      options: [],
      match: () => true,
    };
    render(
      <ControlledField
        def={selDef}
        initial={{ __cond: true, op: 'in', value: ['s1', 's2', 's3'] }}
        enhanced
        onChangeSpy={spy}
      />,
    );
    expect(screen.getByText('pick-m2:Стадия').getAttribute('data-vals')).toBe('s1,s2,s3');
    await selectRadixOption(filtersStrings.shortOperators.not_in);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'not_in', value: ['s1', 's2', 's3'] });
  });

  it('dateRange работает во всех режимах EnhancedDateControl', async () => {
    const spy = vi.fn();
    const def: FilterFieldDef<unknown> = {
      id: 'deadline',
      label: 'Срок',
      type: 'dateRange',
      match: () => true,
    };
    render(<ControlledField def={def} enhanced onChangeSpy={spy} />);
    fireEvent.click(screen.getByText(`set-date:Срок: ${ui.filters.dateTo}`));
    expect(spy).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'between',
      value: { to: '2026-05-15' },
    });
    await selectRadixOption(filtersStrings.relativeDates.today);
    expect(spy).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'date_relative',
      value: { preset: 'today' },
    });
    await selectRadixOption(filtersStrings.relativeDates.last_n_days);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '30' } });
    expect(spy).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'date_relative',
      value: { preset: 'last_n_days', days: 30 },
    });
    await selectRadixOption(filtersStrings.panel.exactDate);
    fireEvent.click(screen.getByText('set-date:Срок'));
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'eq', value: '2026-05-15' });
  });

  it('удерживает draftOp на пустых полях и скрывает оператор при simpleOnly', async () => {
    const spy = vi.fn();
    const personDef: FilterFieldDef<unknown> = {
      id: 'p',
      label: 'Автор',
      type: 'person',
      match: () => true,
    };
    const rPer = render(<ControlledField def={personDef} enhanced onChangeSpy={spy} />);
    await selectRadixOption(filtersStrings.shortOperators.not_in);
    fireEvent.click(screen.getByText('pick-actor:Автор'));
    expect(spy).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'not_in',
      value: [{ kind: 'me' }],
      labels: { me: 'Я' },
    });
    rPer.unmount();

    const numDef: FilterFieldDef<unknown> = {
      id: 'sum',
      label: 'Сумма',
      type: 'numberRange',
      match: () => true,
    };
    const rNum = render(<ControlledField def={numDef} enhanced onChangeSpy={spy} />);
    await selectRadixOption(filtersStrings.shortOperators.gt);
    expect(screen.queryByPlaceholderText(filtersStrings.panel.fromPlaceholder)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(filtersStrings.advanced.enterValue), {
      target: { value: '25' },
    });
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'gt', value: 25 });
    rNum.unmount();

    const simpleDef: FilterFieldDef<unknown> = {
      id: 'role',
      label: 'Роль',
      type: 'select',
      simpleOnly: true,
      match: () => true,
    };
    render(<ControlledField def={simpleDef} enhanced onChangeSpy={spy} />);
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByText('pick-opt:Роль'));
    expect(spy).toHaveBeenLastCalledWith('opt-1');
  });
});
