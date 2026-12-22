import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { FilterPreviewService } from './filter-preview.service.js';

const ACTOR: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'po@nodus.by',
  displayName: 'Владелец',
  permissions: ['custom_field.manage'],
  departmentId: null,
};

const ALIVE_CF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DELETED_CF = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REG_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeService() {
  const definitions = {
    list: vi.fn(async () => [{ id: ALIVE_CF, type: 'text', settings: {} }]),
  };
  const projects = { countMatchingFilter: vi.fn(async () => 12) };
  const tasks = { countMatchingFilter: vi.fn(async () => 4) };
  const letters = { countMatchingFilter: vi.fn(async () => 3) };
  const counterparties = { countMatchingFilter: vi.fn(async () => 9) };
  const nodes = { countMatchingFilter: vi.fn(async () => 7) };
  const employeeValues = { countMatchingFilter: vi.fn(async () => 42) };
  const registries = { countMatchingFilter: vi.fn(async () => 5) };
  const actorResolver = {
    resolveTokens: vi.fn(async () => ({
      userIdsByToken: new Map([['me', [ACTOR.id]]]),
      deptIdsByToken: new Map(),
    })),
  };

  const service = new FilterPreviewService(
    definitions as never,
    projects as never,
    tasks as never,
    letters as never,
    counterparties as never,
    nodes as never,
    employeeValues as never,
    registries as never,
    actorResolver as never,
  );

  return {
    service,
    projects,
    tasks,
    letters,
    counterparties,
    nodes,
    employeeValues,
    registries,
    actorResolver,
  };
}

describe('FilterPreviewService (#1749)', () => {
  it('делегирует подсчёт в порт соответствующей сущности поверх прав actor', async () => {
    const { service, projects, registries } = makeService();

    const projRes = await service.preview(
      {
        type: 'project',
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'archived', op: 'eq', value: false }],
        },
      },
      ACTOR,
    );
    expect(projRes).toEqual({ count: 12, hasDynamicActor: false, warnings: [] });
    expect(projects.countMatchingFilter).toHaveBeenCalledWith(
      expect.objectContaining({ actor: ACTOR }),
    );

    const regRes = await service.preview({ type: 'registry_row', registryId: REG_ID }, ACTOR);
    expect(regRes).toEqual({ count: 5, hasDynamicActor: false, warnings: [] });
    expect(registries.countMatchingFilter).toHaveBeenCalledWith(
      expect.objectContaining({ actor: ACTOR, registryId: REG_ID }),
    );
  });

  it('распознаёт динамический ActorToken и резолвит его через FILTER_ACTOR_RESOLVER', async () => {
    const { service, tasks, actorResolver } = makeService();

    const res = await service.preview(
      {
        type: 'task',
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'assignee', op: 'eq', value: { kind: 'me' } }],
        },
      },
      ACTOR,
    );

    expect(res.count).toBe(4);
    expect(res.hasDynamicActor).toBe(true);
    expect(actorResolver.resolveTokens).toHaveBeenCalledTimes(1);
    expect(tasks.countMatchingFilter).toHaveBeenCalledTimes(1);
  });

  it('возвращает предупреждение для удалённых кастомных атрибутов cf.* в filterTree', async () => {
    const { service } = makeService();

    const res = await service.preview(
      {
        type: 'counterparty',
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [
            { kind: 'rule', field: `cf.${ALIVE_CF}`, op: 'contains', value: 'ок' },
            { kind: 'rule', field: `cf.${DELETED_CF}`, op: 'eq', value: 'старое' },
          ],
        },
      },
      ACTOR,
    );

    expect(res.count).toBe(9);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toContain(DELETED_CF);
  });
});
