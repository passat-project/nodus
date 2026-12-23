// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CreationForm,
  ProcessType,
  WorkflowDraftDocument,
  WorkflowStartBranchDraft,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const v = ui.automation.creation.variants;
const b = ui.forms.builder;

const fixtures = vi.hoisted(() => ({
  typeId: '20000000-0000-4000-8000-000000000902',
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [], isLoading: false }),
}));
vi.mock('../../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => true,
}));
vi.mock('../../../../shared/api/projects-list.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../shared/api/projects-list.js')>();
  return { ...actual, useProjectsList: () => ({ data: { items: [] } }) };
});
vi.mock('../../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: [] } }),
}));

const storeSpy = vi.hoisted(() => ({
  patchCalls: [] as Array<{ id: string; patch: Partial<Omit<WorkflowStartBranchDraft, 'id'>> }>,
  setCreationCalls: [] as Array<CreationForm | null>,
}));

vi.mock('../../model/route-doc-store.js', async () => {
  const { useSyncExternalStore } = await import('react');
  const listeners = new Set<() => void>();
  const state = {
    document: {
      stages: [],
      transitions: [],
      creation: null as CreationForm | null,
      startBranches: [] as WorkflowStartBranchDraft[],
    } as WorkflowDraftDocument,
    setCreationForm: vi.fn((next: CreationForm | null) => {
      storeSpy.setCreationCalls.push(next);
      state.document = { ...state.document, creation: next };
      for (const listener of listeners) listener();
    }),
    patchStartBranch: vi.fn((id: string, patch: Partial<Omit<WorkflowStartBranchDraft, 'id'>>) => {
      storeSpy.patchCalls.push({ id, patch });
      state.document = {
        ...state.document,
        startBranches: (state.document.startBranches ?? []).map((item) =>
          item.id === id ? { ...item, ...patch } : item,
        ),
      };
      for (const listener of listeners) listener();
    }),
    select: vi.fn(),
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const useRouteDocStore = (selector: (value: typeof state) => unknown) =>
    useSyncExternalStore(subscribe, () => selector(state));
  useRouteDocStore.getState = () => state;
  return { useRouteDocStore };
});

import { useRouteDocStore } from '../../model/route-doc-store.js';
import { CreationFormTab } from './creation-form-tab.js';

const TYPE_TASK = { id: fixtures.typeId, name: 'Поручение', category: 'task' } as ProcessType;
const TYPE_LETTER = { id: fixtures.typeId, name: 'Входящее', category: 'letter' } as ProcessType;

const DEFAULT_FORM: CreationForm = {
  fields: [{ key: 'description', label: null, required: false, preset: null }],
  chips: ['checklist'],
};

/** Собирает фикстуру ветки старта с переопределяемыми полями. */
const makeBranch = (
  overrides: Partial<WorkflowStartBranchDraft> = {},
): WorkflowStartBranchDraft => ({
  id: 'b1',
  name: 'Срочная',
  toStageId: '00000000-0000-4000-8000-000000000002',
  condition: { kind: 'literal', value: true },
  formMode: 'shared',
  form: null,
  ...overrides,
});

/** Инициализирует состояние мокового стора перед рендером вкладки формы. */
function setupDoc(creation: CreationForm | null, startBranches: WorkflowStartBranchDraft[]) {
  const state = useRouteDocStore.getState();
  state.document = { stages: [], transitions: [], creation, startBranches };
  storeSpy.patchCalls = [];
  storeSpy.setCreationCalls = [];
}

beforeEach(() => {
  storeSpy.patchCalls = [];
  storeSpy.setCreationCalls = [];
});

afterEach(cleanup);

describe('CreationFormTab: переключатель веток старта и варианты формы (#1808 Р10)', () => {
  it('показывает переключатель [ По умолчанию | Ветка ] для задачи и скрывает для письма', () => {
    setupDoc(DEFAULT_FORM, [makeBranch({ id: 'b1', name: 'Срочная' })]);
    const { rerender } = render(
      <CreationFormTab type={TYPE_TASK} readOnly={false} focusKey={null} />,
    );

    const tablist = screen.getByRole('tablist', { name: ui.automation.panel.startBranchesTitle });
    expect(within(tablist).getByRole('tab', { name: v.defaultTab })).toBeTruthy();
    expect(within(tablist).getByRole('tab', { name: 'Срочная' })).toBeTruthy();

    rerender(<CreationFormTab type={TYPE_LETTER} readOnly={false} focusKey={null} />);
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('на общей форме ветки позволяет «Скопировать основную» или «Создать пустую форму»', () => {
    setupDoc(DEFAULT_FORM, [
      makeBranch({ id: 'b1', name: 'Срочная', formMode: 'shared' }),
      makeBranch({ id: 'b2', name: 'Пустая', formMode: 'shared' }),
    ]);
    render(<CreationFormTab type={TYPE_TASK} readOnly={false} focusKey={null} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Срочная' }));
    expect(screen.getByText(v.sharedTitle)).toBeTruthy();
    expect(screen.getByText(v.sharedHint)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: v.copyDefault }));
    expect(storeSpy.patchCalls).toHaveLength(1);
    expect(storeSpy.patchCalls[0]).toEqual({
      id: 'b1',
      patch: { formMode: 'custom', form: DEFAULT_FORM },
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Пустая' }));
    fireEvent.click(screen.getByRole('button', { name: v.createEmpty }));
    expect(storeSpy.patchCalls[1]).toEqual({
      id: 'b2',
      patch: { formMode: 'custom', form: { fields: [], chips: [] } },
    });
  });

  it('для self-условия ветки блокирует создание отдельной формы с подсказкой', () => {
    setupDoc(DEFAULT_FORM, [
      makeBranch({
        id: 'b1',
        name: 'Самоссылка',
        formMode: 'shared',
        condition: { kind: 'field', source: { kind: 'self' }, number: 1 },
      }),
    ]);
    render(<CreationFormTab type={TYPE_TASK} readOnly={false} focusKey={null} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Самоссылка' }));
    expect(screen.getByText(v.sharedSelfHint)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: v.copyDefault }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: v.createEmpty }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('на ветке со своей формой редактирует форму ветки и возвращает общую через диалог подтверждения', () => {
    const customForm: CreationForm = {
      fields: [{ key: 'description', label: null, required: false, preset: null }],
      chips: [],
    };
    const onSelectBranch = vi.fn();
    setupDoc(DEFAULT_FORM, [
      makeBranch({ id: 'b1', name: 'Своя', formMode: 'custom', form: customForm }),
    ]);
    render(
      <CreationFormTab
        type={TYPE_TASK}
        readOnly={false}
        focusKey={null}
        branchId="b1"
        onSelectBranch={onSelectBranch}
      />,
    );

    expect(screen.getByText(`${b.titles.creation} · Поручение · Своя`)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(ui.automation.creation.chipPlanned) }),
    );
    expect(storeSpy.patchCalls[0]).toEqual({
      id: 'b1',
      patch: {
        formMode: 'custom',
        form: expect.objectContaining({ chips: ['planned'] }),
      },
    });
    expect(storeSpy.setCreationCalls).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: v.revertToShared }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(v.revertTitle)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: ui.common.cancel }));
    expect(storeSpy.patchCalls).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: v.revertToShared }));
    const confirmDialog = screen.getByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: v.revertToShared }));
    expect(storeSpy.patchCalls[1]).toEqual({
      id: 'b1',
      patch: { formMode: 'shared', form: null },
    });

    fireEvent.click(screen.getByRole('tab', { name: v.defaultTab }));
    expect(onSelectBranch).toHaveBeenCalledWith(null);
  });
});
