import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, FormulaNode } from '@nodus/contracts';

import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import { FormulaApiService } from './formula-api.service.js';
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
});
