import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import type { EmployeeFormulaValues } from '../../directory/ports/employee-formula-values.port.js';
import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import { buildFieldDefinition, buildFormulaRecord } from './formula-context.test-helper.js';
import { createFormulaCache, FormulaContextService } from './formula-context.service.js';
import {
  ACTOR_OLYA,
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
import { applyTypeFormulas } from './formula-type-formulas.js';
import { FormulaValuesService } from './formula-values.service.js';

/** Тест батч-прогрева профилей сотрудников в `applyTypeFormulas` (без N+1 на списках, #1808). */

const PLACE_1 = '10000000-0000-4000-8000-000000000055';
const F_OUT = '20000000-0000-4000-8000-000000000055';
const T1 = '30000000-0000-4000-8000-000000000001';
const T2 = '30000000-0000-4000-8000-000000000002';
const T3 = '30000000-0000-4000-8000-000000000003';
const U_THIRD = '90000000-0000-4000-8000-000000000003';

const THIRD_PROFILE = {
  ...PETYA_PROFILE,
  id: U_THIRD,
  system: { ...PETYA_PROFILE.system, displayName: 'Третий Сотрудник', departmentName: 'Отдел ГП' },
};

describe('applyTypeFormulas: единый батч-прогрев профилей сотрудников без N+1 (#1808)', () => {
  it('загружает профили 3 разных авторов одним вызовом loadProfiles на всю страницу списка', async () => {
    const outDef = buildFieldDefinition({
      id: F_OUT,
      number: 50,
      type: 'text',
      name: 'Отдел автора',
    });
    const ast: FormulaNode = {
      kind: 'system',
      source: { kind: 'record_user', role: 'creator' },
      entity: 'employee',
      key: 'departmentName',
    };
    const baseSnap = makeEmployeeFormulaSnapshot([
      ...makeEmployeeFormulaSnapshot().byNumber.values(),
      outDef,
    ]);
    const snapshot = {
      ...baseSnap,
      bindingFormulas: new Map([
        [PLACE_1, [{ definitionId: F_OUT, targetKind: 'process_type', targetId: PLACE_1, ast }]],
      ]),
    };

    const profiles = new Map([
      [U_OLYA, OLYA_PROFILE],
      [U_PETYA, PETYA_PROFILE],
      [U_THIRD, THIRD_PROFILE],
    ]);
    const loadProfiles = vi.fn(async (ids: readonly string[]) => {
      const out = new Map();
      for (const id of ids) if (profiles.has(id)) out.set(id, profiles.get(id));
      return out;
    });
    const employeeValues: EmployeeFormulaValues = { loadProfiles };

    const reader = makeEmployeeRecordReader({
      [PROJ_1]: buildFormulaRecord({ kind: 'project', id: PROJ_1, projectId: null }),
      [T1]: buildFormulaRecord({
        id: T1,
        projectId: PROJ_1,
        placeId: PLACE_1,
        system: { creator: U_OLYA },
      }),
      [T2]: buildFormulaRecord({
        id: T2,
        projectId: PROJ_1,
        placeId: PLACE_1,
        system: { creator: U_PETYA },
      }),
      [T3]: buildFormulaRecord({
        id: T3,
        projectId: PROJ_1,
        placeId: PLACE_1,
        system: { creator: U_THIRD },
      }),
    });
    const values = new FormulaValuesService(makeEmployeeDictionaryReader());
    const engine = new FormulaEngineProvider();
    const context = new FormulaContextService(
      reader,
      engine,
      values,
      undefined,
      undefined,
      employeeValues,
    );

    const result = new Map();
    await applyTypeFormulas({
      hostKind: 'task',
      hostIds: [T1, T2, T3],
      places: new Map([
        [T1, PLACE_1],
        [T2, PLACE_1],
        [T3, PLACE_1],
      ]),
      actor: ACTOR_OLYA,
      snapshot,
      ownByHost: new Map(),
      result,
      cache: createFormulaCache(),
      context,
      engine,
      values,
    });

    // Главный инвариант: ровно 1 батч-вызов `loadProfiles` на все 3 записи с 3 разными сотрудниками.
    expect(loadProfiles).toHaveBeenCalledTimes(1);
    expect([...loadProfiles.mock.calls[0]![0]].sort()).toEqual([U_OLYA, U_PETYA, U_THIRD].sort());
    expect(result.get(T1)?.values[F_OUT]).toBe('Отдел КЖ');
    expect(result.get(T2)?.values[F_OUT]).toBe('Отдел АР');
    expect(result.get(T3)?.values[F_OUT]).toBe('Отдел ГП');
  });

  it('прогревает также current_user и одиночную ссылку ref_field(user) одним батчем', async () => {
    const outDef = buildFieldDefinition({ id: F_OUT, number: 50, type: 'text', name: 'Имя' });
    const ast: FormulaNode = {
      kind: 'op',
      op: 'concat',
      args: [
        {
          kind: 'system',
          source: { kind: 'current_user' },
          entity: 'employee',
          key: 'displayName',
        },
        { kind: 'literal', value: ' / ' },
        {
          kind: 'system',
          source: { kind: 'ref_field', field: 11 },
          entity: 'employee',
          key: 'departmentName',
        },
      ],
    };
    const baseSnap = makeEmployeeFormulaSnapshot([
      ...makeEmployeeFormulaSnapshot().byNumber.values(),
      outDef,
    ]);
    const snapshot = {
      ...baseSnap,
      bindingFormulas: new Map([
        [PLACE_1, [{ definitionId: F_OUT, targetKind: 'process_type', targetId: PLACE_1, ast }]],
      ]),
    };
    const loadProfiles = vi.fn(async (ids: readonly string[]) => {
      const map = new Map();
      if (ids.includes(U_OLYA)) map.set(U_OLYA, OLYA_PROFILE);
      if (ids.includes(U_PETYA)) map.set(U_PETYA, PETYA_PROFILE);
      return map;
    });
    const reader = makeEmployeeRecordReader({
      [PROJ_1]: buildFormulaRecord({ kind: 'project', id: PROJ_1, projectId: null }),
      [T1]: buildFormulaRecord({
        id: T1,
        projectId: PROJ_1,
        placeId: PLACE_1,
        values: { [CF_USER_REF]: U_PETYA },
      }),
    });
    const values = new FormulaValuesService(makeEmployeeDictionaryReader());
    const engine = new FormulaEngineProvider();
    const context = new FormulaContextService(reader, engine, values, undefined, undefined, {
      loadProfiles,
    });

    const result = new Map();
    await applyTypeFormulas({
      hostKind: 'task',
      hostIds: [T1],
      places: new Map([[T1, PLACE_1]]),
      actor: ACTOR_OLYA,
      snapshot,
      ownByHost: new Map(),
      result,
      cache: createFormulaCache(),
      context,
      engine,
      values,
    });

    expect(loadProfiles).toHaveBeenCalledTimes(1);
    expect([...loadProfiles.mock.calls[0]![0]].sort()).toEqual([U_OLYA, U_PETYA].sort());
    expect(result.get(T1)?.values[F_OUT]).toBe('Ольга Иванова / Отдел АР');
  });
});
