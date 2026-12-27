// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type FolderActionDef, type NodeKind } from '@nodus/contracts';

import { NodeKindActionsTab } from './node-kind-actions-tab.js';

const mutate = vi.fn();
const mutateAsync = vi.fn(async (...args: unknown[]) => {
  mutate(...args);
  return {};
});

vi.mock('../api/node-kinds-api.js', () => ({
  useUpdateNodeKind: () => ({ mutate, mutateAsync, isPending: false }),
}));
vi.mock('../../../../shared/api-client.js', () => ({
  api: vi.fn(async (url: string) => {
    if (url.includes('/workflows/templates')) return [{ id: 'tpl-1', name: 'Шаблон задачи' }];
    if (url.includes('/registries')) return [{ id: 'reg-1', name: 'Реестр' }];
    return [];
  }),
}));
vi.mock('../../../../shared/api/roles.js', () => ({
  useRoles: () => ({ data: [{ id: 'role-1', name: 'ГИП' }] }),
}));
vi.mock('../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));
vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [{ id: 'cf-1', name: 'Номер', type: 'text', settings: {} }],
  }),
}));

const ACT_1: FolderActionDef = {
  id: '10000000-0000-4000-8000-000000000001',
  name: 'Создать задачу',
  display: 'primary',
  sortOrder: 0,
  rules: {
    deciders: [{ kind: 'project_role', role: 'manager' }],
    conditions: [],
    validators: [],
    steps: [],
  },
  form: { enabled: false, fields: [], comment: 'hidden' },
};

const ACT_2: FolderActionDef = {
  ...ACT_1,
  id: '10000000-0000-4000-8000-000000000002',
  name: 'Записать в реестр',
  display: 'button',
  sortOrder: 1,
};

const KIND = {
  id: 'kind-1',
  name: 'Папка',
  indicators: [],
  actions: [ACT_1, ACT_2],
} as unknown as NodeKind;

function renderTab(kind: NodeKind = KIND) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NodeKindActionsTab kind={kind} canSetup />
    </QueryClientProvider>,
  );
}

