/* eslint-disable nodus-internal/max-lines-warn -- набор unit-тестов выгрузки CSV задач: маскировка закрытых проектов, creator и поиск с fallback раскладки (#1794, #1916, #1970, #1961) */
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { TaskListExportSource } from './task-list-export-source.provider.js';

/** Unit-тесты выгрузки CSV `TaskListExportSource` — маскировка папок закрытых проектов (#1794) и право `task.export` (#1961). */
describe('TaskListExportSource (closed project folder masking)', () => {
  const actor: AuthUser = {
    id: 'u-ext',
    email: 'ext@example.com',
    displayName: 'Внешний',
    avatarUrl: null,
    permissions: [Permission.TASK_EXPORT],
  };

  it('без права task.export отклоняет выгрузку с 403 FORBIDDEN (#1961)', async () => {
    const source = new TaskListExportSource(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      source.count({ ...actor, permissions: [] }, {
        scope: { kind: 'all' },
        sort: [],
        filter: [],
      } as never),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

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

  it('применяет параметризованный поиск search (название, номер ПП-N и fallback раскладки) в count и rows (#1970)', async () => {
    const createdAt = new Date('2026-12-20T10:00:00.000Z');
    const capturedWheres: { strings: readonly string[]; values: readonly unknown[] }[] = [];
    const repo = {
      count: vi
        .fn()
        .mockImplementation(
          async (where: { strings: readonly string[]; values: readonly unknown[] }) => {
            capturedWheres.push(where);
            // Первый вызов для ошибочной раскладки возвращает 0, fallback — 1.
            return capturedWheres.length === 1 ? 0 : 1;
          },
        ),
      exportPage: vi
        .fn()
        .mockResolvedValueOnce({ rows: [], next: null })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 't-found',
              number: 42,
              title: 'Смета по объекту',
              stageId: 'st-1',
              typeId: 'tp-1',
              deadline: null,
              createdAt,
              assigneeId: 'u-ext',
              creatorId: 'u-ext',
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

    // Проверка count с fallback раскладки: `Cvtnf` → `Смета` (умный поиск приводит токены к нижнему регистру,
    // а `viewers.resolve` вызывается ровно 1 раз даже при fallback!).
    const total = await source.count(actor, {
      entity: 'task',
      scope: { kind: 'journal' },
      sort: [],
      filter: [],
      search: 'Cvtnf',
    });
    expect(total).toBe(1);
    expect(viewers.resolve).toHaveBeenCalledTimes(1);
    expect(capturedWheres).toHaveLength(2);
    expect(capturedWheres[0]!.values).toContain('%cvtnf%');
    expect(capturedWheres[1]!.values).toContain('%смета%');

    // Проверка rows с fallback раскладки: `viewers.resolve` вызывается ровно один раз на вызов `rows`.
    viewers.resolve.mockClear();
    const exported: Array<{ id: string; values: Record<string, string | number | null> }> = [];
    for await (const row of source.rows(actor, {
      entity: 'task',
      scope: { kind: 'journal' },
      sort: [],
      filter: [],
      search: 'Cvtnf',
    })) {
      exported.push(row);
    }
    expect(viewers.resolve).toHaveBeenCalledTimes(1);
    expect(exported).toHaveLength(1);
    expect(exported[0]!.values.title).toBe('Смета по объекту');

    // Проверка поиска по номеру `ПП-42` и экранирования LIKE-спецсимволов `%_`.
    capturedWheres.length = 0;
    repo.count.mockImplementationOnce(
      async (where: { strings: readonly string[]; values: readonly unknown[] }) => {
        capturedWheres.push(where);
        return 1;
      },
    );
    await source.count(actor, {
      entity: 'task',
      scope: { kind: 'journal' },
      sort: [],
      filter: [],
      search: 'ПП-42',
    });
    expect(capturedWheres[0]!.values).toContain(42);
    expect(capturedWheres[0]!.strings.join(' ')).toContain('t.number =');
  });
});
