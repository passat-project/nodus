// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { emptyDraft, mergeDraftRefs, type FieldDraft } from '../../lib/field-draft.js';
import { FieldDialogForm } from './field-dialog-form.js';

/**
 * Значение глобальной переменной в окне атрибута (#646): выбранная ссылка
 * должна попадать в `companyRefs` черновика, иначе редактор показывает
 * «Запись недоступна», а сохранение уходит без имён до ответа сервера.
 */

const captured = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));

vi.mock('../../../../shared/custom-fields/value-editor.js', () => ({
  CustomFieldEditor: (props: Record<string, unknown>) => {
    captured.props.push(props);
    return null;
  },
}));

// Панель счётчика и секция встроенного фильтра здесь не проверяются, а им нужен QueryClient.
vi.mock('./counter-panel.js', () => ({ CounterPanel: () => null }));
vi.mock('./field-filter-section.js', () => ({ FieldFilterSection: () => null }));

// Пикер «Где используется» тянет справочники: в тесте формы достаточно пустых.
vi.mock('../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));
vi.mock('../../../../shared/api/projects-list.js', () => ({
  useProjectTypes: () => ({ data: [] }),
}));
vi.mock('../../api/automation-api.js', () => ({
  useProcessTypes: () => ({ data: [] }),
}));

const OLD: CustomFieldRef = {
  kind: 'project',
  id: '00000000-0000-4000-8000-0000000000b1',
  name: 'Старый проект',
  avatarUrl: null,
  archived: false,
};
const PICKED: CustomFieldRef = {
  kind: 'project',
  id: '00000000-0000-4000-8000-0000000000b2',
  name: 'Новый проект',
  avatarUrl: null,
  archived: false,
};

const draft: FieldDraft = {
  ...emptyDraft,
  family: 'project',
  name: 'Головной проект',
  isCompany: true,
  companyValue: OLD.id,
  companyRefs: [OLD],
};

function renderForm(onChange = vi.fn()) {
  render(
    <FieldDialogForm
      draft={draft}
      definition={null}
      shared={false}
      disabled={false}
      optionsReadOnly={false}
      errors={{}}
      issues={[]}
      currencyFallback={null}
      removedOptions={0}
      suggestion={null}
      onOpenSuggestion={vi.fn()}
      onChange={onChange}
    />,
  );
  return onChange;
}

afterEach(() => {
  cleanup();
  captured.props.length = 0;
});

describe('окно атрибута: ссылки значения глобальной переменной (#646)', () => {
  it('редактор получает ссылки черновика, а не только сохранённые', () => {
    renderForm();
    expect(captured.props).toHaveLength(1);
    expect(captured.props[0]!.refs).toEqual([OLD]);
  });

  it('выбранная ссылка мержится в черновик вместе со значением', () => {
    const onChange = renderForm();
    const onCommit = captured.props[0]!.onCommit as (value: string, refs: CustomFieldRef[]) => void;
    onCommit(PICKED.id, [PICKED]);
    expect(onChange).toHaveBeenCalledWith({
      companyValue: PICKED.id,
      companyRefs: [OLD, PICKED],
    });
  });
});

describe('место использования «Карточка сотрудника» (#814)', () => {
  const employeeDraft: FieldDraft = {
    ...emptyDraft,
    family: 'text',
    name: 'Юридическая должность',
    bindings: { ...emptyDraft.bindings, employeeCard: true },
  };

  function renderWith(draft: FieldDraft) {
    const onChange = vi.fn();
    render(
      <FieldDialogForm
        draft={draft}
        definition={null}
        shared={false}
        disabled={false}
        optionsReadOnly={false}
        errors={{}}
        issues={[]}
        currencyFallback={null}
        removedOptions={0}
        suggestion={null}
        onOpenSuggestion={vi.fn()}
        onChange={onChange}
      />,
    );
    return onChange;
  }

  it('только карточка сотрудника: «Где используется» и механики записей видны (окно не прыгает)', () => {
    renderWith(employeeDraft);
    // Третьей радиокнопки больше нет — остались два вида.
    expect(screen.queryByRole('radio', { name: /Атрибут сотрудника/ })).toBeNull();
    expect(screen.getByRole('radio', { name: /Атрибут записей/ })).not.toBeNull();
    expect(screen.getByRole('radio', { name: /Глобальная переменная/ })).not.toBeNull();
    expect(screen.getByText(ui.customFields.bind.field)).not.toBeNull();
    expect(screen.getByText(ui.customFields.bind.employeeCard)).not.toBeNull();
    // Секции мест-записей не скрываются по галочке: иначе окно меняет высоту
    // и прыгает под курсором (решение 01.12). Карточка их просто не исполняет.
    expect(screen.getByText(ui.customFields.dialog.reportIndexed)).not.toBeNull();
    expect(screen.getByText(ui.customFields.dialog.defaultValue)).not.toBeNull();
  });

  it('карточка + тип задачи: механики записей видны и работают для задачи', () => {
    renderWith({
      ...employeeDraft,
      bindings: {
        ...employeeDraft.bindings,
        processTypeIds: ['30000000-0000-4000-8000-000000000001'],
      },
    });
    expect(screen.getByText(ui.customFields.dialog.reportIndexed)).not.toBeNull();
    expect(screen.getByText(ui.customFields.dialog.defaultValue)).not.toBeNull();
  });

  it('«Глобальная переменная» очищает bindings вместе с карточкой и bindingFormulas', () => {
    const onChange = renderWith({
      ...employeeDraft,
      bindingFormulas: {
        '30000000-0000-4000-8000-000000000001': { kind: 'literal', value: 'x' },
      },
    });
    fireEvent.click(screen.getByRole('radio', { name: /Глобальная переменная/ }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        isCompany: true,
        bindings: expect.objectContaining({ employeeCard: false }),
        bindingFormulas: {},
      }),
    );
  });

  it('галочка «Карточка сотрудника» снимается кликом — bindings и очищенные bindingFormulas уходят в onChange', () => {
    const onChange = renderWith({
      ...employeeDraft,
      bindingFormulas: {
        '30000000-0000-4000-8000-000000000001': { kind: 'literal', value: 'orphan' },
      },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /Карточка сотрудника/ }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        bindings: expect.objectContaining({ employeeCard: false }),
        bindingFormulas: {},
        requiredOnInvite: false,
      }),
    );
  });

  it('обязательный атрибут: секция приглашения в общей сетке параметров', () => {
    const onChange = renderWith(employeeDraft);
    const inviteHeading = screen.getByText(ui.customFields.dialog.inviteSection);
    const parameterGrid = inviteHeading.closest('.grid');
    expect(parameterGrid).not.toBeNull();
    expect(parameterGrid?.className).toContain('grid-cols-2');
    expect(
      within(parameterGrid as HTMLElement).getByText(ui.customFields.dialog.settings),
    ).not.toBeNull();
    expect(
      within(parameterGrid as HTMLElement).getByText(ui.customFields.dialog.visibility),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: ui.customFields.dialog.requiredOnInvite }));
    expect(onChange).toHaveBeenCalledWith({ requiredOnInvite: true });

    cleanup();
    renderWith({
      ...employeeDraft,
      bindings: { ...employeeDraft.bindings, employeeCard: false },
    });
    expect(
      screen.queryByRole('switch', { name: ui.customFields.dialog.requiredOnInvite }),
    ).toBeNull();
    expect(screen.queryByText(ui.customFields.dialog.inviteSection)).toBeNull();

    // Семейство без собственных настроек (например дата): секции «Отчёты» и
    // «Приглашение сотрудника» всё равно остаются в двухколоночной сетке.
    cleanup();
    renderWith({ ...employeeDraft, family: 'date' });
    const dateInviteGrid = screen.getByText(ui.customFields.dialog.inviteSection).closest('.grid');
    expect(dateInviteGrid).not.toBeNull();
    expect(dateInviteGrid?.className).toContain('grid-cols-2');
    expect(
      within(dateInviteGrid as HTMLElement).getByText(ui.customFields.dialog.visibility),
    ).not.toBeNull();
  });

  it('«Атрибут записей» возвращает обычный вид', () => {
    const onChange = renderWith({ ...employeeDraft, isCompany: true });
    fireEvent.click(screen.getByRole('radio', { name: /Атрибут записей/ }));
    expect(onChange).toHaveBeenCalledWith({ isCompany: false });
  });
});

describe('mergeDraftRefs', () => {
  it('свежая ссылка заменяет старую по kind:id, порядок сохраняется', () => {
    const updated = { ...OLD, name: 'Переименован' };
    expect(mergeDraftRefs([OLD], [updated])).toEqual([updated]);
    expect(mergeDraftRefs([OLD], [PICKED])).toEqual([OLD, PICKED]);
    expect(mergeDraftRefs([OLD])).toEqual([OLD]);
  });
});
