import { describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition, CustomFieldValues } from '@nodus/contracts';

import type {
  DictionaryItemRef,
  DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import {
  MAX_SEARCHABLE_ATTRS_KEYWORDS_CHARS,
  MAX_SEARCHABLE_ATTRS_PER_ENTITY,
  MAX_SEARCHABLE_ATTR_VALUE_CHARS,
  extractSearchableAttrsBatch,
} from './searchable-attrs.helper.js';
import { CustomFieldRegistryProvider } from './custom-field-registry.provider.js';

/** Создаёт минимальное определение кастомного поля нужного типа для unit-теста. */
function makeDef(
  id: string,
  name: string,
  type: CustomFieldDefinition['type'],
  extra: Partial<CustomFieldDefinition> = {},
): CustomFieldDefinition {
  return {
    id,
    name,
    type,
    isCompany: false,
    settings: {},
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    ...extra,
  } as unknown as CustomFieldDefinition;
}

describe('extractSearchableAttrsBatch (#1395)', () => {
  it('индексирует только белый список безопасных типов и батчем резолвит справочники', async () => {
    const defText = makeDef('f-text', 'Шифр объекта', 'text');
    const defCounter = makeDef('f-counter', 'Номер комплекта', 'counter');
    const defNumber = makeDef('f-num', 'Этажность', 'number');
    const defMoney = makeDef('f-money', 'Бюджет', 'money');
    const defLink = makeDef('f-link', 'Папка CAD', 'link');
    const defEnum = makeDef('f-enum', 'Стадия', 'enum');
    const defMulti = makeDef('f-multi', 'Разделы', 'enum', { settings: { multiple: true } });
    const defCompany = makeDef('f-company', 'Глобальная', 'text', { isCompany: true });

    // Опасные ссылочные и зашумляющие типы — должны быть строго исключены.
    const defProject = makeDef('f-project', 'Секретный проект', 'project');
    const defTask = makeDef('f-task', 'Связанная задача', 'task');
    const defUser = makeDef('f-user', 'ГИП', 'user');
    const defLong = makeDef('f-long', 'Примечание', 'long_text');
    const defBool = makeDef('f-bool', 'Срочно', 'bool');
    const defDate = makeDef('f-date', 'Дата', 'date');

    const itemRefs = vi.fn(async (ids: readonly string[]): Promise<DictionaryItemRef[]> => {
      const catalog: Record<string, DictionaryItemRef> = {
        'cur-byn': {
          id: 'cur-byn',
          dictionaryId: 'd-cur',
          name: 'Белорусский рубль',
          code: 'BYN',
          isActive: true,
          color: null,
        },
        'stage-p': {
          id: 'stage-p',
          dictionaryId: 'd-stage',
          name: 'Архитектурный проект',
          code: 'А',
          isActive: true,
          color: null,
        },
        'sec-kr': {
          id: 'sec-kr',
          dictionaryId: 'd-sec',
          name: 'Конструкции',
          code: 'КР',
          isActive: true,
          color: null,
        },
        'sec-ar': {
          id: 'sec-ar',
          dictionaryId: 'd-sec',
          name: 'Архитектура',
          code: 'АР',
          isActive: true,
          color: null,
        },
      };
      return ids.map((id) => catalog[id]).filter((x): x is DictionaryItemRef => Boolean(x));
    });
    const dictReader = { itemRefs } as unknown as DictionaryReader;

    const values: CustomFieldValues = {
      'f-text': '2053-АР',
      'f-counter': 'КМ-014',
      'f-num': 12,
      'f-money': { amount: 45000, currencyId: 'cur-byn' },
      'f-link': 'https://docs.local/cad',
      'f-enum': 'stage-p',
      'f-multi': ['sec-kr', 'sec-ar'],
      'f-company': 'секретная глобальная переменная',
      'f-project': '00000000-0000-4000-8000-000000000999',
      'f-task': '00000000-0000-4000-8000-000000000888',
      'f-user': '00000000-0000-4000-8000-000000000777',
      'f-long': 'Очень длинный текст примечания, который не должен попадать в keywords',
      'f-bool': true,
      'f-date': '2026-12-11',
    };

    const [res] = await extractSearchableAttrsBatch(
      [
        defText,
        defCounter,
        defNumber,
        defMoney,
        defLink,
        defEnum,
        defMulti,
        defCompany,
        defProject,
        defTask,
        defUser,
        defLong,
        defBool,
        defDate,
      ],
      [values],
      dictReader,
    );

    expect(itemRefs).toHaveBeenCalledTimes(1);
    expect(res?.attrs).toEqual([
      { label: 'Шифр объекта', value: '2053-АР' },
      { label: 'Номер комплекта', value: 'КМ-014' },
      { label: 'Этажность', value: '12' },
      { label: 'Бюджет', value: '45000 BYN' },
      { label: 'Папка CAD', value: 'https://docs.local/cad' },
      { label: 'Стадия', value: 'Архитектурный проект' },
      { label: 'Разделы', value: 'Конструкции, Архитектура' },
    ]);
    expect(res?.keywords).toContain('2053-АР');
    expect(res?.keywords).toContain('КМ-014');
    expect(res?.keywords).toContain('45000');
    expect(res?.keywords).toContain('BYN');
    expect(res?.keywords).toContain('КР');
    expect(res?.keywords).not.toContain('00000000-0000-4000-8000-000000000999');
    expect(res?.keywords).not.toContain('секретная глобальная');
    expect(res?.keywords).not.toContain('Очень длинный текст');
    expect(res?.keywords).not.toContain('2026-12-11');
  });

  it('соблюдает лимиты: ≤ 12 пар attrs, значение ≤ 80 символов, keywords ≤ 500 символов', async () => {
    const defs = Array.from({ length: 16 }, (_, i) => makeDef(`f-${i}`, `Атрибут ${i}`, 'text'));
    const values: CustomFieldValues = {};
    for (let i = 0; i < 16; i += 1) {
      values[`f-${i}`] = `ДлинноеЗначение_${i}_` + 'Я'.repeat(100);
    }

    const [res] = await extractSearchableAttrsBatch(defs, [values], undefined);
    expect(res?.attrs).toHaveLength(MAX_SEARCHABLE_ATTRS_PER_ENTITY);
    for (const attr of res?.attrs ?? []) {
      expect(attr.value.length).toBeLessThanOrEqual(MAX_SEARCHABLE_ATTR_VALUE_CHARS);
    }
    expect((res?.keywords ?? '').length).toBeLessThanOrEqual(MAX_SEARCHABLE_ATTRS_KEYWORDS_CHARS);
  });

  it('CustomFieldRegistryProvider.extractSearchableAttrs обрабатывает пустой и непустой батч', async () => {
    const provider = new CustomFieldRegistryProvider(
      { list: vi.fn(async () => [{ id: 'f1' }]) } as never,
      {
        toDtos: vi.fn(async () => [{ id: 'f1', name: 'Шифр', type: 'text', isCompany: false }]),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      { setContext: vi.fn() } as never,
      undefined,
    );
    expect(await provider.extractSearchableAttrs([])).toEqual([]);
    expect(await provider.extractSearchableAttrs([{}])).toEqual([{ keywords: '', attrs: [] }]);
    expect(await provider.extractSearchableAttrs([{ f1: '2053-АР' }])).toEqual([
      { keywords: '2053-АР', attrs: [{ label: 'Шифр', value: '2053-АР' }] },
    ]);
  });
});
