import type { AuthUser } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { TaskListExportSource } from './task-list-export-source.provider.js';

/** Unit-тесты выгрузки CSV `TaskListExportSource` — маскировка папок закрытых проектов (#1794). */
describe('TaskListExportSource (closed project folder masking)', () => {
  const actor: AuthUser = {
    id: 'u-ext',
    email: 'ext@example.com',
    displayName: 'Внешний',
    avatarUrl: null,
    permissions: [],
  };

  it('не запрашивает и не выгружает имена папок и проектов для скрытых закрытых проектов', async () => {
    const createdAt = new Date('2026-12-20T10:00:00.000Z');
    const repo = {
      exportPage: vi.fn().mockResolvedValue({
        rows: [
          {
            id: 't-secret',
            number: 101,
            title: 'Точечная задача',
            stageId: 'st-1',
            typeId: 'tp-1',
            deadline: null,
            createdAt,
            assigneeId: 'u-ext',
            projectId: 'p-secret',
            nodeId: 'n-secret',
            decidedBy: null,
            decidedAt: null,
            customFields: {},
          },
          {
            id: 't-open',
            number: 102,
            title: 'Открытая задача',
            stageId: 'st-1',
            typeId: 'tp-1',
            deadline: null,
            createdAt,
            assigneeId: 'u-ext',
            projectId: 'p-open',
            nodeId: 'n-open',
            decidedBy: null,
            decidedAt: null,
            customFields: {},
          },
        ],
        next: null,
      }),
    };
    const viewers = {
      resolve: vi.fn().mockResolvedValue({
        id: actor.id,
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: ['p-open'],
        hiddenProjectIds: ['p-secret'],
      }),
    };
    const mapper = {
      refs: vi
        .fn()
        .mockResolvedValue(
          new Map([['u-ext', { id: 'u-ext', displayName: 'Внешний', avatarUrl: null }]]),
        ),
    };
    const customFields = {
      definitions: vi.fn().mockResolvedValue([]),
      refsMany: vi.fn().mockResolvedValue([]),
    };
    const catalog = {
      liveStageFlags: vi.fn().mockResolvedValue([]),
      stagesByIds: vi.fn().mockResolvedValue([{ id: 'st-1', name: 'В работе' }]),
      typeRefs: vi.fn().mockResolvedValue([{ id: 'tp-1', name: 'Стандартная' }]),
    };
    const projects = {
      refsFor: vi.fn().mockResolvedValue([{ id: 'p-open', name: 'Открытый проект' }]),
      numberContext: vi
        .fn()
        .mockResolvedValue({ projects: [], nodes: [{ id: 'n-open', name: 'Папка открытого' }] }),
    };

    const source = new TaskListExportSource(
      repo as never,
      viewers as never,
      mapper as never,
      customFields as never,
      catalog as never,
      projects as never,
    );

    const exported: Array<{ id: string; values: Record<string, string | number | null> }> = [];
    for await (const row of source.rows(actor, {
      scope: { kind: 'all' },
      sort: [],
      filter: [],
    } as never)) {
      exported.push(row);
    }

    expect(projects.numberContext).toHaveBeenCalledWith([], ['n-open']);
    expect(exported).toHaveLength(2);
    expect(exported[0]!.values.project).toBeNull();
    expect(exported[0]!.values.folder).toBeNull();
    expect(exported[1]!.values.project).toBe('Открытый проект');
    expect(exported[1]!.values.folder).toBe('Папка открытого');
  });

  it('выгружает непустое ФИО постановщика (creator) в CSV-строке (#1916, W1-02-2)', async () => {
    const createdAt = new Date('2026-12-20T10:00:00.000Z');
    const repo = {
      exportPage: vi.fn().mockResolvedValue({
        rows: [
          {
            id: 't-1',
            number: 105,
            title: 'Задача с постановщиком',
            stageId: 'st-1',
            typeId: 'tp-1',
            deadline: null,
            createdAt,
            assigneeId: 'u-assignee',
            creatorId: 'u-creator',
            systemState: 'active',
            completedAt: null,
            projectId: null,
            nodeId: null,
            decidedBy: null,
            decidedAt: null,
            customFields: {},
          },
        ],
        next: null,
      }),
    };
    const viewers = {
      resolve: vi.fn().mockResolvedValue({
        id: actor.id,
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
      }),
    };
    const mapper = {
      refs: vi.fn().mockResolvedValue(
        new Map([
          ['u-assignee', { id: 'u-assignee', displayName: 'Исполнитель Петров', avatarUrl: null }],
          ['u-creator', { id: 'u-creator', displayName: 'Постановщик Иванов', avatarUrl: null }],
        ]),
      ),
    };
    const customFields = {
      definitions: vi.fn().mockResolvedValue([]),
      refsMany: vi.fn().mockResolvedValue([]),
    };
    const catalog = {
      liveStageFlags: vi.fn().mockResolvedValue([]),
      stagesByIds: vi.fn().mockResolvedValue([{ id: 'st-1', name: 'В работе' }]),
      typeRefs: vi.fn().mockResolvedValue([{ id: 'tp-1', name: 'Стандартная' }]),
    };
    const projects = {
      refsFor: vi.fn().mockResolvedValue([]),
      numberContext: vi.fn().mockResolvedValue({ projects: [], nodes: [] }),
    };

    const source = new TaskListExportSource(
      repo as never,
      viewers as never,
      mapper as never,
      customFields as never,
      catalog as never,
      projects as never,
    );

    const exported: Array<{ id: string; values: Record<string, string | number | null> }> = [];
    for await (const row of source.rows(actor, {
      scope: { kind: 'all' },
      sort: [{ field: 'creator', dir: 'asc' }],
      filter: [],
    } as never)) {
      exported.push(row);
    }

    expect(mapper.refs).toHaveBeenCalledWith(expect.arrayContaining(['u-assignee', 'u-creator']));
    expect(exported).toHaveLength(1);
    expect(exported[0]!.values.creator).toBe('Постановщик Иванов');
    expect(exported[0]!.values.assignee).toBe('Исполнитель Петров');
  });
});
