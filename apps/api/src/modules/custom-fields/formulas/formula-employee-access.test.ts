import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type FormulaNode } from '@nodus/contracts';

import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import { FormulaApiService } from './formula-api.service.js';
import { FormulaBindingService } from './formula-binding.service.js';
import { assertFormulaEmployeesAccessible } from './formula-context.employees.js';
import { FormulaContextService } from './formula-context.service.js';
import type { FormulaMetaService } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';
import {
  CF_EMP_TAG,
  makeEmployeeDictionaryReader,
  makeEmployeeFormulaSnapshot,
  makeEmployeeRecordReader,
  OLYA_PROFILE,
  U_OLYA,
} from './formula-employee.test-helper.js';

describe('W2-04-7: проверка Permission.DIRECTORY_READ при резолве полей сотрудников в формулах (#1918)', () => {
  it('без directory.read скрывает email/roles/HR-поля чужого сотрудника, но сохраняет свой профиль и фоновый пересчёт', async () => {
    const U_OTHER = '18080000-0000-4000-8000-000000000099';
    const OTHER_PROFILE = {
      id: U_OTHER,
      values: { [CF_EMP_TAG]: 'секретный-тег' },
      system: {
        displayName: 'Иван Петров',
        email: 'ivan@nodus.local',
        mobilePhone: '+375291234567',
        birthDate: '1990-05-15',
        workRate: 1.5,
        roles: ['Администратор'],
      },
    };
    const loadProfiles = vi.fn(
      async () =>
        new Map([
          [U_OLYA, OLYA_PROFILE],
          [U_OTHER, OTHER_PROFILE],
        ]),
    );
    const engine = new FormulaEngineProvider();
    const values = new FormulaValuesService(makeEmployeeDictionaryReader());
    const taskHost = {
      kind: 'task' as const,
      id: '18080000-0000-4000-8000-000000000201',
      values: {},
      system: { creator: U_OTHER, assignee: U_OLYA },
      projectId: null,
      parentId: null,
      nodeId: null,
      placeId: 't1',
      confidential: false,
    };
    const contextService = new FormulaContextService(
      makeEmployeeRecordReader({ [taskHost.id]: taskHost }),
      engine,
      values,
      undefined,
      undefined,
      { loadProfiles },
    );
    const snap = makeEmployeeFormulaSnapshot();
    const metaService = { snapshot: vi.fn(async () => snap) } as unknown as FormulaMetaService;
    const api = new FormulaApiService(metaService, contextService, values, engine);

    const noDirActor: AuthUser = {
      id: U_OLYA,
      email: 'olya@nodus.local',
      displayName: 'Ольга Иванова',
      permissions: [],
    };
    const withDirActor: AuthUser = {
      id: U_OLYA,
      email: 'olya@nodus.local',
      displayName: 'Ольга Иванова',
      permissions: ['directory.read'],
    };

    // Без directory.read защищённые поля чужого creator не раскрываются.
    for (const key of ['email', 'roles', 'mobilePhone', 'birthDate', 'workRate']) {
      const ast: FormulaNode = {
        kind: 'system',
        source: { kind: 'record_user', role: 'creator' },
        entity: 'employee',
        key,
      };
      const res = await api.evaluate(
        { ast, context: { hostKind: 'task', hostId: taskHost.id } },
        noDirActor,
      );
      expect(res.value).toBeNull();
    }

    // Публичный displayName чужого creator и свой собственный профиль (assignee === U_OLYA) доступны.
    const nameRes = await api.evaluate(
      {
        ast: {
          kind: 'system',
          source: { kind: 'record_user', role: 'creator' },
          entity: 'employee',
          key: 'displayName',
        },
        context: { hostKind: 'task', hostId: taskHost.id },
      },
      noDirActor,
    );
    expect(nameRes.value).toBe('Иван Петров');

    const selfRateRes = await api.evaluate(
      {
        ast: {
          kind: 'system',
          source: { kind: 'record_user', role: 'assignee' },
          entity: 'employee',
          key: 'workRate',
        },
        context: { hostKind: 'task', hostId: taskHost.id },
      },
      noDirActor,
    );
    expect(selfRateRes.value).toBe(0.5);

    // С directory.read формула читает email и roles чужого сотрудника штатно.
    const allowedEmail = await api.evaluate(
      {
        ast: {
          kind: 'system',
          source: { kind: 'record_user', role: 'creator' },
          entity: 'employee',
          key: 'email',
        },
        context: { hostKind: 'task', hostId: taskHost.id },
      },
      withDirActor,
    );
    expect(allowedEmail.value).toBe('ivan@nodus.local');

    // Фоновый пересчёт (trustHost: true) не ломается даже без directory.read у актора.
    const bgEmailAst: FormulaNode = {
      kind: 'system',
      source: { kind: 'record_user', role: 'creator' },
      entity: 'employee',
      key: 'email',
    };
    const bgCtx = await contextService.build({
      hostKind: 'task',
      hostId: taskHost.id,
      asts: [bgEmailAst],
      snapshot: snap,
      actor: noDirActor,
      trustHost: true,
    });
    expect(bgCtx).not.toBeNull();
    expect(engine.evaluate(bgEmailAst, bgCtx!.resolver)).toEqual({
      value: 'ivan@nodus.local',
      error: null,
    });
  });

  it('assertFormulaEmployeesAccessible: без directory.read запрещает сохранять формулы с защищёнными полями сотрудника (422 FORMULA_SOURCE_FORBIDDEN)', () => {
    const snap = makeEmployeeFormulaSnapshot();
    const noDir = { id: U_OLYA, permissions: [] };
    const withDir = { id: U_OLYA, permissions: ['directory.read'] };

    // Защищённые системные поля через record_user и ref_field(user) → 422.
    const recordUserEmail: FormulaNode = {
      kind: 'system',
      source: { kind: 'record_user', role: 'assignee' },
      entity: 'employee',
      key: 'email',
    };
    const refUserPhone: FormulaNode = {
      kind: 'system',
      source: { kind: 'ref_field', field: 11 },
      entity: 'employee',
      key: 'mobilePhone',
    };
    const recordUserCustom: FormulaNode = {
      kind: 'field',
      source: { kind: 'record_user', role: 'assignee' },
      number: 10,
    };
    const refUserCustom: FormulaNode = {
      kind: 'field',
      source: { kind: 'ref_field', field: 11 },
      number: 10,
    };
    const wrappedInOp: FormulaNode = {
      kind: 'op',
      op: 'concat',
      args: [{ kind: 'literal', value: 'mail:' }, recordUserEmail],
    };

    for (const ast of [
      recordUserEmail,
      refUserPhone,
      recordUserCustom,
      refUserCustom,
      wrappedInOp,
    ]) {
      expect(() => assertFormulaEmployeesAccessible(ast, snap, noDir)).toThrowError(
        expect.objectContaining({ code: ErrorCode.FORMULA_SOURCE_FORBIDDEN }),
      );
      expect(() => assertFormulaEmployeesAccessible(ast, snap, withDir)).not.toThrow();
    }

    // Публичный displayName и системный вызов (без actor) разрешены.
    const publicName: FormulaNode = {
      kind: 'system',
      source: { kind: 'record_user', role: 'assignee' },
      entity: 'employee',
      key: 'displayName',
    };
    expect(() => assertFormulaEmployeesAccessible(publicName, snap, noDir)).not.toThrow();
    expect(() => assertFormulaEmployeesAccessible(recordUserEmail, snap, undefined)).not.toThrow();
  });

  it('FormulaBindingService.setFormula и applyWithinTx: без directory.read отклоняют 422 FORMULA_SOURCE_FORBIDDEN формулу привязки с защищённым полем сотрудника', async () => {
    const snap = makeEmployeeFormulaSnapshot();
    const engine = new FormulaEngineProvider();
    const defId = '18080000-0000-4000-8000-000000000777';
    const targetId = '18080000-0000-4000-8000-000000000888';
    const row = {
      id: defId,
      isCompany: false,
      type: 'text',
      settings: {},
      bindings: [{ targetKind: 'process_type', targetId }],
    };
    const setBindingFormula = vi.fn(async () => true);
    const definitions = {
      lockRegistry: vi.fn(async () => undefined),
      findById: vi.fn(async () => row),
      setBindingFormula,
    };
    const mapper = { toDto: vi.fn(async () => ({ id: defId })) };
    const meta = { snapshot: vi.fn(async () => snap) };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const catalog = { typeCategoryById: vi.fn(async () => 'task') };
    const logger = { setContext: vi.fn(), debug: vi.fn() };
    const service = new FormulaBindingService(
      definitions as never,
      mapper as never,
      meta as never,
      txRunner as never,
      eventBus as never,
      engine,
      catalog as never,
      logger as never,
    );

    const protectedAst: FormulaNode = {
      kind: 'system',
      source: { kind: 'record_user', role: 'creator' },
      entity: 'employee',
      key: 'email',
    };
    const noDir = { id: U_OLYA, permissions: ['custom_field.manage'] };
    const withDir = { id: U_OLYA, permissions: ['custom_field.manage', 'directory.read'] };

    // setFormula и applyWithinTx без directory.read падают 422 до записи в БД.
    await expect(
      service.setFormula(defId, targetId, protectedAst, U_OLYA, noDir),
    ).rejects.toMatchObject({ code: ErrorCode.FORMULA_SOURCE_FORBIDDEN });
    await expect(
      service.applyWithinTx({} as never, row as never, { [targetId]: protectedAst }, U_OLYA, noDir),
    ).rejects.toMatchObject({ code: ErrorCode.FORMULA_SOURCE_FORBIDDEN });
    expect(setBindingFormula).not.toHaveBeenCalled();

    // С directory.read оба пути успешно сохраняют формулу привязки.
    await expect(
      service.setFormula(defId, targetId, protectedAst, U_OLYA, withDir),
    ).resolves.toEqual({ id: defId });
    await expect(
      service.applyWithinTx(
        {} as never,
        row as never,
        { [targetId]: protectedAst },
        U_OLYA,
        withDir,
      ),
    ).resolves.toBeUndefined();
    expect(setBindingFormula).toHaveBeenCalledTimes(2);
  });
});
