import { describe, expect, it, vi } from 'vitest';

import { ConditionRecordsProvider } from './condition-records.provider.js';
import type { ConditionRecordData, ConditionSelection } from './condition-records.port.js';

/**
 * Происхождение задачи в общей выборке (#635, #436): «задачи, созданные из
 * этой записи» — множество задач из `record_origins` (источник — сама запись,
 * `ownerId` сужает до кнопки/правила), «запись, из которой создана задача» —
 * единичная запись, вид которой знает владелец таблицы происхождения.
 */

const HOST = '00000000-0000-4000-8000-000000000701';
const TASK = '00000000-0000-4000-8000-000000000702';
const LETTER = '00000000-0000-4000-8000-000000000703';
const PROJECT = '00000000-0000-4000-8000-000000000704';
const NODE = '00000000-0000-4000-8000-000000000705';
const OWNER = '00000000-0000-4000-8000-000000000706';
const KIND = '00000000-0000-4000-8000-000000000707';

function record(
  kind: ConditionRecordData['kind'],
  id: string,
  patch: Partial<ConditionRecordData> = {},
): ConditionRecordData {
  return {
    kind,
    id,
    name: `#${id}`,
    typeId: null,
    stageId: null,
    values: {},
    projectId: null,
    parentId: null,
    nodeId: null,
    ...patch,
  };
}

const empty: ConditionSelection = { records: [], overflowed: false };
const one = (row: ConditionRecordData): ConditionSelection => ({
  records: [row],
  overflowed: false,
});

function setup(host: { kind: 'task' | 'letter' | 'node'; row: ConditionRecordData }) {
  const tasks = {
    conditionTasks: vi.fn(async (query: { kind: string }) =>
      query.kind === 'one' ? one(host.row) : one(record('task', TASK)),
    ),
    conditionOrigin: vi.fn(async () => null as { kind: string; id: string } | null),
  };
  const projects = {
    conditionProject: vi.fn(async () => null as ConditionRecordData | null),
    conditionNode: vi.fn(async (id: string) =>
      host.kind === 'node' && id === host.row.id ? host.row : null,
    ),
    conditionRecords: vi.fn(async () => [] as ConditionRecordData[]),
    conditionNodes: vi.fn(async (): Promise<ConditionSelection> => ({
      records: [],
      overflowed: false,
    })),
  };
  const letters = {
    conditionLetter: vi.fn(async () => (host.kind === 'letter' ? host.row : null)),
  };
  const projectsReader = { refsFor: vi.fn(async () => []) };
  const registry = { definitions: vi.fn(async () => []) };
  const provider = new ConditionRecordsProvider(
    tasks as never,
    projects as never,
    letters as never,
    projectsReader as never,
    registry as never,
  );
  return { provider, tasks, projects, letters, registry };
}

const taskHost = () => setup({ kind: 'task', row: record('task', HOST, { projectId: PROJECT }) });
const letterHost = () => setup({ kind: 'letter', row: record('letter', HOST) });
const nodeHost = () =>
  setup({ kind: 'node', row: record('node', HOST, { projectId: PROJECT, typeId: KIND }) });

describe('ConditionRecordsProvider.created_from_this (#635, #436)', () => {
  it('задача: множество задач шагов из этой записи, без сужения по кнопке', async () => {
    const d = taskHost();
    const selection = await d.provider.selection(
      { kind: 'task', id: HOST },
      {
        kind: 'created_from_this',
      },
    );
    expect(selection.records.map((row) => row.id)).toEqual([TASK]);
    expect(d.tasks.conditionTasks).toHaveBeenLastCalledWith(
      { kind: 'created_from', sourceKind: 'task', sourceId: HOST },
      undefined,
    );
  });

  it('ownerId сужает выборку до одной кнопки/правила', async () => {
    const d = taskHost();
    await d.provider.selection(
      { kind: 'task', id: HOST },
      { kind: 'created_from_this', ownerId: OWNER },
    );
    expect(d.tasks.conditionTasks).toHaveBeenLastCalledWith(
      { kind: 'created_from', sourceKind: 'task', sourceId: HOST, ownerId: OWNER },
      undefined,
    );
  });

  it('письмо: источник происхождения — письмо (задачи, созданные из него)', async () => {
    const d = letterHost();
    await d.provider.selection({ kind: 'letter', id: HOST }, { kind: 'created_from_this' });
    expect(d.tasks.conditionTasks).toHaveBeenLastCalledWith(
      { kind: 'created_from', sourceKind: 'letter', sourceId: HOST },
      undefined,
    );
  });
});