describe('NodeKindActionsTab (#865)', () => {
  afterEach(() => {
    cleanup();
    mutate.mockClear();
    mutateAsync.mockClear();
    mutateAsync.mockImplementation(async (...args: unknown[]) => {
      mutate(...args);
      return {};
    });
  });

  it('создаёт действие с решающими, окном и шагами и сохраняет его', async () => {
    renderTab({ ...KIND, actions: [] });
    expect(screen.getByText(ui.nodeKinds.screen.actionsEmpty)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.nodeKinds.actions.add }));
    fireEvent.change(screen.getByPlaceholderText(ui.nodeKinds.actions.namePlaceholder), {
      target: { value: 'Отправить' },
    });

    // Раздел «Кто может нажать»: добавляем решающего через AddRuleMenu.
    fireEvent.click(
      screen.getByRole('tab', { name: new RegExp(ui.nodeKinds.actions.sectionDeciders) }),
    );
    const addDeciderBtn = screen.getByRole('button', { name: ui.nodeKinds.actions.addDecider });
    fireEvent.pointerDown(addDeciderBtn, { button: 0, pointerType: 'mouse' });
    fireEvent.click(addDeciderBtn);
    fireEvent.click(
      await screen.findByRole('menuitem', { name: ui.nodeKinds.actions.deciderProjectViewers }),
    );

    // Разделы «Условия показа» и «Проверки» доступны в центральном диалоге.
    fireEvent.click(screen.getByRole('tab', { name: ui.nodeKinds.actions.sectionConditions }));
    expect(screen.getByText(ui.automation.settings.showConditionsEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: ui.nodeKinds.actions.sectionValidators }));
    expect(screen.getByText(ui.automation.settings.customEmpty)).toBeTruthy();

    // Раздел «Окно»: включаем окно и выбираем поле.
    fireEvent.click(screen.getByRole('tab', { name: ui.nodeKinds.actions.sectionWindow }));
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Номер' }));

    // Раздел «Шаги»: добавляем шаги создать задачу и записать в реестр через AddRuleMenu.
    fireEvent.click(screen.getByRole('tab', { name: ui.nodeKinds.actions.sectionSteps }));
    const addStepBtn = screen.getByRole('button', { name: ui.automation.steps.add });
    fireEvent.pointerDown(addStepBtn, { button: 0, pointerType: 'mouse' });
    fireEvent.click(addStepBtn);
    fireEvent.click(
      await screen.findByRole('menuitem', { name: ui.nodeKinds.actions.addStepCreateTask }),
    );
    const addStepBtn2 = screen.getByRole('button', { name: ui.automation.steps.add });
    fireEvent.pointerDown(addStepBtn2, { button: 0, pointerType: 'mouse' });
    fireEvent.click(addStepBtn2);
    fireEvent.click(
      await screen.findByRole('menuitem', { name: ui.nodeKinds.actions.addStepAddRegistryRow }),
    );

    fireEvent.click(screen.getByRole('button', { name: ui.nodeKinds.actions.save }));

    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'kind-1',
        actions: [
          expect.objectContaining({
            name: 'Отправить',
            rules: expect.objectContaining({
              deciders: expect.arrayContaining([{ kind: 'project_viewers' }]),
              steps: expect.arrayContaining([
                expect.objectContaining({ kind: 'create_tasks' }),
                expect.objectContaining({ kind: 'add_registry_row' }),
              ]),
            }),
          }),
        ],
      }),
    );
  });

  it('меняет порядок и удаляет действие', () => {
    renderTab();
    const moveDownButtons = screen.getAllByLabelText(ui.nodeKinds.actions.moveDown);
    fireEvent.click(moveDownButtons[0]!);
    expect(mutate).toHaveBeenLastCalledWith({
      id: 'kind-1',
      actions: [
        expect.objectContaining({ id: ACT_2.id, sortOrder: 0 }),
        expect.objectContaining({ id: ACT_1.id, sortOrder: 1 }),
      ],
    });

    const deleteButtons = screen.getAllByLabelText(ui.nodeKinds.actions.delete);
    fireEvent.click(deleteButtons[0]!);
    expect(mutate).toHaveBeenLastCalledWith({
      id: 'kind-1',
      actions: [expect.objectContaining({ id: ACT_2.id, sortOrder: 0 })],
    });
  });

  it('блокирует «Сохранить» при пустом правиле «Сотрудники» и не закрывает диалог при ошибке PATCH (#1920)', async () => {
    renderTab({ ...KIND, actions: [] });

    fireEvent.click(screen.getByRole('button', { name: ui.nodeKinds.actions.add }));
    fireEvent.change(screen.getByPlaceholderText(ui.nodeKinds.actions.namePlaceholder), {
      target: { value: 'Согласовать' },
    });

    // Добавляем правило «Сотрудники» без выбранных пользователей → кнопка «Сохранить» заблокирована.
    fireEvent.click(
      screen.getByRole('tab', { name: new RegExp(ui.nodeKinds.actions.sectionDeciders) }),
    );
    const addDeciderBtn = screen.getByRole('button', { name: ui.nodeKinds.actions.addDecider });
    fireEvent.pointerDown(addDeciderBtn, { button: 0, pointerType: 'mouse' });
    fireEvent.click(addDeciderBtn);
    fireEvent.click(
      await screen.findByRole('menuitem', { name: ui.nodeKinds.actions.deciderEmployees }),
    );

    const saveBtn = screen.getByRole('button', {
      name: ui.nodeKinds.actions.save,
    }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(ui.automation.condition.overrideUsersEmpty);

    // Удаляем пустое правило «Сотрудники» и эмулируем 400 при сохранении — диалог остаётся открыт.
    const removeButtons = screen.getAllByLabelText(ui.automation.settings.removeRule);
    fireEvent.click(removeButtons[removeButtons.length - 1]!);
    expect(saveBtn.disabled).toBe(false);

    mutateAsync.mockRejectedValueOnce(new Error('HTTP 400'));
    fireEvent.click(saveBtn);

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    // Диалог не закрылся, введённое имя сохранилось.
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: ui.nodeKinds.actions.sectionMain }));
    expect(
      (screen.getByPlaceholderText(ui.nodeKinds.actions.namePlaceholder) as HTMLInputElement).value,
    ).toBe('Согласовать');
  });
});
