import { describe, expect, it, vi } from 'vitest';

import { NodeStepTarget } from './project-step-target.provider.js';

const NODE_ID = '10000000-0000-4000-8000-000000000001';
const PROJECT_ID = '20000000-0000-4000-8000-000000000001';
const FIELD_ID = '30000000-0000-4000-8000-000000000001';
const USER_A = '40000000-0000-4000-8000-000000000001';
const USER_B = '40000000-0000-4000-8000-000000000002';
const USER_INACTIVE = '40000000-0000-4000-8000-000000000003';

describe('NodeStepTarget.resolvePeople (#865)', () => {
  function setup() {
    const nodes = {
      findById: vi.fn(async () => ({
        id: NODE_ID,
        projectId: PROJECT_ID,
        customFields: { [FIELD_ID]: [USER_A, USER_INACTIVE] },
      })),
    };
    const projects = {
      findById: vi.fn(async () => ({ id: PROJECT_ID, managerId: USER_A })),
    };
    const participants = {
      rowsOfProject: vi.fn(async () => [
        { userId: USER_B, source: 'assistant' },
        { userId: USER_INACTIVE, source: 'member' },
      ]),
    };
    const profiles = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids.filter((id) => id !== USER_INACTIVE)),
    };
    const target = new NodeStepTarget(
      {} as never,
      nodes as never,
      {} as never,
      projects as never,
      participants as never,
      profiles as never,
    );
    return { target };
  }

  it('разрешает активных сотрудников, роли проекта и поля папки, отфильтровывая уволенных', async () => {
    const { target } = setup();
    await expect(
      target.resolvePeople({} as never, NODE_ID, {
        kind: 'users',
        userIds: [USER_A, USER_INACTIVE],
      }),
    ).resolves.toEqual([USER_A]);
    await expect(
      target.resolvePeople({} as never, NODE_ID, { kind: 'field', field: `cf.${FIELD_ID}` }),
    ).resolves.toEqual([USER_A]);
    await expect(
      target.resolvePeople({} as never, NODE_ID, { kind: 'project_role', role: 'manager' }),
    ).resolves.toEqual([USER_A]);
    await expect(
      target.resolvePeople({} as never, NODE_ID, { kind: 'project_role', role: 'assistant' }),
    ).resolves.toEqual([USER_B]);
    await expect(
      target.resolvePeople({} as never, NODE_ID, { kind: 'record', role: 'assignee' }),
    ).resolves.toEqual([]);
  });
});
