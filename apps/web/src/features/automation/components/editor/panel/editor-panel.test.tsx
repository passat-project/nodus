// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

vi.mock('./transition-sections.js', () => ({
  ShowConditionsSection: () => <p>условия</p>,
  ChecksSection: () => <p>проверки</p>,
  RulesSection: () => <p>правила</p>,
}));
vi.mock('./transition-roles-section.js', () => ({ RolesSection: () => <p>роли</p> }));
vi.mock('./transition-deciders-section.js', () => ({ DecidersSection: () => <p>решающие</p> }));
vi.mock('./transition-press-section.js', () => ({
  TransitionPressSection: () => <p>сбор</p>,
  pressSummary: () => 'Нет',
}));
vi.mock('./steps-section.js', () => ({ StepsSection: () => <p>шаги</p> }));
vi.mock('./window-section.js', () => ({ WindowSection: () => <p>окно</p> }));
vi.mock('../window-builder/transition-window-builder.js', () => ({
  TransitionWindowBuilder: () => null,
}));

import { useRouteDocStore } from '../../../model/route-doc-store.js';
import { EditorPanel } from './editor-panel.js';

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const T1 = '00000000-0000-4000-8000-0000000000t9';
const A1 = '00000000-0000-4000-8000-0000000000a1';

const workflow = {
  id: '00000000-0000-4000-8000-0000000000w1',
  version: 1,
  stageEntityCounts: {},
  document: {
    stages: [
      {
        id: S1,
        code: null,
        name: 'В работе',
        color: 'info',
        systemState: 'active',
        outcome: null,
        resultIssued: false,
        isInitial: true,
        sortOrder: 0,
      },
      {
        id: S2,
        code: null,
        name: 'Готово',
        color: 'success',
        systemState: 'closed',
        outcome: 'success',
        resultIssued: false,
        isInitial: false,
        sortOrder: 1,
      },
    ],
    transitions: [
      {
        id: T1,
        code: null,
        name: 'Завершить',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: { conditions: [], validators: [], steps: [] },
        form: { enabled: false, sections: [] },
      },
    ],
    actions: [
      {
        id: A1,
        code: null,
        name: 'Проверить данные',
        stageId: S1,
        display: 'button',
        intent: 'service',
        sortOrder: 0,
        rules: { conditions: [], validators: [], steps: [] },
        form: { enabled: true, sections: [] },
      },
    ],
    layout: { stages: {}, transitions: {} },
  },
} as unknown as WorkflowDetail;

const typeRef = {
  id: '00000000-0000-4000-8000-0000000000t1',
  name: 'Проект',
  category: 'project' as const,
};

beforeEach(() => {
  window.localStorage.clear();
  useRouteDocStore.getState().load(workflow);
  useRouteDocStore.getState().select({ kind: 'stage', id: S1 });
});

afterEach(() => {
  cleanup();
  useRouteDocStore.getState().cancelCreateAction();
  useRouteDocStore.getState().select(null);
});

describe('EditorPanel — действия в центральном окне (#856)', () => {
  it('клик по действию в статусе открывает центральное окно, не закрывая панель статуса; удаление закрывает окно', () => {
    render(<EditorPanel workflow={workflow} type={typeRef} scope="project" readOnly={false} />);

    fireEvent.click(screen.getByText('Проверить данные'));
    expect(
      screen.getByText(`${ui.automation.settings.titleAction} «Проверить данные»`),
    ).toBeTruthy();
    // Правая панель осталась на статусе.
    expect(useRouteDocStore.getState().selection).toEqual({ kind: 'stage', id: S1 });

    fireEvent.click(screen.getByRole('button', { name: ui.automation.panel.deleteAction }));
    expect(useRouteDocStore.getState().document.actions ?? []).toHaveLength(0);
    expect(
      screen.queryByText(`${ui.automation.settings.titleAction} «Проверить данные»`),
    ).toBeNull();
  });

  it('«Добавить действие» открывает окно создания; «Отмена» откатывает схему, «Создать» добавляет действие', () => {
    render(<EditorPanel workflow={workflow} type={typeRef} scope="project" readOnly={false} />);

    // Начали создание → «Отмена» оставляет схему чистой.
    fireEvent.click(screen.getByRole('button', { name: ui.automation.panel.addActionLabel }));
    expect(screen.getByText(ui.automation.settings.titleCreateAction)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(useRouteDocStore.getState().document.actions ?? []).toHaveLength(1);
    expect(useRouteDocStore.getState().dirty).toBe(false);

    // Повторное создание → «Создать» фиксирует действие в схеме.
    fireEvent.click(screen.getByRole('button', { name: ui.automation.panel.addActionLabel }));
    fireEvent.click(
      screen.getByRole('button', { name: ui.automation.settings.createActionSubmit }),
    );
    expect(useRouteDocStore.getState().document.actions ?? []).toHaveLength(2);
    expect(useRouteDocStore.getState().dirty).toBe(true);
  });

  it('выбор действия извне (из «Проблем схемы») открывает центральное окно и возвращает на статус при закрытии', () => {
    act(() => {
      useRouteDocStore.getState().select({ kind: 'action', id: A1 });
    });
    render(<EditorPanel workflow={workflow} type={typeRef} scope="project" readOnly={false} />);

    expect(
      screen.getByText(`${ui.automation.settings.titleAction} «Проверить данные»`),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(useRouteDocStore.getState().selection).toEqual({ kind: 'stage', id: S1 });
  });

  it('размонтирование панели при открытом создании действия откатывает сессию в сторе', () => {
    const { unmount } = render(
      <EditorPanel workflow={workflow} type={typeRef} scope="project" readOnly={false} />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.automation.panel.addActionLabel }));
    expect(useRouteDocStore.getState().creatingAction).not.toBeNull();

    unmount();
    expect(useRouteDocStore.getState().creatingAction).toBeNull();
    expect(useRouteDocStore.getState().document.actions ?? []).toHaveLength(1);
    expect(useRouteDocStore.getState().dirty).toBe(false);
  });

  it('в шапке панели перехода есть кнопка-стрелка «Назад», возвращающая на исходный статус', () => {
    act(() => {
      useRouteDocStore.getState().select({ kind: 'transition', id: T1 });
    });
    render(
      <TooltipProvider>
        <EditorPanel workflow={workflow} type={typeRef} scope="project" readOnly={false} />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.automation.panel.backToStage }));
    expect(useRouteDocStore.getState().selection).toEqual({ kind: 'stage', id: S1 });
  });
});
