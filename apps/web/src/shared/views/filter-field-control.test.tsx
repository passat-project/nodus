// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, ui } from '@nodus/contracts';

vi.mock('../ui/subject-picker/subject-picker-popover.js', () => ({
  /** Стаб выборщика субъектов: позволяет выбрать или очистить токен в тесте. */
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
  /** Стаб пикера ссылочных сущностей. */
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
  /** Стаб календаря для детерминированной передачи даты. */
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
  /** Стаб комбобокса для поля селекта. */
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

import { FilterFieldControl } from './filter-field-control.js';
import type { FilterFieldDef, FilterValue } from './list-filters.js';

/** Управляемая обёртка над `FilterFieldControl`, синхронизирующая `value` как в реальном поповере. */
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

describe('FilterFieldControl: toggle, hide, person, entityRef', () => {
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

  it('entityRef обрабатывает выбор ссылок, очистку и оператор not_empty', async () => {
    const spy = vi.fn();
    const def: FilterFieldDef<unknown> = {
      id: 'cp',
      label: 'Контрагент',
      type: 'entityRef',
      refKind: 'counterparty',
      match: () => true,
    };
    render(<ControlledField def={def} initial="ref-0" enhanced onChangeSpy={spy} />);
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
  });
});

describe('FilterFieldControl: select, closedSlice, dateRange, numberRange, text', () => {
  it('select и closedSlice поддерживают оба режима enhanced и операторы', async () => {
    const spy = vi.fn();
    const sliceDef: FilterFieldDef<unknown> = {
      id: 'closedSlice',
      label: 'Завершённые',
      type: 'select',
      options: [{ value: '14', label: '14 дн.' }],
      match: () => true,
    };
    const { unmount } = render(
      <ControlledField def={sliceDef} initial="14" enhanced onChangeSpy={spy} />,
    );
    await selectRadixOption(ui.filters.any);
    expect(spy).toHaveBeenLastCalledWith(undefined);
    unmount();

    const selDef: FilterFieldDef<unknown> = {
      id: 'stage',
      label: 'Стадия',
      type: 'select',
      options: [],
      match: () => true,
    };
    const r = render(<ControlledField def={selDef} enhanced={false} onChangeSpy={spy} />);
    fireEvent.click(screen.getByText('pick-opt:Стадия'));
    expect(spy).toHaveBeenLastCalledWith('opt-1');
    r.unmount();

    render(<ControlledField def={selDef} initial="opt-1" enhanced onChangeSpy={spy} />);
    await selectRadixOption(filtersStrings.shortOperators.ne);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'ne', value: 'opt-1' });
    await selectRadixOption(filtersStrings.shortOperators.empty);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'empty' });
  });

  it('dateRange работает в простом режиме и во всех режимах EnhancedDateControl', async () => {
    const spy = vi.fn();
    const def: FilterFieldDef<unknown> = {
      id: 'deadline',
      label: 'Срок',
      type: 'dateRange',
      match: () => true,
    };
    const simple = render(<ControlledField def={def} enhanced={false} onChangeSpy={spy} />);
    fireEvent.click(screen.getByText(`set-date:Срок: ${ui.filters.dateFrom}`));
    expect(spy).toHaveBeenLastCalledWith({ from: '2026-05-15' });
    simple.unmount();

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
    await selectRadixOption(filtersStrings.shortOperators.empty);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'empty' });
  });

  it('numberRange и text поддерживают enhanced=false и enhanced=true', async () => {
    const spy = vi.fn();
    const numDef: FilterFieldDef<unknown> = {
      id: 'sum',
      label: 'Сумма',
      type: 'numberRange',
      match: () => true,
    };
    const simple = render(
      <ControlledField def={numDef} initial={{ from: 5 }} enhanced={false} onChangeSpy={spy} />,
    );
    expect(screen.getByLabelText(`Сумма: ${ui.filters.numberFrom}`)).toBeDefined();
    simple.unmount();

    const numEnh = render(<ControlledField def={numDef} enhanced onChangeSpy={spy} />);
    fireEvent.change(screen.getByPlaceholderText(filtersStrings.panel.fromPlaceholder), {
      target: { value: '10' },
    });
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'between', value: { from: 10 } });
    await selectRadixOption(filtersStrings.shortOperators.gt);
    fireEvent.change(screen.getByPlaceholderText(filtersStrings.advanced.enterValue), {
      target: { value: '25' },
    });
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'gt', value: 25 });
    await selectRadixOption(filtersStrings.shortOperators.empty);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'empty' });
    numEnh.unmount();

    const textDef: FilterFieldDef<unknown> = {
      id: 'subj',
      label: 'Тема',
      type: 'text',
      placeholder: 'Введите тему',
      match: () => true,
    };
    render(<ControlledField def={textDef} enhanced onChangeSpy={spy} />);
    fireEvent.change(screen.getByPlaceholderText('Введите тему'), { target: { value: 'акт' } });
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'contains', value: 'акт' });
    await selectRadixOption(filtersStrings.shortOperators.eq);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'eq', value: 'акт' });
    await selectRadixOption(filtersStrings.shortOperators.not_empty);
    expect(spy).toHaveBeenLastCalledWith({ __cond: true, op: 'not_empty' });
  });
});
