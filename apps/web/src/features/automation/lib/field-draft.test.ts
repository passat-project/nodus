import { describe, expect, it } from 'vitest';
import type { CustomFieldDefinition, DictionaryItem } from '@nodus/contracts';
import { createCustomFieldBodySchema, updateCustomFieldBodySchema } from '@nodus/contracts';

import {
  DRAFT_PREFIX,
  draftIssues,
  draftOf,
  draftType,
  emptyDraft,
  withFamily,
} from './field-draft.js';
import { createBody, listDefault, patchBody, scalarDefault } from './field-draft-bodies.js';

const ID = '50000000-0000-4000-8000-000000000001';
const DICT = '50000000-0000-4000-8000-000000000002';
const ITEM_A = '50000000-0000-4000-8000-00000000000a';
const ITEM_B = '50000000-0000-4000-8000-00000000000b';

function definition(partial: Partial<CustomFieldDefinition>): CustomFieldDefinition {
  return {
    id: ID,
    number: 1,
    type: 'text',
    name: 'Атрибут',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
    sortOrder: 0,
    createdAt: '2026-10-25T00:00:00.000Z',
    updatedAt: '2026-10-25T00:00:00.000Z',
    ...partial,
  };
}

const items = [
  {
    id: ITEM_A,
    dictionaryId: DICT,
    parentId: null,
    code: null,
    name: 'А',
    color: null,
    sortOrder: 0,
    isActive: true,
  },
  {
    id: ITEM_B,
    dictionaryId: DICT,
    parentId: null,
    code: null,
    name: 'Б',
    color: null,
    sortOrder: 1,
    isActive: true,
  },
] as const satisfies readonly DictionaryItem[];

