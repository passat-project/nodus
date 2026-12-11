// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { KanbanViewSettings, splitKanbanViewFields } from './kanban-view-settings.js';
import type { FieldDef, ViewField } from './use-view-fields.js';
import { useViewStore } from './view-store.js';
import { VIEW_FIELDS_SEARCH_THRESHOLD } from './view-settings.js';

/** Панель видимости карточки канбана (#1426): базовые поля без поиска на первом
 *  экране, контекстный drill-down «Атрибуты типа ›» только при их наличии. */

function field(id: string, label: string, extra: Partial<FieldDef> = {}): FieldDef {
  return { id, label, defaultVisible: true, ...extra };
}

function viewField(
  id: string,
  label: string,
  extra: Partial<ViewField<FieldDef>> = {},
): ViewField<FieldDef> {
  return { ...field(id, label), visible: true, ...extra };
}

function attributeDef(index: number, label: string): FieldDef {
  return {
    id: `cf.55000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    label,
    defaultVisible: false,
    group: 'attributes',
  };
}

beforeEach(() => {
  localStorage.clear();
  useViewStore.setState({ views: {}, sorts: {} });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('splitKanbanViewFields (#1426)', () => {
  it('разделяет системные поля и атрибуты, считает включённые и фильтрует атрибуты', () => {
    const split = splitKanbanViewFields(
      [
        viewField('number', '№', { visible: true }),
        viewField('project', 'Проект', { visible: false }),
        viewField('cf.1', 'Марка', { group: 'attributes', defaultVisible: false, visible: true }),
        viewField('cf.2', 'Шифр', { group: 'attributes', defaultVisible: false, visible: false }),
      ],
      '  шиф ',
    );

    expect(split.systemFields.map((f) => f.id)).toEqual(['number', 'project']);
    expect(split.attributeFields.map((f) => f.id)).toEqual(['cf.1', 'cf.2']);
    expect(split.filteredAttributes.map((f) => f.id)).toEqual(['cf.2']);
    expect(split.enabledSystem).toBe(1);
    expect(split.enabledAttributes).toBe(1);
  });
});

describe('KanbanViewSettings (#1426)', () => {
  it('без атрибутов показывает только базовые поля без поиска и без перехода к атрибутам', async () => {
    const defs = Array.from({ length: 10 }, (_, index) => field(`sys-${index}`, `Поле ${index}`));
    render(<KanbanViewSettings viewKey="test.kanban.all" defs={defs} />);

    fireEvent.click(screen.getByRole('button', { name: ui.common.viewSettings }));
    expect(await screen.findByText(ui.common.viewCardFields)).toBeTruthy();
    expect(screen.queryByPlaceholderText(ui.common.searchPlaceholder)).toBeNull();
    expect(screen.queryByText(ui.common.viewTypeAttributes)).toBeNull();
    expect(screen.getByText('10/10')).toBeTruthy();

    // Клик по пункту переключает видимость и оставляет панель открытой.
    const item = screen.getByRole('menuitemcheckbox', { name: 'Поле 0' });
    expect(item.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(item);
    expect(item.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('9/10')).toBeTruthy();

    // Сброс возвращает все поля к дефолтной видимости.
    fireEvent.click(screen.getByRole('button', { name: ui.common.resetView }));
    expect(item.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('10/10')).toBeTruthy();
  });

  it('с атрибутами типа показывает компактный переход «Атрибуты типа ›» и drill-down', async () => {
    const defs = [
      field('number', '№'),
      field('deadline', 'Крайний срок'),
      attributeDef(1, 'Марка'),
      attributeDef(2, 'Листы'),
    ];
    render(<KanbanViewSettings viewKey="test.kanban.typed" defs={defs} />);

    fireEvent.click(screen.getByRole('button', { name: ui.common.viewSettings }));
    const drillBtn = await screen.findByRole('button', {
      name: new RegExp(ui.common.viewTypeAttributes),
    });
    expect(drillBtn.textContent).toContain('0/2');
    // На первом экране сами атрибуты не захламляют меню.
    expect(screen.queryByText('Марка')).toBeNull();

    // Переходим на шаг «Атрибуты типа» — поиск не нужен (2 < порога).
    fireEvent.click(drillBtn);
    expect(await screen.findByText('Марка')).toBeTruthy();
    expect(screen.queryByPlaceholderText(ui.common.searchPlaceholder)).toBeNull();

    const attrItem = screen.getByRole('menuitemcheckbox', { name: 'Марка' });
    expect(attrItem.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(attrItem);
    expect(attrItem.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('1/2')).toBeTruthy();

    // Возврат по кнопке «Назад» возвращает на корневой экран со свежим счётчиком 1/2.
    fireEvent.click(screen.getByRole('button', { name: ui.common.back }));
    await waitFor(() => expect(screen.getByText(ui.common.viewCardFields)).toBeTruthy());
    expect(
      screen.getByRole('button', { name: new RegExp(ui.common.viewTypeAttributes) }).textContent,
    ).toContain('1/2');
  });

  it('длинный список атрибутов типа включает поиск только на втором шаге', async () => {
    const defs = [
      field('number', '№'),
      ...Array.from({ length: VIEW_FIELDS_SEARCH_THRESHOLD }, (_, i) =>
        attributeDef(i + 1, i === 0 ? 'Марка чертежа' : `Атрибут ${i + 1}`),
      ),
    ];
    render(<KanbanViewSettings viewKey="test.kanban.long" defs={defs} />);

    fireEvent.click(screen.getByRole('button', { name: ui.common.viewSettings }));
    expect(screen.queryByPlaceholderText(ui.common.searchPlaceholder)).toBeNull();

    fireEvent.click(
      await screen.findByRole('button', { name: new RegExp(ui.common.viewTypeAttributes) }),
    );
    const search = await screen.findByPlaceholderText(ui.common.searchPlaceholder);
    fireEvent.change(search, { target: { value: 'марк' } });

    expect(screen.getByText('Марка чертежа')).toBeTruthy();
    expect(screen.queryByText('Атрибут 2')).toBeNull();

    fireEvent.change(search, { target: { value: 'нет такого' } });
    expect(screen.getByText(ui.filters.notFound)).toBeTruthy();
  });

  it('смена типа на «Все типы» при открытом шаге атрибутов возвращает к базовым полям', async () => {
    const systemOnly = [field('number', '№')];
    const withAttrs = [...systemOnly, attributeDef(1, 'Марка')];
    const { rerender } = render(
      <KanbanViewSettings viewKey="test.kanban.switch" defs={withAttrs} />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.common.viewSettings }));
    fireEvent.click(
      await screen.findByRole('button', { name: new RegExp(ui.common.viewTypeAttributes) }),
    );
    expect(await screen.findByText('Марка')).toBeTruthy();

    rerender(<KanbanViewSettings viewKey="test.kanban.switch" defs={systemOnly} />);
    await waitFor(() => expect(screen.getByText(ui.common.viewCardFields)).toBeTruthy());
    expect(screen.queryByText('Марка')).toBeNull();
  });
});
