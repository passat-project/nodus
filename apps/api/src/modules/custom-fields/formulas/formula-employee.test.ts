import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, FormulaNode } from '@nodus/contracts';

import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type {
  EmployeeFormulaRecord,
  EmployeeFormulaValues,
} from '../../directory/ports/employee-formula-values.port.js';
import type { FieldDefinitionRow } from '../definitions/definition.mapper.js';
import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import type { FormulaRecordData, RecordValuesReader } from '../ports/record-values.port.js';
import { FormulaApiService } from './formula-api.service.js';
import { FormulaContextService } from './formula-context.service.js';
import { evaluateFormulaBatch } from './formula-evaluate.js';
import {
  metaOf,
  type FormulaMetaService,
  type FormulaRegistrySnapshot,
} from './formula-meta.service.js';
import { FormulaTitleService } from './formula-title.service.js';
import { FormulaValuesService } from './formula-values.service.js';

/** Тесты Подпакета 2A: `EMPLOYEE_FORMULA_VALUES`, `current_user`/`record_user`/`ref_field(user)`,
 *  `FormulaTitleService.systemRefs`, `evaluateFormulaBatch` и `FormulaApiService` (#1808). */

const U_OLYA = '10000000-0000-4000-8000-000000000001';
const U_PETYA = '10000000-0000-4000-8000-000000000002';
const PROJ_1 = '20000000-0000-4000-8000-000000000001';
const CF_EMP_TAG = '30000000-0000-4000-8000-000000000001';
const CF_USER_REF = '30000000-0000-4000-8000-000000000002';
const DICT_ITEM_1 = '40000000-0000-4000-8000-000000000001';

const ACTOR_OLYA: AuthUser = {
  id: U_OLYA,
  email: 'olya@example.com',
  displayName: 'Ольга Иванова',
  permissions: [],
  departmentId: null,
  companyTimezone: 'Europe/Minsk',
};

function makeDef(
  over: Partial<FieldDefinitionRow> & { id: string; number: number },
): FieldDefinitionRow {
  return {
    type: 'text',
    name: 'Поле',
    hint: null,
    settings: {},
    defaultValue: null,
    reportIndexed: false,
    isCompany: false,
    employeeCard: false,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    bindings: [],
    companyValue: null,
    ...over,
  } as FieldDefinitionRow;
}

const DEF_EMP_ENUM = makeDef({
  id: CF_EMP_TAG,
  number: 10,
  type: 'enum',
  name: 'Категория сотрудника',
  employeeCard: true,
  bindings: [],
});
const DEF_USER_REF = makeDef({
  id: CF_USER_REF,
  number: 11,
  type: 'user',
  name: 'Согласующий',
  bindings: [
    {
      id: 'b1',
      definitionId: CF_USER_REF,
      targetKind: 'process_type',
      targetId: 't1',
      defaultFormula: null,
      numberOnCreate: false,
    },
  ] as never,
});

function makeSnapshot(
  rows: FieldDefinitionRow[] = [DEF_EMP_ENUM, DEF_USER_REF],
): FormulaRegistrySnapshot {
  return {
    meta: metaOf(rows),
    byNumber: new Map(rows.map((r) => [r.number, r])),
    byId: new Map(rows.map((r) => [r.id, r])),
    bindingFormulas: new Map(),
  };
}

function makeDictionaryReader(): DictionaryReader {
  return {
    dictionaryRefs: vi.fn(async () => []),
    itemRefs: vi.fn(async (ids: readonly string[]) =>
      ids.includes(DICT_ITEM_1)
        ? [
            {
              id: DICT_ITEM_1,
              dictionaryId: 'd1',
              code: 'PART',
              name: 'Неполная',
              color: null,
              isActive: true,
            },
          ]
        : [],
    ),
    activeItemRef: vi.fn(async () => null),
    itemsOf: vi.fn(async () => []),
    dictionaryIdByCode: vi.fn(async () => null),
    activeItemByCode: vi.fn(async () => null),
  };
}

function makeRecordReader(records: Record<string, FormulaRecordData>): RecordValuesReader {
  return {
    record: vi.fn(async (_kind, id) => records[id] ?? null),
    subtasks: vi.fn(async () => []),
    relatedTasks: vi.fn(async () => []),
    nodeTasks: vi.fn(async () => []),
    projectNodes: vi.fn(async () => []),
  };
}

const OLYA_PROFILE: EmployeeFormulaRecord = {
  id: U_OLYA,
  values: { [CF_EMP_TAG]: DICT_ITEM_1 },
  system: {
    displayName: 'Ольга Иванова',
    workRate: 0.5,
    position: 'Инженер',
    departmentName: 'Отдел КЖ',
    roles: ['Сотрудник', 'Нормоконтролёр'],
  },
};

const PETYA_PROFILE: EmployeeFormulaRecord = {
  id: U_PETYA,
  values: {},
  system: {
    displayName: 'Пётр Петров',
    workRate: 1,
    position: 'ГИП',
    departmentName: 'Отдел АР',
    roles: ['Сотрудник'],
  },
};

