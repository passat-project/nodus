// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { WorkflowDraftDocument, WorkflowStartBranchDraft } from '@nodus/contracts';
import { START_BRANCH_LIMITS, ui } from '@nodus/contracts';

const storeMocks = vi.hoisted(() => ({
  select: vi.fn(),
  moveStartBranch: vi.fn(),
  addStartBranch: vi.fn(),
  patchStartBranch: vi.fn(),
  removeStartBranch: vi.fn(),
}));

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [], isLoading: false }),
}));

vi.mock('../../../model/route-doc-store.js', () => ({
  useRouteDocStore: {
    getState: () => storeMocks,
  },
}));

import { StartBranchPanel } from './start-branch-panel.js';
import { StartPanel } from './start-panel.js';

const p = ui.automation.panel;
const v = ui.automation.creation.variants;

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';

/** Собирает документ маршрута с двумя статусами и списком веток старта. */
const baseDoc = (startBranches: WorkflowStartBranchDraft[] = []): WorkflowDraftDocument => ({
  stages: [
    {
      id: S1,
      code: null,
      name: 'Новая',
      color: 'neutral',
      systemState: 'backlog',
      outcome: null,
      resultIssued: false,
      isInitial: true,
      sortOrder: 0,
    },
    {
      id: S2,
      code: null,
      name: 'В работе',
      color: 'info',
      systemState: 'active',
      outcome: null,
      resultIssued: false,
      isInitial: false,
      sortOrder: 1,
    },
  ],
  transitions: [],
  startBranches,
});

/** Собирает фикстуру условной ветки старта для тестов панели. */
const makeBranch = (
  overrides: Partial<WorkflowStartBranchDraft> = {},
): WorkflowStartBranchDraft => ({
  id: 'b1',
  name: 'Срочная',
  toStageId: S2,
  condition: { kind: 'literal', value: true },
  formMode: 'shared',
  form: null,
  ...overrides,
});