describe('ConditionRecordsProvider.created_source (#635, #436)', () => {
  it('происхождения нет — пустая выборка, запись не читается', async () => {
    const d = taskHost();
    const selection = await d.provider.selection(
      { kind: 'task', id: HOST },
      {
        kind: 'created_source',
      },
    );
    expect(selection).toEqual(empty);
    expect(d.tasks.conditionOrigin).toHaveBeenCalledWith(HOST, undefined);
    expect(d.tasks.conditionTasks).toHaveBeenCalledTimes(1);
    expect(d.letters.conditionLetter).not.toHaveBeenCalled();
    expect(d.projects.conditionRecords).not.toHaveBeenCalled();
  });

  it('источник — задача: единичная задача владельца', async () => {
    const d = taskHost();
    d.tasks.conditionOrigin.mockResolvedValue({ kind: 'task', id: TASK });
    const selection = await d.provider.selection(
      { kind: 'task', id: HOST },
      {
        kind: 'created_source',
      },
    );
    expect(selection.records.map((row) => row.id)).toEqual([TASK]);
    expect(d.tasks.conditionTasks).toHaveBeenLastCalledWith(
      { kind: 'ids', ids: [TASK] },
      undefined,
    );
  });

  it('источник — письмо: единичное письмо', async () => {
    const d = taskHost();
    d.tasks.conditionOrigin.mockResolvedValue({ kind: 'letter', id: LETTER });
    d.letters.conditionLetter.mockResolvedValue(record('letter', LETTER));
    const selection = await d.provider.selection(
      { kind: 'task', id: HOST },
      {
        kind: 'created_source',
      },
    );
    expect(selection.records.map((row) => row.id)).toEqual([LETTER]);
    expect(d.letters.conditionLetter).toHaveBeenCalledWith(LETTER, undefined);
  });

  it('источник — проект или папка: запись проекта читает projects с фильтром закрытых проектов', async () => {
    const d = taskHost();
    d.tasks.conditionOrigin.mockResolvedValue({ kind: 'project', id: PROJECT });
    d.projects.conditionRecords.mockResolvedValue([record('project', PROJECT)]);
    expect(
      (await d.provider.selection({ kind: 'task', id: HOST }, { kind: 'created_source' })).records,
    ).toEqual([record('project', PROJECT)]);
    expect(d.projects.conditionRecords).toHaveBeenLastCalledWith('project', [PROJECT], undefined, {
      excludeSecretExceptProjectId: PROJECT,
    });

    d.tasks.conditionOrigin.mockResolvedValue({ kind: 'node', id: NODE });
    d.projects.conditionRecords.mockResolvedValue([record('node', NODE)]);
    await d.provider.selection({ kind: 'task', id: HOST }, { kind: 'created_source' });
    expect(d.projects.conditionRecords).toHaveBeenLastCalledWith('node', [NODE], undefined, {
      excludeSecretExceptProjectId: PROJECT,
    });
  });

  it('ref_field на проект/папку передаёт excludeSecretExceptProjectId (null для письма, projectId для задачи)', async () => {
    const FIELD_ID = '00000000-0000-4000-8000-000000000799';
    const dTask = setup({
      kind: 'task',
      row: record('task', HOST, { projectId: PROJECT, values: { [FIELD_ID]: NODE } }),
    });
    dTask.registry.definitions.mockResolvedValue([{ id: FIELD_ID, type: 'node' } as never]);
    dTask.projects.conditionRecords.mockResolvedValue([record('node', NODE)]);
    await dTask.provider.selection(
      { kind: 'task', id: HOST },
      { kind: 'ref_field', field: `cf.${FIELD_ID}` },
    );
    expect(dTask.projects.conditionRecords).toHaveBeenLastCalledWith('node', [NODE], undefined, {
      excludeSecretExceptProjectId: PROJECT,
    });

    const dLetter = setup({
      kind: 'letter',
      row: record('letter', HOST, { values: { [FIELD_ID]: PROJECT } }),
    });
    dLetter.registry.definitions.mockResolvedValue([{ id: FIELD_ID, type: 'project' } as never]);
    dLetter.projects.conditionRecords.mockResolvedValue([record('project', PROJECT)]);
    await dLetter.provider.selection(
      { kind: 'letter', id: HOST },
      { kind: 'ref_field', field: `cf.${FIELD_ID}` },
    );
    expect(dLetter.projects.conditionRecords).toHaveBeenLastCalledWith(
      'project',
      [PROJECT],
      undefined,
      { excludeSecretExceptProjectId: null },
    );
  });

  it('письмо: записи-источника нет — пустая выборка без чтения происхождения', async () => {
    const d = letterHost();
    const selection = await d.provider.selection(
      { kind: 'letter', id: HOST },
      {
        kind: 'created_source',
      },
    );
    expect(selection).toEqual(empty);
    expect(d.tasks.conditionOrigin).not.toHaveBeenCalled();
  });
});

