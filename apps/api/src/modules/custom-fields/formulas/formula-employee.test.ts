import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import type { EmployeeFormulaValues } from '../../directory/ports/employee-formula-values.port.js';
import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import { FormulaApiService } from './formula-api.service.js';
import { FormulaContextService } from './formula-context.service.js';
import { evaluateFormulaBatch } from './formula-evaluate.js';
import type { FormulaMetaService } from './formula-meta.service.js';
import { FormulaTitleService } from './formula-title.service.js';
import { FormulaValuesService } from './formula-values.service.js';
import {
  ACTOR_OLYA,
  CF_EMP_TAG,
  CF_USER_REF,
  makeEmployeeDictionaryReader,
  makeEmployeeFormulaSnapshot,
  makeEmployeeRecordReader,
  OLYA_PROFILE,
  PETYA_PROFILE,
  PROJ_1,
  U_OLYA,
  U_PETYA,
} from './formula-employee.test-helper.js';

/** Тесты Подпакета 2A: `EMPLOYEE_FORMULA_VALUES`, `current_user`/`record_user`/`ref_field(user)`,
 *  `FormulaTitleService.systemRefs`, `evaluateFormulaBatch` и `FormulaApiService` (#1808). */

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
    const values = new FormulaValuesService(makeEmployeeDictionaryReader());
    const contextService = new FormulaContextService(
      makeEmployeeRecordReader({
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
    const snap = makeEmployeeFormulaSnapshot();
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
    const values = new FormulaValuesService(makeEmployeeDictionaryReader());
    const contextService = new FormulaContextService(
      makeEmployeeRecordReader({}),
      engine,
      values,
      undefined,
      undefined,
      { loadProfiles },
    );
    const snap = makeEmployeeFormulaSnapshot();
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
    const values = new FormulaValuesService(makeEmployeeDictionaryReader());
    const contextService = new FormulaContextService(
      makeEmployeeRecordReader({}),
      engine,
      values,
      undefined,
      undefined,
      { loadProfiles },
    );
    const snap = makeEmployeeFormulaSnapshot();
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
