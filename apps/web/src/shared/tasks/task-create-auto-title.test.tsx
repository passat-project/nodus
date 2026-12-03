// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { normalizeTypeConfig, type CreationForm, type ProcessType } from '@nodus/contracts';

import { buildCreateBody, emptyDraft } from './task-create-draft.js';
import {
  computeTaskCreateState,
  filterCreatableTypes,
  withTitleSlot,
} from './task-create-window-model.js';

const PROJECT_TYPE = '11111111-1111-4111-8111-111111111111';
const OVERTIME_ID = '22222222-2222-4222-8222-222222222222';
const KIT_ID = '33333333-3333-4333-8333-333333333333';

function makeType(id: string, name: string, over?: Partial<ProcessType>): ProcessType {
  return {
    id,
    code: name.toLowerCase(),
    name,
    category: 'task',
    direction: null,
    icon: 'file-text',
    color: 'info',
    description: '',
    creatable: true,
    isSystem: false,
    sortOrder: 0,
    archivedAt: null,
    workflowId: '44444444-4444-4444-8444-444444444444',
    config: normalizeTypeConfig({}),
    creationForm: { fields: [], chips: [] },
    viewer: { canView: true, canCreate: true },
    numbering: null,
    ...over,
  } as ProcessType;
}

describe('автоназвание (hideTitle) и предвыбор типа из фильтра (#437, #438)', () => {
  it('при hideTitle=true кнопка «Создать» активна без названия, префилл названия отключён, а тело шлёт пустой title', () => {
    const form: CreationForm = {
      fields: [],
      chips: [],
      hideTitle: true,
      titleFormula: { kind: 'literal', value: 'Переработка' },
    };
    const overtime = makeType(OVERTIME_ID, 'Переработка', { creationForm: form });
    const draft = emptyDraft({ typeId: OVERTIME_ID });

    expect(withTitleSlot(form)).toEqual([]);
    const state = computeTaskCreateState({
      shownType: overtime,
      form,
      draft,
      initial: draft,
      autoTypeId: null,
      fieldDefs: [],
      invalidKeys: new Set(),
      structureRequired: false,
      structureLoading: false,
      preview: false,
      companyTimezone: 'Europe/Minsk',
    });
    expect(state.canSubmit).toBe(true);
    expect(state.missingCount).toBe(0);

    // Даже если ранее в черновике был текст от другого типа — скрытое название отправляет пустой title.
    const body = buildCreateBody({ ...draft, title: 'Случайный текст' }, {}, form);
    expect(body.title).toBe('');
  });

  it('preferredTypeId сохраняет выбранный тип (например «Комплект» с withoutProject=false) в списке доступных и требует проект', () => {
    const kit = makeType(KIT_ID, 'Комплект', {
      config: normalizeTypeConfig({
        creation: { withoutProject: false, excludedProjectTypeIds: [], folderKindId: null },
      }),
    });
    const overtime = makeType(OVERTIME_ID, 'Переработка');
    const projects = [
      { id: 'p1', typeId: PROJECT_TYPE },
      { id: 'p2', typeId: PROJECT_TYPE },
    ];

    // Без preferredTypeId «Комплект» не предлагается в общем меню (канон #665).
    expect(
      filterCreatableTypes([overtime, kit], false, null, [], undefined, projects).map((t) => t.id),
    ).toEqual([OVERTIME_ID]);

    // С preferredTypeId (открыли «Создать» с вкладки «Комплект») — «Комплект» сохраняется.
    expect(
      filterCreatableTypes([overtime, kit], false, null, [], undefined, projects, KIT_ID).map(
        (t) => t.id,
      ),
    ).toEqual([OVERTIME_ID, KIT_ID]);

    const draft = emptyDraft({ typeId: KIT_ID, title: 'КЖ-1' });
    const withoutProj = computeTaskCreateState({
      shownType: kit,
      form: { fields: [], chips: [] },
      draft,
      initial: draft,
      autoTypeId: null,
      fieldDefs: [],
      invalidKeys: new Set(),
      structureRequired: false,
      structureLoading: false,
      preview: false,
      companyTimezone: 'Europe/Minsk',
    });
    expect(withoutProj.canSubmit).toBe(false);
    expect(withoutProj.missingCount).toBe(1);

    const withProj = computeTaskCreateState({
      shownType: kit,
      form: { fields: [], chips: [] },
      draft: { ...draft, values: { project: 'p1' } },
      initial: draft,
      autoTypeId: null,
      fieldDefs: [],
      invalidKeys: new Set(),
      structureRequired: false,
      structureLoading: false,
      preview: false,
      companyTimezone: 'Europe/Minsk',
    });
    expect(withProj.canSubmit).toBe(true);
  });
});