describe('ConditionRecordsProvider: хозяин-папка (#448/#38)', () => {
  it('«эта запись» у папки — сама папка, вид и проект в записи', async () => {
    const d = nodeHost();
    const selection = await d.provider.selection({ kind: 'node', id: HOST }, { kind: 'self' });
    expect(selection.records).toEqual([record('node', HOST, { projectId: PROJECT, typeId: KIND })]);
    expect(d.projects.conditionNode).toHaveBeenCalledWith(HOST, undefined);
    // Задачи-относительные субъекты у папки не читаются вовсе.
    expect(d.tasks.conditionTasks).not.toHaveBeenCalled();
    expect(d.letters.conditionLetter).not.toHaveBeenCalled();
  });

  it('«задачи папки» — задачи самой папки, а не «текущей папки» записи', async () => {
    const d = nodeHost();
    const selection = await d.provider.selection(
      { kind: 'node', id: HOST },
      { kind: 'folder_tasks' },
    );
    expect(selection.records.map((row) => row.id)).toEqual([TASK]);
    expect(d.tasks.conditionTasks).toHaveBeenLastCalledWith(
      { kind: 'node_tasks', nodeId: HOST, projectId: PROJECT },
      undefined,
    );
  });

  it('задачи и папки проекта папки читаются по её проекту', async () => {
    const d = nodeHost();
    await d.provider.selection({ kind: 'node', id: HOST }, { kind: 'project_tasks' });
    expect(d.tasks.conditionTasks).toHaveBeenLastCalledWith(
      { kind: 'project_tasks', projectId: PROJECT },
      undefined,
    );

    d.projects.conditionNodes.mockResolvedValueOnce(
      one(record('node', NODE, { projectId: PROJECT })),
    );
    const folders = await d.provider.selection(
      { kind: 'node', id: HOST },
      { kind: 'project_folders' },
    );
    expect(folders.records.map((row) => row.id)).toEqual([NODE]);
  });

  it('субъекты задачи у папки пусты: родитель, подзадачи, связи, источник создания', async () => {
    const d = nodeHost();
    for (const subject of [
      { kind: 'parent_task' },
      { kind: 'subtasks' },
      { kind: 'relations', relation: 'relates', direction: 'out' },
      { kind: 'created_source' },
    ] as const) {
      expect(await d.provider.selection({ kind: 'node', id: HOST }, subject)).toEqual(empty);
    }
    expect(d.tasks.conditionTasks).not.toHaveBeenCalled();
    expect(d.tasks.conditionOrigin).not.toHaveBeenCalled();
  });

  it('папка удалена (порт вернул пусто) — пустая выборка без чтений задач', async () => {
    const d = nodeHost();
    d.projects.conditionNode.mockResolvedValueOnce(null);
    expect(await d.provider.selection({ kind: 'node', id: HOST }, { kind: 'self' })).toEqual(empty);
    expect(d.tasks.conditionTasks).not.toHaveBeenCalled();
  });
});
