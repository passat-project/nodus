// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_CUSTOM_FIELD_BINDINGS,
  ui,
  type CustomFieldDefinition,
  type CustomFieldRef,
} from '@nodus/contracts';

vi.mock('../../api/projects-available.js', () => ({ projectsAvailable: () => true }));
vi.mock('../../api/projects-list.js', () => ({
  useProjectsList: () => ({
    data: {
      items: [
        { id: 'p-1', name: 'Школа 12', code: '24-015', color: 'blue', archivedAt: null },
        { id: 'p-2', name: 'Завод КМ', code: '24-042', color: 'green', archivedAt: null },
      ],
    },
  }),
}));
vi.mock('../../counterparties/queries.js', () => ({
  useCounterpartyOptions: () => ({
    data: [
      { id: 'c-1', shortName: 'ОАО Галургия', unp: '100111222', archivedAt: null },
      { id: 'c-2', shortName: 'РУП Белстрой', unp: '100333444', archivedAt: null },
    ],
  }),
}));
vi.mock('../../api/departments-list.js', () => ({
  useDepartmentsList: () => [
    { id: 'd-1', name: 'BIM-отдел', depth: 0, isActive: true, headId: null, deputyIds: [] },
    { id: 'd-2', name: 'Отдел КЖ', depth: 1, isActive: true, headId: null, deputyIds: [] },
  ],
}));
vi.mock('../../dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({
    data: [
      { id: 'o-1', name: 'Вариант А', color: 'info', isActive: true },
      { id: 'o-2', name: 'Вариант Б', color: 'success', isActive: true },
    ],
  }),
}));
vi.mock('../../registries/api/registries-api.js', () => ({
  useRegistryRowLookup: () => ({
    data: {
      items: [
        { id: 'r-1', registryId: 'reg-1', label: 'Строка 1', subtitle: 'Описание' },
        { id: 'r-2', registryId: 'reg-1', label: 'Строка 2', subtitle: null },
      ],
    },
    isFetching: false,
  }),
}));
vi.mock('../../lib/use-debounced-value.js', () => ({
  useDebouncedValue: <T,>(v: T) => v,
}));

import { RegistryRowEditor } from '../../registries/components/registry-row-picker.js';
import { CounterpartyEditor } from './counterparty-editor.js';
import { DepartmentEditor } from './department-editor.js';
import { ListEditor } from './list-editor.js';
import { ProjectEditor } from './project-editor.js';
import { RefPopover } from './ref-popover.js';