describe('FormulaContextService + evaluateFormulaBatch + FormulaTitleService (#1808)', () => {
  it('грузит current_user, record_user и ref_field(user) одним батчем и гидрирует enum из users.customFields', async () => {
    const loadProfiles = vi.fn(
      async () =>
        new Map([
          [U_OLYA, OLYA_PROFILE],
          [U_PETYA, PETYA_PROFILE],
        ]),
    );
    const employeeValues: EmployeeFormulaValues = { loadProfiles };
    const engine = new FormulaEngineProvider();
    const values = new FormulaValuesService(makeDictionaryReader());
    const contextService = new FormulaContextService(
      makeRecordReader({
        [PROJ_1]: {
          kind: 'project',
          id: PROJ_1,
          values: {},
          system: {},
          projectId: null,
          parentId: null,
          nodeId: null,
          placeId: null,
          confidential: false,
        },
      }),
      engine,
      values,
      undefined,
      undefined,
      employeeValues,
    );
    const snap = makeSnapshot();
    const metaService = { snapshot: vi.fn(async () => snap) } as unknown as FormulaMetaService;

    const astRate: FormulaNode = {
      kind: 'op',
      op: 'lt',
      args: [
        { kind: 'system', source: { kind: 'current_user' }, entity: 'employee', key: 'workRate' },
        { kind: 'literal', value: 1 },
      ],
    };
    const astRole: FormulaNode = {
      kind: 'call',
      fn: 'contains',
      args: [
        {
          kind: 'system',
          source: { kind: 'record_user', role: 'creator' },
          entity: 'employee',
          key: 'roles',
        },
        { kind: 'literal', value: 'нормоконтролёр' },
      ],
    };
    const astEmpEnum: FormulaNode = {
      kind: 'field',
      source: { kind: 'current_user' },
      number: 10,
    };
    const astUserRef: FormulaNode = {
      kind: 'system',
      source: { kind: 'ref_field', field: 11 },
      entity: 'employee',
      key: 'position',
    };

    const results = await evaluateFormulaBatch(
      { meta: metaService, context: contextService, values, engine },
      'task',
      '00000000-0000-0000-0000-000000000000',
      [astRate, astRole, astEmpEnum, astUserRef],
      {
        actor: ACTOR_OLYA,
        hostData: {
          kind: 'task',
          id: '00000000-0000-0000-0000-000000000000',
          values: { [CF_USER_REF]: U_PETYA },
          system: { creator: U_OLYA, assignee: U_OLYA },
          projectId: PROJ_1,
          parentId: null,
          nodeId: null,
          placeId: 't1',
          confidential: false,
        },
      },
    );

    // 1 батч-запрос профилей на все 4 формулы сразу (без N+1).
    expect(loadProfiles).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.value)).toEqual([true, true, 'PART', 'ГИП']);
    expect(results.every((r) => r.error === null)).toBe(true);
  });

  it('FormulaTitleService сохраняет UUID creator в systemRefs для одновременной работы {Автор} и {Автор · Должность}', async () => {
    const loadProfiles = vi.fn(async () => new Map([[U_OLYA, OLYA_PROFILE]]));
    const engine = new FormulaEngineProvider();
    const values = new FormulaValuesService(makeDictionaryReader());
    const contextService = new FormulaContextService(
      makeRecordReader({}),
      engine,
      values,
      undefined,
      undefined,
      { loadProfiles },
    );
    const snap = makeSnapshot();
    const metaService = { snapshot: vi.fn(async () => snap) } as unknown as FormulaMetaService;
    const hydrator = { hydrate: vi.fn(async () => []) } as never;
    const users = {
      findRefs: vi.fn(async () => [{ id: U_OLYA, displayName: 'Ольга Иванова' }]),
    } as never;

    const titleService = new FormulaTitleService(
      engine,
      metaService,
      contextService,
      hydrator,
      users,
    );
    const ast: FormulaNode = {
      kind: 'op',
      op: 'concat',
      args: [
        { kind: 'system', source: { kind: 'self' }, entity: 'task', key: 'creator' },
        { kind: 'literal', value: ' (' },
        {
          kind: 'system',
          source: { kind: 'record_user', role: 'creator' },
          entity: 'employee',
          key: 'position',
        },
        { kind: 'literal', value: ')' },
      ],
    };

    const title = await titleService.evaluateTitle({
      ast,
      hostKind: 'task',
      hostData: {
        kind: 'task',
        id: 't-1',
        values: {},
        system: { creator: U_OLYA, assignee: U_OLYA },
        projectId: null,
        parentId: null,
        nodeId: null,
        placeId: 't1',
        confidential: false,
      },
      actor: ACTOR_OLYA,
    });
    expect(title).toBe('Ольга Иванова (Инженер)');
  });

  it('FormulaApiService: запрещает current_user без флага, разрешает в creation и возвращает 404 на employeeOnly targetFieldId', async () => {
    const loadProfiles = vi.fn(async () => new Map([[U_OLYA, OLYA_PROFILE]]));
    const engine = new FormulaEngineProvider();
    const values = new FormulaValuesService(makeDictionaryReader());
    const contextService = new FormulaContextService(
      makeRecordReader({}),
      engine,
      values,
      undefined,
      undefined,
      { loadProfiles },
    );
    const snap = makeSnapshot();
    const metaService = { snapshot: vi.fn(async () => snap) } as unknown as FormulaMetaService;
    const api = new FormulaApiService(metaService, contextService, values, engine);

    const rateAst: FormulaNode = {
      kind: 'system',
      source: { kind: 'current_user' },
      entity: 'employee',
      key: 'workRate',
    };

    // Без allowCurrentUser — ошибка.
    const invalid = await api.validate({ ast: rateAst, hostKind: 'task' });
    expect(invalid.ok).toBe(false);
    // С allowCurrentUser — валидно.
    const valid = await api.validate({ ast: rateAst, hostKind: 'task', allowCurrentUser: true });
    expect(valid.ok).toBe(true);
    // employeeOnly в targetFieldId — 404 (DomainException NOT_FOUND).
    await expect(
      api.validate({ ast: rateAst, hostKind: 'task', targetFieldId: CF_EMP_TAG }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // В creation-контексте current_user разрешён и возвращает ставку актёра.
    const evaluated = await api.evaluate(
      { ast: rateAst, context: { creation: { hostKind: 'task' } } },
      ACTOR_OLYA,
    );
    expect(evaluated).toEqual({ value: 0.5, error: null });
  });
});