describe('черновик окна атрибута (#431, ревизия UI)', () => {
  it('тип — из семейства и модификатора', () => {
    const text = withFamily(emptyDraft, 'text');
    expect(draftType(text)).toBe('text');
    expect(draftType({ ...text, modifier: true })).toBe('long_text');
    expect(draftType({ ...withFamily(emptyDraft, 'list'), modifier: true })).toBe('multienum');
    expect(draftType(emptyDraft)).toBeNull();
  });

  it('смена семейства сбрасывает настройки и умолчание прежнего типа', () => {
    const number = { ...withFamily(emptyDraft, 'number'), defaultMode: 'static' as const };
    const text = withFamily(number, 'text');
    expect(text.settings).toEqual({});
    expect(text.defaultMode).toBe('none');
    expect(withFamily(emptyDraft, 'number').settings).toEqual({ precision: 0 });
  });

  it('counter не принимает и не отправляет обычные формулы мест (#630)', () => {
    const text = {
      ...withFamily(emptyDraft, 'text'),
      bindingFormulas: { [ID]: { kind: 'literal' as const, value: 'текст' } },
    };
    const counter = { ...withFamily(text, 'counter'), name: 'Номер' };
    expect(counter.bindingFormulas).toEqual({});

    const body = createBody(counter, {});
    expect(body.bindingFormulas).toBeUndefined();
    expect(createCustomFieldBodySchema.safeParse(body).success).toBe(true);

    const legacy = definition({
      type: 'counter',
      bindingFormulas: text.bindingFormulas,
      numbering: {
        rule: counter.numbering,
        onCreate: [],
        preview: '1',
        issuedCount: 0,
      },
    });
    expect(draftOf(legacy, []).bindingFormulas).toEqual({});
    expect(patchBody(legacy, draftOf(legacy, []), null)).toBeNull();
  });

  it('проверка: имя, тип, варианты без пустых и повторов', () => {
    expect(draftIssues(emptyDraft)).toEqual(['name', 'family']);
    const list = { ...withFamily(emptyDraft, 'list'), name: 'Вид' };
    expect(draftIssues(list)).toEqual(['options']);
    const dup = {
      ...list,
      options: [
        { id: 'draft:1', name: 'А', color: null },
        { id: 'draft:2', name: ' а ', color: null },
      ],
    };
    expect(draftIssues(dup)).toEqual(['optionsDuplicate']);
  });

  it('умолчание списка — отмеченные варианты, временные id → серверные', () => {
    const tmp = `${DRAFT_PREFIX}x`;
    const draft = {
      ...withFamily(emptyDraft, 'list'),
      options: [
        { id: ITEM_A, name: 'А', color: null },
        { id: tmp, name: 'Новый', color: null },
      ],
      defaultOptionIds: [tmp, 'удалённый'],
    };
    const created = '50000000-0000-4000-8000-0000000000cc';
    expect(listDefault(draft, 'enum', new Map([[tmp, created]]))).toEqual({
      kind: 'static',
      value: created,
    });
    expect(
      listDefault(
        { ...draft, defaultOptionIds: [ITEM_A, tmp] },
        'multienum',
        new Map([[tmp, created]]),
      ),
    ).toEqual({ kind: 'static', value: [ITEM_A, created] });
    expect(listDefault({ ...draft, defaultOptionIds: [] }, 'enum', new Map())).toBeNull();
  });

  it('режим «Нет» отбрасывает выбранное значение', () => {
    const draft = {
      ...withFamily(emptyDraft, 'text'),
      defaultValue: { kind: 'static' as const, value: 'x' },
    };
    expect(scalarDefault({ ...draft, defaultMode: 'none' })).toBeNull();
    expect(scalarDefault({ ...draft, defaultMode: 'static' })).toEqual(draft.defaultValue);
  });

  it('тело создания проходит схему контракта (привязки, подсказка, точность)', () => {
    const draft = {
      ...withFamily(emptyDraft, 'number'),
      name: ' Площадь ',
      hint: '  м² ',
      settings: { precision: 2 },
      bindings: { processTypeIds: [ID], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
    };
    const body = createBody(draft, {});
    expect(createCustomFieldBodySchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      name: 'Площадь',
      hint: 'м²',
      settings: { precision: 2 },
      bindings: { processTypeIds: [ID], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
    });
  });

  it('глобальная переменная создаётся без привязок (Р7)', () => {
    const draft = {
      ...withFamily(emptyDraft, 'number'),
      name: 'Срок мобализации, дней',
      isCompany: true,
      companyValue: 14,
      bindings: { processTypeIds: [ID], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
    };
    const body = createBody(draft, {});
    expect(createCustomFieldBodySchema.safeParse(body).success).toBe(true);
    expect(body.isCompany).toBe(true);
    expect(body.bindings).toBeUndefined();
  });

  it('черновик сохранённого списка и правка — только изменённые ключи', () => {
    const saved = definition({
      type: 'enum',
      settings: { dictionaryId: DICT },
      dictionary: { id: DICT, code: 'list-1', name: 'Вид', isSystem: false },
      defaultValue: { kind: 'static', value: ITEM_B },
    });
    const draft = draftOf(saved, items);
    expect(draft.options).toEqual([
      { id: ITEM_A, name: 'А', color: null },
      { id: ITEM_B, name: 'Б', color: null },
    ]);
    expect(draft.defaultOptionIds).toEqual([ITEM_B]);
    expect(patchBody(saved, draft, saved.defaultValue)).toBeNull();

    const next = {
      ...draft,
      modifier: true,
      bindings: { processTypeIds: [ID], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
    };
    const body = patchBody(saved, next, listDefault(next, 'multienum', new Map()));
    expect(body).toEqual({
      type: 'multienum',
      bindings: { processTypeIds: [ID], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
      defaultValue: { kind: 'static', value: [ITEM_B] },
    });
    expect(updateCustomFieldBodySchema.safeParse(body).success).toBe(true);
  });

  it('правка списка без права на справочники не теряет умолчание (#491)', () => {
    const saved = definition({
      type: 'enum',
      settings: { dictionaryId: DICT },
      dictionary: { id: DICT, code: 'list-1', name: 'Вид', isSystem: false },
      defaultValue: { kind: 'static', value: ITEM_B },
    });
    const draft = draftOf(saved, items);
    // Варианты только для чтения; пользователь меняет лишь название.
    const renamed = { ...draft, name: 'Новое название' };
    // id вариантов уже серверные — умолчание вычисляется без маппинга.
    const defaultValue = listDefault(renamed, 'enum', new Map());
    expect(patchBody(saved, renamed, defaultValue)).toEqual({ name: 'Новое название' });
  });
});

describe('«Карточка сотрудника» (#814): тело создания и правки', () => {
  const employeeDraft = {
    ...withFamily(emptyDraft, 'text'),
    name: 'Юридическая должность',
    bindings: { ...emptyDraft.bindings, employeeCard: true },
  };

  it('создание: employeeCard в bindings, умолчание и отчёты уходят как есть', () => {
    const body = createBody(employeeDraft, {
      defaultValue: { kind: 'static', value: 'Юрист' } as never,
    });
    expect(body.bindings).toEqual(expect.objectContaining({ employeeCard: true }));
    expect(body.defaultValue).toEqual({ kind: 'static', value: 'Юрист' });
    expect(body.reportIndexed).toBe(false);
    expect(createCustomFieldBodySchema.safeParse(body).success).toBe(true);
  });

  it('обязательность при приглашении уходит только с карточкой сотрудника', () => {
    const draft = {
      ...employeeDraft,
      requiredOnInvite: true,
    };
    expect(createBody(draft, {}).requiredOnInvite).toBe(true);
    expect(
      createBody({ ...draft, bindings: { ...draft.bindings, employeeCard: false } }, {})
        .requiredOnInvite,
    ).toBe(false);
  });

  it('правка: включение обязательности уходит в тело', () => {
    const saved = definition({
      bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: true },
    });
    const draft = { ...draftOf(saved, []), requiredOnInvite: true };
    expect(patchBody(saved, draft, null)).toMatchObject({ requiredOnInvite: true });
  });

  it('правка: снятие галочки уходит в bindings, механики записей отправляются', () => {
    const saved = definition({
      name: 'Юридическая должность',
      bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: true },
    });
    const draft = {
      ...employeeDraft,
      name: 'Юр. должность',
      bindings: {
        processTypeIds: [ID],
        projectTypeIds: [],
        nodeKindIds: [],
        employeeCard: false,
      },
      defaultMode: 'static' as const,
      defaultValue: { kind: 'static' as const, value: 'Юрист' },
      reportIndexed: true,
    };
    const body = patchBody(saved, draft, { kind: 'static', value: 'Юрист' });
    expect(body).toEqual(
      expect.objectContaining({
        name: 'Юр. должность',
        bindings: expect.objectContaining({ employeeCard: false, processTypeIds: [ID] }),
        defaultValue: { kind: 'static', value: 'Юрист' },
        reportIndexed: true,
      }),
    );
    expect(body).not.toHaveProperty('isEmployee');
    expect(updateCustomFieldBodySchema.safeParse(body).success).toBe(true);
  });
});
