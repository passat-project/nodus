import { describe, expect, it, vi } from 'vitest';

import type { CatalogStage } from '../../workflows/ports/process-catalog-reader.port.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import {
  RecordOriginsRepository,
  type OriginTaskRow,
} from '../workflow/record-origins.repository.js';
import { TaskOriginReaderProvider } from './task-origin-reader.provider.js';

/**
 * Read-порт «задачи, созданные из записи» (#463): связь «поручение ←
 * письмо» из `record_origins`, видимость — та же функция, что у списка и
 * карточки задачи, стадия и итог — каталогом «Процессов», время — с
 * подзадачами на любую глубину.
 */

const T1 = '00000000-0000-4000-8000-000000000601';
const T2 = '00000000-0000-4000-8000-000000000602';
const SOURCE = { kind: 'letter', id: '00000000-0000-4000-8000-000000000100' } as const;

const RESOLVED = {
  id: 'u1',
  permissions: [],
  subordinateIds: [],
  visibleProjectIds: [],
  hiddenProjectIds: [],
};

const STAGE: CatalogStage = {
  id: 's-1',
  workflowId: 'wf-1',
  code: null,
  name: 'В работе',
  color: 'blue',
  sortOrder: 1,
  systemState: 'active',
  outcome: null,
  isInitial: false,
  archivedAt: null,
};

/** Строка задачи, которую отдаёт чтение снимка (порт `resultSnapshot`). */
const SNAPSHOT_TASK = { id: T1, number: 7, title: 'Внести изменения в ОВ1.1', stageId: 's-1' };

function row(overrides: Partial<OriginTaskRow> = {}): OriginTaskRow {
  return {
    id: T1,
    number: 7,
    title: 'Внести изменения в ОВ1.1',
    typeId: 'type-1',
    stageId: 's-1',
    systemState: 'active',
    assigneeId: 'bob',
    deadline: new Date('2026-11-20T00:00:00.000Z'),
    spentMinutes: 90,
    createdAt: new Date('2026-11-10T09:00:00.000Z'),
    resultCount: 0,
    ...overrides,
  };
}

function make(opts: {
  rows?: OriginTaskRow[];
  visible?: string[];
  stages?: CatalogStage[];
  spent?: [string, number][];
  origin?: { sourceKind: string; sourceId: string } | null;
  task?: { id: string; number: number; title: string; stageId: string } | null;
  result?: { text: string } | null;
}) {
  const origins = {
    createdTasks: vi.fn(async () => opts.rows ?? []),
    countCreated: vi.fn(async () => 3),
    participantsOfCreated: vi.fn(async () => ['alice', 'bob']),
    originOf: vi.fn(async () => opts.origin ?? null),
  };
  const tasks = { spentWithSubtasks: vi.fn(async () => new Map(opts.spent ?? [])) };
  const reads = {
    visibleIds: vi.fn<(ids: string[], where: unknown) => Promise<string[]>>(
      async (ids) => opts.visible ?? ids,
    ),
  };
  const prisma = {
    task: { findFirst: vi.fn(async () => (opts.task === undefined ? SNAPSHOT_TASK : opts.task)) },
  };
  const results = { findCurrent: vi.fn(async () => opts.result ?? null) };
  const viewers = { resolve: vi.fn(async () => RESOLVED) };
  const catalog = { stagesByIds: vi.fn(async () => opts.stages ?? [STAGE]) };
  const provider = new TaskOriginReaderProvider(
    origins as never,
    tasks as never,
    reads as never,
    prisma as never,
    results as never,
    viewers as never,
    catalog as never,
  );
  return { provider, origins, tasks, reads, prisma, results, viewers, catalog };
}

