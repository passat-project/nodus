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

function setup(host: { kind: 'task' | 'letter'; row: ConditionRecordData }) {
  const tasks = {
    conditionTasks: vi.fn(async (query: { kind: string }) =>
      query.kind === 'one' ? one(host.row) : one(record('task', TASK)),
    ),
    conditionOrigin: vi.fn(async () => null as { kind: string; id: string } | null),
  };
  const projects = {
    conditionRecords: vi.fn(async () => [] as ConditionRecordData[]),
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
  return { provider, tasks, projects, letters };
}

const taskHost = () => setup({ kind: 'task', row: record('task', HOST, { projectId: PROJECT }) });
const letterHost = () => setup({ kind: 'letter', row: record('letter', HOST) });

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

  it('источник — проект или папка: запись проекта читает projects', async () => {
    const d = taskHost();
    d.tasks.conditionOrigin.mockResolvedValue({ kind: 'project', id: PROJECT });
    d.projects.conditionRecords.mockResolvedValue([record('project', PROJECT)]);
    expect(
      (await d.provider.selection({ kind: 'task', id: HOST }, { kind: 'created_source' })).records,
    ).toEqual([record('project', PROJECT)]);
    expect(d.projects.conditionRecords).toHaveBeenLastCalledWith('project', [PROJECT], undefined);

    d.tasks.conditionOrigin.mockResolvedValue({ kind: 'node', id: NODE });
    d.projects.conditionRecords.mockResolvedValue([record('node', NODE)]);
    await d.provider.selection({ kind: 'task', id: HOST }, { kind: 'created_source' });
    expect(d.projects.conditionRecords).toHaveBeenLastCalledWith('node', [NODE], undefined);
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
