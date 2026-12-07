// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessType, WorkflowDraftDocument, WorkflowDraftTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

// Разделы — заглушки: тест про хост окна (состав, счётчики, переключение,
// редактор окна вместо настроек), а не про содержимое разделов.
vi.mock('./element-general-section.js', () => ({
  ElementGeneralSection: () => <p>раздел основное</p>,
}));
vi.mock('./transition-sections.js', () => ({
  ShowConditionsSection: () => <p>раздел условий</p>,
  ChecksSection: () => <p>раздел проверок</p>,
  RulesSection: () => <p>раздел правил</p>,
}));
vi.mock('./transition-roles-section.js', () => ({ RolesSection: () => <p>раздел ролей</p> }));
vi.mock('./transition-deciders-section.js', () => ({ DecidersSection: () => <p>решающие</p> }));
vi.mock('./transition-press-section.js', () => ({ TransitionPressSection: () => <p>сбор</p> }));
vi.mock('./window-section.js', () => ({
  WindowSection: ({ onOpenBuilder }: { onOpenBuilder: () => void }) => (
    <button type="button" onClick={onOpenBuilder}>
      редактировать окно
    </button>
  ),
}));
vi.mock('../window-builder/transition-window-builder.js', () => ({
  TransitionWindowBuilder: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="редактор окна">
      <button type="button" onClick={onClose}>
        готово
      </button>
    </div>
  ),
}));

import { ElementSettingsDialog } from './element-settings-dialog.js';

afterEach(cleanup);

const s = ui.automation.settings;
const stage = (id: string, name: string) => ({
  id,
  code: null,
  name,
  color: 'neutral' as const,
  systemState: 'active' as const,
  outcome: null,
  resultIssued: false,
  isInitial: id === 's1',
  sortOrder: 0,
});
const transition = {
  id: 't1',
  code: null,
  name: 'Завершить',
  fromStageId: 's1',
  toStageId: 's2',
  display: 'primary',
  intent: 'action',
  sortOrder: 0,
  rules: {
    conditions: [],
    validators: [
      { kind: 'no_open_subtasks' },
      {
        kind: 'records',
        title: 'Смежники не приняли',
        query: { subject: { kind: 'subtasks' }, where: [], quantifier: 'all' },
        override: { mode: 'default', extraUserIds: [] },
      },
    ],
    steps: [],
  },
  form: { enabled: false, sections: [] },
} as unknown as WorkflowDraftTransition;
const doc = {
  stages: [stage('s1', 'В работе'), stage('s2', 'Завершена')],
  transitions: [transition],
} as unknown as WorkflowDraftDocument;
const type = (category: 'task' | 'letter') =>
  ({ id: 'ty1', name: 'Тип', category }) as unknown as ProcessType;

function renderDialog(category: 'task' | 'letter', section: 'checks' | 'window' = 'checks') {
  const onSection = vi.fn();
  render(
    <ElementSettingsDialog
      target={{ kind: 'transition', transition }}
      document={doc}
      type={type(category)}
      scope={category}
      readOnly={false}
      section={section}
      onSection={onSection}
      onClose={() => undefined}
    />,
  );
  return onSection;
}

describe('окно настроек кнопки и действия (#1076, #856)', () => {
  it('у задачи — восемь разделов (с «Основным»), у проверок — счётчик, путь кнопки в подзаголовке', () => {
    renderDialog('task');
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs).toHaveLength(8);
    expect(tabs).toContain(`${s.checks}2`);
    expect(screen.getByText('раздел проверок')).toBeTruthy();
    expect(screen.getByText(`${s.titleTransition} «Завершить»`)).toBeTruthy();
    expect(screen.getByText(new RegExp('В работе → Завершена'))).toBeTruthy();
  });

  it('клик по разделу переключает окно, у письма — 7 разделов (без «Решающих»)', () => {
    const onSection = renderDialog('task');
    fireEvent.click(screen.getByRole('tab', { name: ui.automation.panel.sectionWhoSees }));
    expect(onSection).toHaveBeenCalledWith('roles');
    cleanup();
    renderDialog('letter');
    expect(screen.getAllByRole('tab')).toHaveLength(7);
  });

  it('редактор окна открывается вместо настроек и возвращает их на раздел «Окно»', () => {
    renderDialog('task', 'window');
    fireEvent.click(screen.getByRole('button', { name: 'редактировать окно' }));
    expect(screen.getByRole('dialog', { name: 'редактор окна' })).toBeTruthy();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'готово' }));
    expect(screen.getAllByRole('tab')).toHaveLength(8);
  });

  it('в режиме создания нового действия показывает «Отмена» и «Создать»', () => {
    const onClose = vi.fn();
    const onConfirmCreate = vi.fn();
    render(
      <ElementSettingsDialog
        target={{
          kind: 'action',
          action: {
            id: 'a1',
            code: null,
            name: 'Новое действие',
            stageId: 's1',
            display: 'button',
            sortOrder: 0,
            rules: { conditions: [], validators: [], steps: [] },
            form: { enabled: true, sections: [] },
          },
        }}
        document={doc}
        type={type('task')}
        scope="task"
        readOnly={false}
        section="general"
        onSection={vi.fn()}
        creating
        onConfirmCreate={onConfirmCreate}
        onClose={onClose}
      />,
    );
    expect(screen.getByText(s.titleCreateAction)).toBeTruthy();
    expect(screen.getByText('раздел основное')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: s.createActionSubmit }));
    expect(onConfirmCreate).toHaveBeenCalledTimes(1);
  });
});
