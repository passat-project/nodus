// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

// Панель счётчика в этом файле не проверяется, а ей нужен QueryClient.
vi.mock('./counter-panel.js', () => ({ CounterPanel: () => null }));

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

describe('вид использования «Атрибут сотрудника» (#814)', () => {
  const employeeDraft: FieldDraft = {
    ...emptyDraft,
    family: 'text',
    name: 'Юридическая должность',
    isEmployee: true,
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

  it('третья радиокнопка выбрана, привязок и механик записей нет', () => {
    renderWith(employeeDraft);
    const radio = screen.getByRole('radio', { name: /Атрибут сотрудника/ });
    expect(radio.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(ui.customFields.dialog.employeeAllCards)).not.toBeNull();
    expect(screen.queryByText(ui.customFields.bind.field)).toBeNull();
    expect(screen.queryByText(ui.customFields.dialog.reportIndexed)).toBeNull();
    expect(screen.queryByText(ui.customFields.dialog.defaultValue)).toBeNull();
  });

  it('переключение на «Атрибут записей» снимает флаг сотрудника', () => {
    const onChange = renderWith(employeeDraft);
    fireEvent.click(screen.getByRole('radio', { name: /Атрибут записей/ }));
    expect(onChange).toHaveBeenCalledWith({ isCompany: false, isEmployee: false });
  });

  it('выбранный «Счётчик» при выборе вида сбрасывается на текст', () => {
    const onChange = renderWith({ ...emptyDraft, family: 'counter' });
    fireEvent.click(screen.getByRole('radio', { name: /Атрибут сотрудника/ }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ isEmployee: true, family: 'text' }),
    );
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