describe('TaskOriginReaderProvider.createdFrom (#463)', () => {
  it('видимость фильтрует: невидимая задача в ответ не попадает', async () => {
    const f = make({ rows: [row(), row({ id: T2, title: 'Подготовить ответ' })], visible: [T1] });

    const result = await f.provider.createdFrom(SOURCE, { id: 'u1', permissions: [] });

    expect(result.map((task) => task.id)).toEqual([T1]);
    // Видимость — та же функция, что у списка/карточки задачи: в фильтр
    // уходит участие смотрящего, чужая задача условию не отвечает.
    expect(f.viewers.resolve).toHaveBeenCalledWith({ id: 'u1', permissions: [] });
    const where = f.reads.visibleIds.mock.calls[0]![1] as Record<string, unknown>;
    expect(where.deletedAt).toBeNull();
    expect(JSON.stringify(where)).toContain('participants');
    expect(JSON.stringify(where)).toContain('u1');
  });

  it('пустой список созданных — без запроса каталога и поддерева', async () => {
    const f = make({ rows: [] });

    await expect(f.provider.createdFrom(SOURCE, { id: 'u1', permissions: [] })).resolves.toEqual(
      [],
    );
    expect(f.viewers.resolve).not.toHaveBeenCalled();
    expect(f.catalog.stagesByIds).not.toHaveBeenCalled();
  });

  it('стадия и итог — каталогом, срок — ISO, время — с подзадачами, итог задачи', async () => {
    const f = make({
      rows: [row({ resultCount: 2 }), row({ id: T2, spentMinutes: 15 })],
      stages: [STAGE],
      spent: [
        [T1, 135],
        [T2, 15],
      ],
    });

    const [first, second] = await f.provider.createdFrom(SOURCE, { id: 'u1', permissions: [] });

    expect(first).toEqual({
      id: T1,
      number: 7,
      title: 'Внести изменения в ОВ1.1',
      typeId: 'type-1',
      stageId: 's-1',
      stageName: 'В работе',
      stageColor: 'blue',
      systemState: 'active',
      outcome: null,
      assigneeId: 'bob',
      deadline: '2026-11-20T00:00:00.000Z',
      spentMinutes: 90,
      spentWithSubtasks: 135,
      hasResult: true,
      createdAt: '2026-11-10T09:00:00.000Z',
    });
    // Нет строки поддерева — своё время задачи (удалённых подзадач нет).
    expect(second!.spentWithSubtasks).toBe(15);
    expect(second!.hasResult).toBe(false);
    expect(f.catalog.stagesByIds).toHaveBeenCalledTimes(1);
  });

  it('итоговая стадия отдаёт свой outcome', async () => {
    const f = make({
      rows: [row({ systemState: 'closed' })],
      stages: [{ ...STAGE, systemState: 'closed', outcome: 'success' }],
    });

    const [task] = await f.provider.createdFrom(SOURCE, { id: 'u1', permissions: [] });

    expect(task!.outcome).toBe('success');
    expect(task!.systemState).toBe('closed');
  });
});

describe('TaskOriginReaderProvider без видимости (#463)', () => {
  it('countCreatedFrom считает всех — смотрящего не развязывает', async () => {
    const f = make({});

    await expect(f.provider.countCreatedFrom(SOURCE)).resolves.toBe(3);
    expect(f.origins.countCreated).toHaveBeenCalledWith(SOURCE, undefined);
    expect(f.viewers.resolve).not.toHaveBeenCalled();
  });

  it('participantsOfCreated отдаёт круг задачи-источника', async () => {
    const f = make({});

    await expect(f.provider.participantsOfCreated(SOURCE)).resolves.toEqual(['alice', 'bob']);
    expect(f.origins.participantsOfCreated).toHaveBeenCalledWith(SOURCE, undefined);
  });
});

describe('TaskOriginReaderProvider.originOf (#463)', () => {
  it('нет происхождения — null', async () => {
    const f = make({ origin: null });

    await expect(f.provider.originOf(T1)).resolves.toBeNull();
  });

  it('происхождение — вид и id записи', async () => {
    const f = make({ origin: { sourceKind: 'letter', sourceId: SOURCE.id } });

    await expect(f.provider.originOf(T1)).resolves.toEqual(SOURCE);
  });

  it('неизвестный вид записи (аномалия данных) — null, без оракула', async () => {
    const f = make({ origin: { sourceKind: 'chat', sourceId: SOURCE.id } });

    await expect(f.provider.originOf(T1)).resolves.toBeNull();
  });
});