function makeDef(
  type: CustomFieldDefinition['type'],
  settings: CustomFieldDefinition['settings'] = { multiple: true },
  extra: Partial<CustomFieldDefinition> = {},
): CustomFieldDefinition {
  return {
    id: `f-${type}`,
    number: 1,
    type,
    name: `Поле ${type}`,
    hint: null,
    settings,
    dictionary:
      type === 'enum' ? { id: 'dict-1', code: 'dict-1', name: 'Список', isSystem: false } : null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: EMPTY_CUSTOM_FIELD_BINDINGS,
    sortOrder: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

afterEach(cleanup);

describe('Множественные редакторы атрибутов (#1748)', () => {
  it('ProjectEditor: выбор, вкладка «Выбрано» с архивным fallback, поиск, очистка и готово', () => {
    const onCommit = vi.fn();
    const archRef: CustomFieldRef = {
      kind: 'project',
      id: 'p-arch',
      name: 'Архивный цех',
      avatarUrl: null,
      archived: true,
      hint: '22-001',
    };
    render(
      <ProjectEditor
        definition={makeDef('project', { multiple: true })}
        value={['p-1', 'p-arch']}
        refs={[archRef]}
        disabled={false}
        variant="form"
        onCommit={onCommit}
      />,
    );

    // Клик по +1 открывает поповер сразу на вкладке «Выбрано».
    fireEvent.click(screen.getByText('+1'));
    expect(screen.getByText('Архивный цех')).toBeTruthy();

    // Поиск внутри вкладки «Выбрано».
    fireEvent.change(screen.getByLabelText(ui.common.searchPlaceholder), {
      target: { value: 'Архив' },
    });
    expect(screen.getByText('Архивный цех')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(ui.common.searchPlaceholder), { target: { value: '' } });

    // Переключение на «Все» и добавление p-2.
    fireEvent.click(screen.getByRole('button', { name: 'Все' }));
    fireEvent.click(screen.getByRole('option', { name: /Завод КМ/ }));
    expect(onCommit).toHaveBeenCalledWith(['p-1', 'p-arch', 'p-2'], expect.any(Array));

    // Очистка и Готово.
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onCommit).toHaveBeenCalledWith(null, []);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.done }));
  });

  it('CounterpartyEditor: множественный выбор, вкладка «Выбрано» с fallback и очистка', () => {
    const onCommit = vi.fn();
    const archCp: CustomFieldRef = {
      kind: 'counterparty',
      id: 'c-old',
      name: 'Старый завод',
      avatarUrl: null,
      archived: true,
      hint: '100999888',
    };
    render(
      <CounterpartyEditor
        definition={makeDef('counterparty', { multiple: true })}
        value={['c-1', 'c-old']}
        refs={[archCp]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByText('+1'));
    expect(screen.getByText('Старый завод')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Старый' },
    });
    expect(screen.getByText('Старый завод')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Все' }));
    fireEvent.click(screen.getByRole('option', { name: /РУП Белстрой/ }));
    expect(onCommit).toHaveBeenCalledWith(['c-1', 'c-old', 'c-2'], expect.any(Array));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onCommit).toHaveBeenCalledWith(null, []);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.done }));
  });

  it('DepartmentEditor и ListEditor в множественном режиме', () => {
    const onDeptCommit = vi.fn();
    render(
      <DepartmentEditor
        definition={makeDef('department', { multiple: true })}
        value={['d-1']}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={onDeptCommit}
      />,
    );
    fireEvent.click(screen.getByText('BIM-отдел'));
    fireEvent.click(screen.getByRole('option', { name: /Отдел КЖ/ }));
    expect(onDeptCommit).toHaveBeenCalledWith(['d-1', 'd-2'], expect.any(Array));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onDeptCommit).toHaveBeenCalledWith(null, []);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.done }));
    cleanup();

    const onListCommit = vi.fn();
    render(
      <ListEditor
        definition={makeDef('enum', { multiple: true })}
        value={['o-1']}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={onListCommit}
      />,
    );
    fireEvent.click(screen.getByText('Вариант А'));
    fireEvent.click(screen.getByRole('option', { name: /Вариант Б/ }));
    expect(onListCommit).toHaveBeenCalledWith(['o-1', 'o-2'], expect.any(Array));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onListCommit).toHaveBeenCalledWith(null, []);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.done }));
  });

  it('RefPopover и RegistryRowEditor в множественном режиме с вкладкой «Выбрано»', () => {
    const onRefCommit = vi.fn();
    render(
      <RefPopover
        props={{
          definition: makeDef('task', { multiple: true }),
          value: ['t-1', 't-missing'],
          refs: [
            {
              kind: 'task',
              id: 't-missing',
              name: 'Архивная задача',
              avatarUrl: null,
              archived: true,
            },
          ],
          disabled: false,
          variant: 'form',
          onCommit: onRefCommit,
        }}
        kind="task"
        options={[
          { id: 't-1', label: 'Задача 1', hint: '#101' },
          { id: 't-2', label: 'Задача 2', hint: '#102' },
        ]}
        text=""
        onTextChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('+1'));
    expect(screen.getByText('Архивная задача')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Все' }));
    fireEvent.click(screen.getByRole('option', { name: /Задача 2/ }));
    expect(onRefCommit).toHaveBeenCalledWith(['t-1', 't-missing', 't-2'], expect.any(Array));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onRefCommit).toHaveBeenCalledWith(null, []);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.done }));
    cleanup();

    const onRegCommit = vi.fn();
    render(
      <RegistryRowEditor
        definition={makeDef('registry_row', { multiple: true, registryId: 'reg-1' })}
        value={['r-1', 'r-old']}
        refs={[
          {
            kind: 'registry_row',
            id: 'r-old',
            name: 'Старая строка',
            avatarUrl: null,
            archived: false,
          },
        ]}
        disabled={false}
        variant="form"
        onCommit={onRegCommit}
      />,
    );
    fireEvent.click(screen.getByText('+1'));
    expect(screen.getByText('Старая строка')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Все' }));
    fireEvent.click(screen.getByRole('option', { name: /Строка 2/ }));
    expect(onRegCommit).toHaveBeenCalledWith(['r-1', 'r-old', 'r-2'], expect.any(Array));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onRegCommit).toHaveBeenCalledWith(null, []);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.done }));
  });
});