const typeRef = { id: '20000000-0000-4000-8000-000000000001', category: 'task' as const };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StartPanel: список веток старта, поповер добавления и переход «По умолчанию»', () => {
  it('показывает пустое состояние и переход «По умолчанию → Открыть основную форму»', () => {
    const onOpenForm = vi.fn();
    render(<StartPanel document={baseDoc([])} readOnly={false} onOpenForm={onOpenForm} />);

    expect(screen.getByText(p.startBranchesEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(p.startBranchDefault) }));
    expect(onOpenForm).toHaveBeenCalledWith(null);
  });

  it('рендерит ветки, выбирает по клику, переставляет ReorderButtons и добавляет через поповер', () => {
    const branches = [
      makeBranch({ id: 'b1', name: 'Первая', toStageId: S2, formMode: 'shared' }),
      makeBranch({ id: 'b2', name: 'Вторая', toStageId: S1, formMode: 'custom' }),
    ];
    render(<StartPanel document={baseDoc(branches)} readOnly={false} onOpenForm={vi.fn()} />);

    expect(screen.getByText(`→ В работе · ${p.startBranchFormShared}`)).toBeTruthy();
    expect(screen.getByText(`→ Новая · ${p.startBranchFormCustom}`)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: new RegExp('Первая') }));
    expect(storeMocks.select).toHaveBeenCalledWith({ kind: 'start_branch', id: 'b1' });

    const upButtons = screen.getAllByRole('button', { name: ui.automation.moveUp });
    const downButtons = screen.getAllByRole('button', { name: ui.automation.moveDown });
    expect((upButtons[0] as HTMLButtonElement).disabled).toBe(true);
    expect((downButtons[1] as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(downButtons[0]!);
    expect(storeMocks.moveStartBranch).toHaveBeenCalledWith('b1', 1);
    fireEvent.click(upButtons[1]!);
    expect(storeMocks.moveStartBranch).toHaveBeenCalledWith('b2', 0);

    fireEvent.click(screen.getByRole('button', { name: p.startBranchAdd }));
    const popover = screen.getByText(p.startBranchTargetStage).parentElement!;
    fireEvent.click(within(popover).getByRole('button', { name: new RegExp('В работе') }));
    expect(storeMocks.addStartBranch).toHaveBeenCalledWith(S2);
  });

  it('блокирует добавление при достижении лимита 10 веток', () => {
    const full = Array.from({ length: START_BRANCH_LIMITS.maxBranches }, (_, i) =>
      makeBranch({ id: `b${i}`, name: `Ветка ${i}` }),
    );
    render(<StartPanel document={baseDoc(full)} readOnly={false} onOpenForm={vi.fn()} />);
    expect(
      (screen.getByRole('button', { name: p.startBranchAdd }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('StartBranchPanel: параметры ветки, переключение формы и удаление', () => {
  it('меняет имя, стартовый статус, режим shared → custom и открывает форму ветки', () => {
    const branch = makeBranch();
    const doc = baseDoc([branch]);
    const onOpenForm = vi.fn();

    render(
      <StartBranchPanel
        branch={branch}
        document={doc}
        type={typeRef}
        readOnly={false}
        autoFocusName={false}
        onOpenForm={onOpenForm}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('Срочная'), { target: { value: 'Особая' } });
    expect(storeMocks.patchStartBranch).toHaveBeenCalledWith('b1', { name: 'Особая' });

    fireEvent.click(screen.getByRole('combobox', { name: p.startBranchTargetStage }));
    fireEvent.click(screen.getByRole('option', { name: new RegExp('Новая') }));
    expect(storeMocks.patchStartBranch).toHaveBeenCalledWith('b1', { toStageId: S1 });

    fireEvent.click(screen.getByRole('radio', { name: new RegExp(p.startBranchFormCustom) }));
    expect(storeMocks.patchStartBranch).toHaveBeenCalledWith('b1', {
      formMode: 'custom',
      form: expect.objectContaining({ fields: expect.any(Array) }),
    });

    fireEvent.click(screen.getByRole('button', { name: p.startBranchOpenDefaultForm }));
    expect(onOpenForm).toHaveBeenCalledWith('b1');
  });

  it('переключение custom → shared с формой требует подтверждения в диалоге', () => {
    const branch = makeBranch({ formMode: 'custom', form: { fields: [], chips: [] } });
    const onOpenForm = vi.fn();

    render(
      <StartBranchPanel
        branch={branch}
        document={baseDoc([branch])}
        type={typeRef}
        readOnly={false}
        autoFocusName={false}
        onOpenForm={onOpenForm}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: p.startBranchOpenForm }));
    expect(onOpenForm).toHaveBeenCalledWith('b1');

    fireEvent.click(screen.getByRole('radio', { name: new RegExp(p.startBranchFormShared) }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(v.revertTitle)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: v.revertToShared }));
    expect(storeMocks.patchStartBranch).toHaveBeenCalledWith('b1', {
      formMode: 'shared',
      form: null,
    });
  });

  it('блокирует «Свою форму» при self-условии и подтверждает удаление ветки', () => {
    const branch = makeBranch({
      condition: { kind: 'field', source: { kind: 'self' }, number: 1 },
    });

    render(
      <StartBranchPanel
        branch={branch}
        document={baseDoc([branch])}
        type={typeRef}
        readOnly={false}
        autoFocusName={false}
        onOpenForm={vi.fn()}
      />,
    );

    expect(screen.getAllByText(p.startBranchFormCustomSelfHint).length).toBeGreaterThan(0);
    const customRadio = screen.getByRole('radio', {
      name: new RegExp(p.startBranchFormCustom),
    }) as HTMLButtonElement;
    expect(customRadio.disabled).toBe(true);
    fireEvent.click(customRadio);
    expect(storeMocks.patchStartBranch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: p.startBranchDelete }));
    const cancelDialog = screen.getByRole('dialog');
    fireEvent.click(within(cancelDialog).getByRole('button', { name: ui.common.cancel }));
    expect(storeMocks.removeStartBranch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: p.startBranchDelete }));
    const confirmDialog = screen.getByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: p.startBranchDelete }));
    expect(storeMocks.removeStartBranch).toHaveBeenCalledWith('b1');
  });
});
