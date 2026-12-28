// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, ui } from '@nodus/contracts';

const apiMocks = vi.hoisted(() => ({
  api: vi.fn(async () => ({ items: [{ id: 'cp-1', shortName: 'ООО Пассат' }] })),
}));

vi.mock('../api-client.js', () => ({ api: apiMocks.api }));
vi.mock('../lib/use-mobile.js', () => ({ useIsMobile: () => true }));

import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import type { FilterFieldDef, FilterValue } from './list-filters.js';
import { MobileFilterFieldEnhanced } from './mobile-filter-field-enhanced.js';

/** Выбирает пункт в открытом Radix Select по роли `combobox`. */
async function chooseRadixOption(trigger: HTMLElement, label: string) {
  fireEvent.focus(trigger);
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const listbox = await screen.findByRole('listbox');
  fireEvent.click(within(listbox).getByText(label));
}

/** Оборачивает `MobileFilterFieldEnhanced` в `QueryClientProvider`. */
function wrapField(
  def: FilterFieldDef<unknown>,
  value: FilterValue,
  onChange: (v: FilterValue) => void,
  extra: { onHide?: () => void; onOpenSelect?: () => void; onOpenSubjectPicker?: () => void } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <MobileFilterFieldEnhanced
        def={def}
        value={value}
        onChange={onChange}
        onHide={extra.onHide}
        onOpenSelect={extra.onOpenSelect ?? vi.fn()}
        onOpenSubjectPicker={extra.onOpenSubjectPicker ?? vi.fn()}
      />
    </QueryClientProvider>
  );
}

/** Рендерит поле фильтра в тестовом провайдере React Query. */
function renderField(
  def: FilterFieldDef<unknown>,
  value: FilterValue,
  extra: {
    onChange?: (v: FilterValue) => void;
    onHide?: () => void;
    onOpenSelect?: () => void;
    onOpenSubjectPicker?: () => void;
  } = {},
) {
  return render(wrapField(def, value, extra.onChange ?? vi.fn(), extra));
}

