import { describe, expect, it, vi } from 'vitest';
import { Permission, projectFolderTreeSchema, projectSchemeDocumentSchema } from '@nodus/contracts';

import { ProjectSchemeUsageService } from './project-scheme-usage.service.js';

const KIND_1 = '11111111-1111-4111-8111-111111111111';
const TTYPE_1 = '22222222-2222-4222-8222-222222222222';
const P_OPEN = '33333333-3333-4333-8333-333333333333';
const P_SEC = '44444444-4444-4444-8444-444444444444';
const U1 = '55555555-5555-4555-8555-555555555555';

describe('ProjectSchemeUsageService (#38 п.20)', () => {
  const tree = projectFolderTreeSchema.parse([
    {
      id: 'tn1',
      parentId: null,
      kindId: KIND_1,
      mode: 'always',
      name: 'Корневая',
      sortOrder: 0,
    },
  ]);
  const scheme = projectSchemeDocumentSchema.parse({
    areas: [],
    cards: [
      {
        id: 'c1',
        areaId: null,
        typeId: TTYPE_1,
        name: 'Работа',
        title: { kind: 'literal', value: 'Работа' },
        assignee: { kind: 'ask' },
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
    milestones: [],
  });

  function makeService(memberIds: string[] = []) {
    return new ProjectSchemeUsageService(
      {
        list: vi.fn(async () => [{ id: 'pt-1', name: 'Договор', folderTree: tree, scheme }]),
        listActiveProjectSchemes: vi.fn(async () => [
          {
            id: P_OPEN,
            name: 'Открытый (даже архивного типа)',
            visibility: 'open',
            folderTreeJson: tree,
            schemeJson: scheme,
          },
          {
            id: P_SEC,
            name: 'Секретный',
            visibility: 'secret',
            folderTreeJson: tree,
            schemeJson: scheme,
          },
        ]),
      } as never,
      { participantProjectIds: vi.fn(async () => memberIds) } as never,
    );
  }

  it('nodeKindUsage и taskTypeUsage фильтруют секретные проекты для не-участника без project.view_secret', async () => {
    const svc = makeService([]);
    const actor = { id: U1, permissions: [Permission.PROJECT_SETUP_MANAGE] };
    const kindRes = await svc.nodeKindUsage(actor, KIND_1);
    expect(kindRes.projectTypes).toEqual([{ id: 'pt-1', name: 'Договор' }]);
    expect(kindRes.projects.map((p) => p.id)).toEqual([P_OPEN]);

    const taskRes = await svc.taskTypeUsage(actor, TTYPE_1);
    expect(taskRes.projects.map((p) => p.id)).toEqual([P_OPEN]);
  });

  it('включает секретный проект для его участника или обладателя project.view_secret', async () => {
    const svc = makeService([P_SEC]);
    const res = await svc.taskTypeUsage({ id: U1, permissions: [] }, TTYPE_1);
    expect(res.projects.map((p) => p.id).sort()).toEqual([P_OPEN, P_SEC].sort());
  });
});