describe('TaskOriginReaderProvider.resultSnapshot (#463)', () => {
  it('снимок: номер, название, стадия, итог стадии и текст последней ревизии', async () => {
    const f = make({ result: { text: 'Комплект собран — проверьте состав' } });

    await expect(f.provider.resultSnapshot(T1)).resolves.toEqual({
      taskId: T1,
      number: 7,
      title: 'Внести изменения в ОВ1.1',
      stageName: 'В работе',
      outcome: null,
      text: 'Комплект собран — проверьте состав',
    });
    // Видимость порт не проверяет (её задаёт чат записи-источника): задача
    // читается по id без смотрящего, мягко удалённая — null.
    expect(f.prisma.task.findFirst).toHaveBeenCalledWith({
      where: { id: T1, deletedAt: null },
      select: { id: true, number: true, title: true, stageId: true },
    });
  });

  it('итоговая стадия отдаёт свой outcome', async () => {
    const f = make({ stages: [{ ...STAGE, systemState: 'closed', outcome: 'success' }] });

    await expect(f.provider.resultSnapshot(T1)).resolves.toMatchObject({ outcome: 'success' });
  });

  it('удалённая/несуществующая задача — null, без чтения каталога и итогов', async () => {
    const f = make({ task: null });

    await expect(f.provider.resultSnapshot(T1)).resolves.toBeNull();
    expect(f.catalog.stagesByIds).not.toHaveBeenCalled();
    expect(f.results.findCurrent).not.toHaveBeenCalled();
  });

  it('итога нет и стадии нет в каталоге — пустой текст и «—»', async () => {
    const snapshot = await make({ stages: [], result: null }).provider.resultSnapshot(T1);

    expect(snapshot).toMatchObject({ stageName: '—', outcome: null, text: '' });
  });

  it('текст итога обрезается до 5000 символов (потолок контракта блока)', async () => {
    const snapshot = await make({ result: { text: 'я'.repeat(5001) } }).provider.resultSnapshot(T1);

    expect(snapshot?.text).toHaveLength(5000);
  });

  it('в транзакции читает клиентом tx, а не пулом', async () => {
    const f = make({ result: { text: 'Готово' } });
    const tx = { task: { findFirst: vi.fn(async () => SNAPSHOT_TASK) } };

    await f.provider.resultSnapshot(T1, tx as never);

    expect(tx.task.findFirst).toHaveBeenCalledTimes(1);
    expect(f.prisma.task.findFirst).not.toHaveBeenCalled();
    expect(f.results.findCurrent).toHaveBeenCalledWith(T1, tx);
  });
});

describe('RecordOriginsRepository.createdTasks (#463)', () => {
  it('живые задачи записи: удалённые не входят, порядок создания, потолок', async () => {
    const findMany = vi.fn<(args: Record<string, unknown>) => Promise<unknown[]>>(async () => [
      {
        id: T1,
        number: 7,
        title: 'Поручение',
        typeId: 'type-1',
        stageId: 's-1',
        systemState: 'active',
        assigneeId: 'bob',
        deadline: null,
        spentMinutes: 0,
        createdAt: new Date('2026-11-10T09:00:00.000Z'),
        _count: { results: 1 },
      },
    ]);
    const repo = new RecordOriginsRepository({ task: { findMany } } as never);

    const rows = await repo.createdTasks(SOURCE, 200);

    expect(rows).toEqual([
      {
        id: T1,
        number: 7,
        title: 'Поручение',
        typeId: 'type-1',
        stageId: 's-1',
        systemState: 'active',
        assigneeId: 'bob',
        deadline: null,
        spentMinutes: 0,
        createdAt: new Date('2026-11-10T09:00:00.000Z'),
        resultCount: 1,
      },
    ]);
    const args = findMany.mock.calls[0]![0] as Record<string, unknown>;
    expect(args.where).toMatchObject({
      deletedAt: null,
      recordOrigin: { is: { sourceKind: 'letter', sourceId: SOURCE.id } },
    });
    expect(args.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
    expect(args.take).toBe(200);
  });

  it('участники — без дублей: постановщик, ответственный, соисполнители, наблюдатели', async () => {
    const findMany = vi.fn(async () => [
      {
        creatorId: 'alice',
        assigneeId: 'bob',
        participants: [{ userId: 'bob' }, { userId: 'carol' }],
      },
      {
        creatorId: 'alice',
        assigneeId: 'dave',
        participants: [{ userId: 'carol' }],
      },
    ]);
    const repo = new RecordOriginsRepository({ task: { findMany } } as never);

    await expect(repo.participantsOfCreated(SOURCE)).resolves.toEqual([
      'alice',
      'bob',
      'carol',
      'dave',
    ]);
  });
});

describe('TasksRepository.spentWithSubtasks (#463)', () => {
  it('суммирует своё время и подзадачи двух уровней', async () => {
    // Строки рекурсивного CTE: корень (90), подзадача (30), её подзадача (15).
    const queryRaw = vi.fn(async () => [
      { root_id: T1, spent_minutes: 90 },
      { root_id: T1, spent_minutes: 30 },
      { root_id: T1, spent_minutes: 15 },
    ]);
    const repo = new TasksRepository({ $queryRaw: queryRaw } as never);

    const totals = await repo.spentWithSubtasks([T1]);

    expect(totals.get(T1)).toBe(135);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('пустая пачка — без запроса', async () => {
    const queryRaw = vi.fn(async () => []);
    const repo = new TasksRepository({ $queryRaw: queryRaw } as never);

    await expect(repo.spentWithSubtasks([])).resolves.toEqual(new Map());
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
