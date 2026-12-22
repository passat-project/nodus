// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages, ui, type FilterGroup } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { ApiError } from '../../../../shared/api-client.js';
import { counterpartyFilterDefs } from '../../../../shared/views/counterparty-filter-fields.js';
import { mapFieldSaveError, suggestionOf } from './field-dialog-errors.js';

const previewApiMock = vi.hoisted(() => ({
  response: { count: 14, hasDynamicActor: false, warnings: [] as string[] },
  calls: [] as unknown[],
}));

vi.mock('../../../../shared/api-client.js', async (orig) => {
  const actual = await orig<typeof import('../../../../shared/api-client.js')>();
  return {
    ...actual,
    api: vi.fn(async (_url: string, opts?: { body?: unknown }) => {
      previewApiMock.calls.push(opts?.body);
      return previewApiMock.response;
    }),
  };
});

vi.mock('../../../../shared/lib/use-debounced-value.js', () => ({
  useDebouncedValue: <T,>(v: T) => v,
}));

vi.mock('../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [{ id: 'nk-1', name: 'Здание', archivedAt: null }] }),
}));
vi.mock('../../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: [{ id: 'p-1', name: 'Цех', code: '2026-1' }] } }),
}));
vi.mock('../../../../shared/custom-fields/filter-defs.js', () => ({
  useCustomFieldFilterDefs: () => [],
}));
vi.mock('../../../../shared/views/project-filter-fields.js', () => ({
  PROJECT_ATTR_FILTER_EXCLUDE: new Set<string>(),
  useProjectAttrFilterDefs: () => [
    { id: 'name', label: 'Название', type: 'text', match: () => true },
  ],
}));
vi.mock('../../../../shared/views/task-filter-fields.js', () => ({
  TASK_EXCLUDE_FROM_SERVER_TREE: new Set<string>(),
  useTaskFilterDefs: () => [{ id: 'title', label: 'Название', type: 'text', match: () => true }],
}));
vi.mock('../../../../shared/views/use-letter-filter-defs.js', () => ({
  LETTER_EXCLUDE_FROM_SERVER_TREE: new Set<string>(),
  useLetterFilterDefs: () => [{ id: 'subject', label: 'Тема', type: 'text', match: () => true }],
}));
vi.mock('../../../../shared/views/employee-filter-fields.js', () => ({
  useEmployeeFilterDefs: () => [{ id: 'fullName', label: 'ФИО', type: 'text', match: () => true }],
}));

import { FieldFilterSection } from './field-filter-section.js';

function renderSection(props: Parameters<typeof FieldFilterSection>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <FieldFilterSection {...props} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  previewApiMock.calls.length = 0;
  previewApiMock.response = { count: 14, hasDynamicActor: false, warnings: [] };
});

describe('FieldFilterSection (#1749)', () => {
  it('показывает живой счётчик filter-preview, динамическую метку, предупреждение и сброс', async () => {
    previewApiMock.response = {
      count: 6,
      hasDynamicActor: true,
      warnings: ['deleted_custom_field'],
    };
    const onChange = vi.fn();
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'name', op: 'contains', value: '2026' }],
    };

    renderSection({ fieldType: 'project', value: tree, disabled: false, onChange });

    await waitFor(() => {
      expect(screen.getByText(/Сейчас подходит: 6/)).toBeTruthy();
    });
    expect(screen.getByText(new RegExp(ui.customFields.dialog.filterPreviewDynamic))).toBeTruthy();
    expect(screen.getByText(ui.customFields.dialog.filterWarningDeletedField)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.customFields.dialog.filterReset }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('для registry_row без registryId просит сначала выбрать реестр, а для всех остальных типов рендерит конструктор', () => {
    const onChange = vi.fn();
    renderSection({ fieldType: 'registry_row', value: null, disabled: false, onChange });
    expect(screen.getByText(ui.customFields.dialog.filterRegistryRequired)).toBeTruthy();
    cleanup();

    for (const fieldType of ['task', 'letter', 'counterparty', 'user', 'node'] as const) {
      renderSection({ fieldType, value: null, disabled: false, onChange });
      expect(screen.getByText(ui.customFields.dialog.filterSection)).toBeTruthy();
      cleanup();
    }
    renderSection({
      fieldType: 'registry_row',
      registryId: 'reg-1',
      value: null,
      disabled: false,
      onChange,
    });
    expect(screen.getByText(ui.customFields.dialog.filterSection)).toBeTruthy();
  });

  it('counterpartyFilterDefs возвращает все 6 полей с рабочими предикатами match', () => {
    const defs = counterpartyFilterDefs();
    expect(defs.map((d) => d.id)).toEqual([
      'shortName',
      'fullName',
      'unp',
      'address',
      'createdAt',
      'archived',
    ]);
    for (const def of defs) {
      expect(def.match({} as never, '')).toBe(true);
    }
  });
});

describe('mapFieldSaveError (#631, #1748)', () => {
  it('маппит NAME_TAKEN, DICTIONARY_ITEM_NAME_TAKEN, MULTIPLE_IN_USE (с count и без) и прочие ошибки', () => {
    const nameTaken = new ApiError(ErrorCode.CUSTOM_FIELD_NAME_TAKEN, 'dup', 409, {
      suggestion: { definitionId: 'f1', name: 'Проект' },
    });
    expect(mapFieldSaveError(nameTaken, suggestionOf)).toEqual({
      errors: { name: errorMessages[ErrorCode.CUSTOM_FIELD_NAME_TAKEN] },
      suggestion: { definitionId: 'f1', name: 'Проект' },
    });

    const dictTaken = new ApiError(ErrorCode.DICTIONARY_ITEM_NAME_TAKEN, 'dup', 409);
    expect(mapFieldSaveError(dictTaken, suggestionOf)).toEqual({
      errors: { options: errorMessages[ErrorCode.DICTIONARY_ITEM_NAME_TAKEN] },
    });

    const multiWithCount = new ApiError(ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE, 'in use', 409, {
      count: 3,
    });
    expect(mapFieldSaveError(multiWithCount, suggestionOf)).toEqual({
      errors: { form: ui.customFields.dialog.multipleInUse(3) },
    });

    const multiNoCount = new ApiError(ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE, 'in use', 409);
    expect(mapFieldSaveError(multiNoCount, suggestionOf)).toEqual({
      errors: { form: errorMessages[ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE] },
    });

    expect(mapFieldSaveError(new Error('network'), suggestionOf)).toEqual({
      errors: { form: ui.customFields.dialog.saveError },
    });
  });
});