describe('MobileFilterFieldEnhanced и связанные мобильные поля (#1319)', () => {
  beforeEach(() => {
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.setPointerCapture ??= () => undefined;
    Element.prototype.releasePointerCapture ??= () => undefined;
    Element.prototype.scrollIntoView ??= () => undefined;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('рендерит toggle, closedSlice и select с операторами, сбросом и скрытием', async () => {
    const onToggleChange = vi.fn();
    const toggleDef: FilterFieldDef<unknown> = {
      id: 'onlyMine',
      label: 'Только мои',
      type: 'toggle',
      match: () => true,
    };
    renderField(toggleDef, undefined, { onChange: onToggleChange });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onToggleChange).toHaveBeenCalledWith('show');
    cleanup();

    // closedSlice: переключение с «14» на «Любое»
    const onSliceChange = vi.fn();
    const onHideSlice = vi.fn();
    const sliceDef: FilterFieldDef<unknown> = {
      id: CLOSED_SLICE_FIELD_ID,
      label: 'Завершённые',
      type: 'select',
      options: [{ value: '14', label: 'За 14 дн.' }],
      match: () => true,
    };
    renderField(sliceDef, '14', { onChange: onSliceChange, onHide: onHideSlice });
    await chooseRadixOption(screen.getByRole('combobox'), ui.filters.any);
    expect(onSliceChange).toHaveBeenCalledWith(undefined);
    fireEvent.click(
      screen.getByRole('button', { name: `${filtersStrings.panel.hideField}: Завершённые` }),
    );
    expect(onHideSlice).toHaveBeenCalledTimes(1);
    cleanup();

    // select: оператор not_in (Кроме), открытие списка, сброс значения крестиком
    const onSelectChange = vi.fn();
    const onOpenSelect = vi.fn();
    const selectDef: FilterFieldDef<unknown> = {
      id: 'stage',
      label: 'Стадия',
      type: 'select',
      options: [
        { value: 'work', label: 'В работе' },
        { value: 'done', label: 'Готово' },
      ],
      match: () => true,
    };
    renderField(selectDef, 'work', { onChange: onSelectChange, onOpenSelect });
    await chooseRadixOption(screen.getByRole('combobox'), filtersStrings.shortOperators.not_in);
    expect(onSelectChange).toHaveBeenCalledWith({ __cond: true, op: 'ne', value: 'work' });
    fireEvent.click(screen.getByRole('button', { name: 'Стадия' }));
    expect(onOpenSelect).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.reset}: Стадия` }));
    expect(onSelectChange).toHaveBeenCalledWith(undefined);
    cleanup();

    // Множественный выбор в select корректно выводит сводку, а не «Все» (#1962).
    renderField(selectDef, { __cond: true, op: 'in', value: ['work', 'done'] });
    expect(screen.getByRole('button', { name: 'Стадия' }).textContent).toContain(
      'В работе, Готово',
    );
  });

  it('рендерит person и entityRef с операторами, пикерами и сбросом', async () => {
    const onPersonChange = vi.fn();
    const onOpenSubjectPicker = vi.fn();
    const personDef: FilterFieldDef<unknown> = {
      id: 'assignee',
      label: 'Ответственный',
      type: 'person',
      match: () => true,
    };
    renderField(
      personDef,
      {
        __cond: true,
        op: 'in',
        value: [{ kind: 'me' }, { kind: 'user', id: 'u-1' }],
        labels: { 'user:u-1': 'Иванов' },
      },
      { onChange: onPersonChange, onOpenSubjectPicker },
    );

    expect(screen.getByText(`${filtersStrings.subjectPicker.currentUserMe} +1`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));
    expect(onOpenSubjectPicker).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.reset}: Ответственный` }));
    expect(onPersonChange).toHaveBeenCalledWith(undefined);
    await chooseRadixOption(screen.getByRole('combobox'), filtersStrings.shortOperators.empty);
    expect(onPersonChange).toHaveBeenCalledWith({ __cond: true, op: 'empty' });
    cleanup();

    // entityRef: загрузка опции через api и выбор
    const onRefChange = vi.fn();
    const refDef: FilterFieldDef<unknown> = {
      id: 'cf.cp',
      label: 'Контрагент',
      type: 'entityRef',
      refKind: 'counterparty',
      match: () => true,
    };
    renderField(refDef, undefined, { onChange: onRefChange });
    fireEvent.click(screen.getByRole('button', { name: 'Контрагент' }));
    const item = await screen.findByText('ООО Пассат');
    fireEvent.click(item);
    expect(onRefChange).toHaveBeenCalledWith({
      __cond: true,
      op: 'in',
      value: ['cp-1'],
      labels: { 'cp-1': 'ООО Пассат' },
    });
    await chooseRadixOption(screen.getByRole('combobox'), filtersStrings.shortOperators.not_empty);
    expect(onRefChange).toHaveBeenCalledWith({ __cond: true, op: 'not_empty' });
  });

  it('поддерживает dateRange с between, date_relative (+ last_n_days), eq и empty', async () => {
    const onChange = vi.fn();
    const dateDef: FilterFieldDef<unknown> = {
      id: 'deadline',
      label: 'Срок',
      type: 'dateRange',
      match: () => true,
    };

    // Режим between
    const { rerender } = renderField(dateDef, undefined, { onChange });
    fireEvent.click(screen.getByRole('button', { name: `Срок: ${ui.filters.dateFrom}` }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.dateToday }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ __cond: true, op: 'between' }));

    // Переключение на date_relative
    await chooseRadixOption(
      screen.getByRole('combobox'),
      filtersStrings.shortOperators.date_relative,
    );
    expect(onChange).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'date_relative',
      value: { preset: 'this_week' },
    });

    // В режиме date_relative выбор last_n_days и ввод числа дней
    rerender(
      wrapField(
        dateDef,
        { __cond: true, op: 'date_relative', value: { preset: 'last_n_days', days: 7 } },
        onChange,
      ),
    );
    fireEvent.change(screen.getByDisplayValue('7'), { target: { value: '21' } });
    expect(onChange).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'date_relative',
      value: { preset: 'last_n_days', days: 21 },
    });

    // Режим eq (точная дата) и empty
    rerender(wrapField(dateDef, { __cond: true, op: 'eq', value: '2026-12-15' }, onChange));
    fireEvent.click(screen.getByRole('button', { name: 'Срок' }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.dateTomorrow }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ __cond: true, op: 'eq' }));
    await chooseRadixOption(screen.getByRole('combobox'), filtersStrings.shortOperators.empty);
    expect(onChange).toHaveBeenLastCalledWith({ __cond: true, op: 'empty' });
  });

  it('поддерживает numberRange (between/gt/empty) и text (contains/eq/empty)', async () => {
    const onNumChange = vi.fn();
    const numDef: FilterFieldDef<unknown> = {
      id: 'amount',
      label: 'Сумма',
      type: 'numberRange',
      match: () => true,
    };
    const { rerender } = renderField(numDef, { from: 5 }, { onChange: onNumChange });
    fireEvent.change(screen.getByLabelText(`Сумма: ${ui.filters.numberTo}`), {
      target: { value: '50' },
    });
    expect(onNumChange).toHaveBeenCalledWith({
      __cond: true,
      op: 'between',
      value: { from: 5, to: 50 },
    });
    await chooseRadixOption(screen.getByRole('combobox'), filtersStrings.shortOperators.gt);
    expect(onNumChange).toHaveBeenLastCalledWith({ __cond: true, op: 'gt', value: undefined });

    rerender(wrapField(numDef, { __cond: true, op: 'gt', value: 10 }, onNumChange));
    fireEvent.change(screen.getByLabelText('Сумма'), { target: { value: '99' } });
    expect(onNumChange).toHaveBeenLastCalledWith({ __cond: true, op: 'gt', value: 99 });
    await chooseRadixOption(screen.getByRole('combobox'), filtersStrings.shortOperators.empty);
    expect(onNumChange).toHaveBeenLastCalledWith({ __cond: true, op: 'empty' });
    cleanup();

    // text: contains / eq / empty
    const onTextChange = vi.fn();
    const textDef: FilterFieldDef<unknown> = {
      id: 'note',
      label: 'Примечание',
      type: 'text',
      match: () => true,
    };
    renderField(textDef, { __cond: true, op: 'eq', value: 'срочно' }, { onChange: onTextChange });
    fireEvent.change(screen.getByLabelText('Примечание'), { target: { value: 'важно' } });
    expect(onTextChange).toHaveBeenCalledWith({ __cond: true, op: 'eq', value: 'важно' });
    await chooseRadixOption(screen.getByRole('combobox'), filtersStrings.shortOperators.contains);
    expect(onTextChange).toHaveBeenLastCalledWith({
      __cond: true,
      op: 'contains',
      value: 'срочно',
    });
    await chooseRadixOption(screen.getByRole('combobox'), filtersStrings.shortOperators.empty);
    expect(onTextChange).toHaveBeenLastCalledWith({ __cond: true, op: 'empty' });
  });
});
