import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type CustomFieldDefinition } from '@nodus/contracts';

import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { RegistryRecord } from './registries.repository.js';
import {
  assertRequiredFormSlots,
  buildRegistryRowNumberTarget,
  matchesRegistryRowFilter,
  resolveRowCreateContext,
  stripReadOnlyOnCreate,
} from './registry-row.helpers.js';

const REG_ID = '00000000-0000-4000-8000-000000000010';
const FIELD_TEXT = '00000000-0000-4000-8000-000000000101';
const FIELD_COUNTER = '00000000-0000-4000-8000-000000000102';
const FIELD_FORMULA = '00000000-0000-4000-8000-000000000103';

function def(
  id: string,
  type: CustomFieldDefinition['type'],
  extra: Partial<CustomFieldDefinition> = {},
): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type,
    name: id,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [REG_ID],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    ...extra,
  };
}

describe('registry-row.helpers (#636)', () => {
  it('stripReadOnlyOnCreate: отбрасывает счётчики и оставляет обычные поля', () => {
    const defs = [def(FIELD_TEXT, 'text'), def(FIELD_COUNTER, 'counter')];
    expect(stripReadOnlyOnCreate(defs, { [FIELD_TEXT]: 'АБВ', [FIELD_COUNTER]: '001' })).toEqual({
      [FIELD_TEXT]: 'АБВ',
    });
  });

  it('assertRequiredFormSlots: требует обязательные поля, но пропускает счётчики и формулы привязки', () => {
    const reg = {
      id: REG_ID,
      formJson: {
        fields: [
          { fieldId: FIELD_TEXT, state: 'required' },
          { fieldId: FIELD_COUNTER, state: 'required' },
          { fieldId: FIELD_FORMULA, state: 'required' },
        ],
      },
    } as unknown as RegistryRecord;
    const defs = [
      def(FIELD_TEXT, 'text'),
      def(FIELD_COUNTER, 'counter'),
      def(FIELD_FORMULA, 'number', {
        bindingFormulas: { [REG_ID]: { kind: 'literal', value: 1 } as never },
      }),
    ];

    expect(() => assertRequiredFormSlots(reg, defs, {})).toThrowError(
      expect.objectContaining({ code: ErrorCode.REGISTRY_FIELDS_REQUIRED }),
    );
    expect(() => assertRequiredFormSlots(reg, defs, { [FIELD_TEXT]: 'Значение' })).not.toThrow();
  });

  it('buildRegistryRowNumberTarget: собирает цепочку папок от узла к корню', async () => {
    const projects = {
      numberContext: vi.fn(async () => ({
        projects: [
          {
            id: 'p1',
            name: 'Проект 1',
            typeId: 'pt1',
            portfolioId: 'pf1',
            values: { a: '1' },
            createdAt: new Date(),
          },
        ],
        nodes: [
          {
            id: 'n1',
            projectId: 'p1',
            parentId: null,
            kindId: 'nk-root',
            name: 'Корень',
            values: { k: 'root' },
            createdAt: new Date(),
          },
          {
            id: 'n2',
            projectId: 'p1',
            parentId: 'n1',
            kindId: 'nk-child',
            name: 'Вложенная',
            values: { k: 'child' },
            createdAt: new Date(),
          },
        ],
      })),
    };
    const target = await buildRegistryRowNumberTarget(
      projects as unknown as ProjectReader,
      REG_ID,
      'p1',
      'n2',
      't1',
      { [FIELD_TEXT]: 'X' },
    );
    expect(target.host).toBe('registry_row');
    expect(target.portfolioId).toBe('pf1');
    expect(target.folders).toEqual([
      { id: 'n2', kindId: 'nk-child' },
      { id: 'n1', kindId: 'nk-root' },
    ]);
  });

  it('matchesRegistryRowFilter: поддерживает eq, ne, contains, сравнения чисел и filled/not_filled', () => {
    const values = { [FIELD_TEXT]: 'Договор №12', [FIELD_FORMULA]: 150 };
    expect(
      matchesRegistryRowFilter(values, {
        fieldId: FIELD_TEXT,
        op: 'contains',
        value: 'договор',
      }),
    ).toBe(true);
    expect(
      matchesRegistryRowFilter(values, {
        fieldId: FIELD_FORMULA,
        op: 'gte',
        value: 100,
      }),
    ).toBe(true);
    expect(
      matchesRegistryRowFilter(values, {
        fieldId: FIELD_COUNTER,
        op: 'not_filled',
      }),
    ).toBe(true);
    expect(
      matchesRegistryRowFilter(values, {
        fieldId: FIELD_TEXT,
        op: 'eq',
        value: 'Договор №12',
      }),
    ).toBe(true);

    // Пустое поле не может удовлетворять числовым неравенствам или eq с непустым значением.
    expect(matchesRegistryRowFilter({}, { fieldId: FIELD_FORMULA, op: 'lt', value: 100 })).toBe(
      false,
    );
    expect(
      matchesRegistryRowFilter({ [FIELD_TEXT]: '' }, { fieldId: FIELD_TEXT, op: 'eq', value: 'x' }),
    ).toBe(false);
    expect(
      matchesRegistryRowFilter({ [FIELD_TEXT]: '' }, { fieldId: FIELD_TEXT, op: 'ne', value: 'x' }),
    ).toBe(true);

    // Денежные значения: сравниваются только при совпадении валюты.
    const money = { [FIELD_FORMULA]: { amount: 500, currencyId: 'byn' } };
    expect(
      matchesRegistryRowFilter(money, {
        fieldId: FIELD_FORMULA,
        op: 'gte',
        value: { amount: 400, currencyId: 'byn' },
      }),
    ).toBe(true);
    expect(
      matchesRegistryRowFilter(money, {
        fieldId: FIELD_FORMULA,
        op: 'gte',
        value: { amount: 400, currencyId: 'usd' },
      }),
    ).toBe(false);

    // Множественные значения (массивы): проверка вхождения элемента.
    expect(
      matchesRegistryRowFilter(
        { [FIELD_TEXT]: ['a', 'b'] },
        { fieldId: FIELD_TEXT, op: 'eq', value: 'b' },
      ),
    ).toBe(true);
  });

  it('resolveRowCreateContext: проверяет projectId первым, унифицирует 404 и не подставляет скрытый проект письма', async () => {
    const actor = {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'u@nodus.local',
      displayName: 'Иван',
      permissions: [],
    };
    const hiddenProject = '00000000-0000-4000-8000-000000000201';
    const letterId = '00000000-0000-4000-8000-000000000202';

    // При явном скрытом `projectId` письмо даже не читается, ошибка унифицирована.
    const letters = {
      visibleFor: vi.fn(async () => true),
      refs: vi.fn(async () => [{ id: letterId, projectId: hiddenProject, deleted: false }]),
    };
    const projects = {
      refsFor: vi.fn(async () => []),
      assertNodeAllowed: vi.fn(async () => undefined),
    };
    const tasks = {
      visibleFor: vi.fn(async () => true),
      refs: vi.fn(async () => []),
    };
    await expect(
      resolveRowCreateContext(
        actor as never,
        { projectId: hiddenProject, letterId },
        { projects: projects as never, tasks: tasks as never, letters: letters as never },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_SCOPE_FORBIDDEN,
      message: 'Scope not accessible',
      httpStatus: 404,
    });
    expect(letters.visibleFor).not.toHaveBeenCalled();

    // Без явного `projectId`, если письмо доступно, но его проект скрыт — `projectId` остаётся null.
    const resolved = await resolveRowCreateContext(
      actor as never,
      { letterId },
      { projects: projects as never, tasks: tasks as never, letters: letters as never },
    );
    expect(resolved).toEqual({
      projectId: null,
      nodeId: null,
      taskId: null,
      letterId,
    });

    // Явный открытый `projectId` при письме без проекта (`projectId: null`) даёт тот же 404,
    // что и письмо из секретного проекта (нет оракула привязки письма к скрытому проекту).
    const openProject = '00000000-0000-4000-8000-000000000299';
    const openProjects = {
      refsFor: vi.fn(async () => [{ id: openProject }]),
      assertNodeAllowed: vi.fn(async () => undefined),
    };
    const noProjLetters = {
      visibleFor: vi.fn(async () => true),
      refs: vi.fn(async () => [{ id: letterId, projectId: null, deleted: false }]),
    };
    await expect(
      resolveRowCreateContext(
        actor as never,
        { projectId: openProject, letterId },
        { projects: openProjects as never, tasks: tasks as never, letters: noProjLetters as never },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_SCOPE_FORBIDDEN,
      httpStatus: 404,
    });
  });
});
