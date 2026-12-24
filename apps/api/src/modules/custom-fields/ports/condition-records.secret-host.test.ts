import { describe, expect, it, vi } from 'vitest';

import type { ConditionRecordData, ConditionSelection } from './condition-records.port.js';
import { ConditionRecordsProvider } from './condition-records.provider.js';

/**
 * Регрессионный тест хоста закрытого проекта и его папки в ConditionRecordsProvider:
 * - собственный проект-хост и папка-хост читаются через conditionProject/conditionNode
 *   и не превращаются в пустую выборку;
 * - перекрёстные выборки (ref_field / created_source) остаются fail-closed для
 *   чужих закрытых проектов.
 */

const SECRET_PROJECT = '00000000-0000-4000-8000-000000000801';
const SECRET_NODE = '00000000-0000-4000-8000-000000000802';
const OTHER_PROJECT = '00000000-0000-4000-8000-000000000803';
const TASK_ID = '00000000-0000-4000-8000-000000000804';
const LETTER_ID = '00000000-0000-4000-8000-000000000805';
const REF_FIELD_ID = '00000000-0000-4000-8000-000000000806';

const secretProjectRow: ConditionRecordData = {
  kind: 'project',
  id: SECRET_PROJECT,
  name: 'Закрытый проект',
  typeId: null,
  stageId: null,
  values: { statusFlag: false },
  projectId: SECRET_PROJECT,
  parentId: null,
  nodeId: null,
};

const secretNodeRow: ConditionRecordData = {
  kind: 'node',
  id: SECRET_NODE,
  name: 'Папка закрытого проекта',
  typeId: null,
  stageId: null,
  values: { ready: false },
  projectId: SECRET_PROJECT,
  parentId: null,
  nodeId: null,
};

const letterRow: ConditionRecordData = {
  kind: 'letter',
  id: LETTER_ID,
  name: 'Входящее письмо',
  typeId: null,
  stageId: null,
  values: { [REF_FIELD_ID]: SECRET_PROJECT },
  projectId: null,
  parentId: null,
  nodeId: null,
};

function makeProvider() {
  const tasks = {
    conditionTasks: vi.fn(async (): Promise<ConditionSelection> => ({
      records: [
        {
          kind: 'task',
          id: TASK_ID,
          name: 'Задача закрытого проекта',
          typeId: null,
          stageId: null,
          values: {},
          projectId: SECRET_PROJECT,
          parentId: null,
          nodeId: SECRET_NODE,
        },
      ],
      overflowed: false,
    })),
    conditionOrigin: vi.fn(async () => ({ kind: 'project' as const, id: SECRET_PROJECT })),
  };

  /** Имитирует fail-closed фильтрацию conditionRecords в ProjectFormulaValuesProvider. */
  const projects = {
    conditionProject: vi.fn(async (id: string) =>
      id === SECRET_PROJECT ? secretProjectRow : null,
    ),
    conditionNode: vi.fn(async (id: string) => (id === SECRET_NODE ? secretNodeRow : null)),
    conditionNodes: vi.fn(async () => ({ records: [secretNodeRow], overflowed: false })),
    conditionRecords: vi.fn(
      async (
        kind: 'project' | 'node',
        ids: readonly string[],
        _tx?: unknown,
        opts?: { excludeSecretExceptProjectId?: string | null },
      ): Promise<ConditionRecordData[]> => {
        const allowed = opts?.excludeSecretExceptProjectId ?? null;
        if (allowed !== SECRET_PROJECT) return [];
        if (kind === 'project') return ids.includes(SECRET_PROJECT) ? [secretProjectRow] : [];
        return ids.includes(SECRET_NODE) ? [secretNodeRow] : [];
      },
    ),
  };

  const letters = {
    conditionLetter: vi.fn(async (id: string) => (id === LETTER_ID ? letterRow : null)),
  };
  const projectsReader = { refsFor: vi.fn(async () => []) };
  const registry = {
    definitions: vi.fn(async () => [{ id: REF_FIELD_ID, type: 'project' }]),
  };

  const provider = new ConditionRecordsProvider(
    tasks as never,
    projects as never,
    letters as never,
    projectsReader as never,
    registry as never,
  );
  return { provider, tasks, projects };
}

describe('ConditionRecordsProvider: закрытый проект/папка как хост и внешние ссылки', () => {
  it('закрытый проект-хост корректно резолвит self и project_tasks через conditionProject', async () => {
    const { provider, tasks, projects } = makeProvider();

    const selfSel = await provider.selection(
      { kind: 'project', id: SECRET_PROJECT },
      { kind: 'self' },
    );
    expect(selfSel.records).toEqual([secretProjectRow]);
    expect(projects.conditionProject).toHaveBeenCalledWith(SECRET_PROJECT, undefined);
    expect(projects.conditionRecords).not.toHaveBeenCalled();

    const tasksSel = await provider.selection(
      { kind: 'project', id: SECRET_PROJECT },
      { kind: 'project_tasks' },
    );
    expect(tasksSel.records.map((r) => r.id)).toEqual([TASK_ID]);
    expect(tasks.conditionTasks).toHaveBeenCalledWith(
      { kind: 'project_tasks', projectId: SECRET_PROJECT },
      undefined,
    );
  });

  it('папка закрытого проекта корректно резолвит self и folder_tasks через conditionNode', async () => {
    const { provider, tasks, projects } = makeProvider();

    const selfSel = await provider.selection({ kind: 'node', id: SECRET_NODE }, { kind: 'self' });
    expect(selfSel.records).toEqual([secretNodeRow]);
    expect(projects.conditionNode).toHaveBeenCalledWith(SECRET_NODE, undefined);
    expect(projects.conditionRecords).not.toHaveBeenCalled();

    const folderTasks = await provider.selection(
      { kind: 'node', id: SECRET_NODE },
      { kind: 'folder_tasks' },
    );
    expect(folderTasks.records.map((r) => r.id)).toEqual([TASK_ID]);
    expect(tasks.conditionTasks).toHaveBeenCalledWith(
      { kind: 'node_tasks', nodeId: SECRET_NODE, projectId: SECRET_PROJECT },
      undefined,
    );
  });

  it('внешний хост (письмо / задача другого проекта) не получает чужой закрытый проект через ref_field и created_source', async () => {
    const { provider, tasks, projects } = makeProvider();

    const refSel = await provider.selection(
      { kind: 'letter', id: LETTER_ID },
      { kind: 'ref_field', field: `cf.${REF_FIELD_ID}` },
    );
    expect(refSel.records).toEqual([]);
    expect(projects.conditionRecords).toHaveBeenCalledWith('project', [SECRET_PROJECT], undefined, {
      excludeSecretExceptProjectId: null,
    });

    tasks.conditionTasks.mockResolvedValueOnce({
      records: [
        {
          kind: 'task',
          id: TASK_ID,
          name: 'Задача чужого проекта',
          typeId: null,
          stageId: null,
          values: {},
          projectId: OTHER_PROJECT,
          parentId: null,
          nodeId: null,
        },
      ],
      overflowed: false,
    });
    const sourceSel = await provider.selection(
      { kind: 'task', id: TASK_ID },
      { kind: 'created_source' },
    );
    expect(sourceSel.records).toEqual([]);
    expect(projects.conditionRecords).toHaveBeenLastCalledWith(
      'project',
      [SECRET_PROJECT],
      undefined,
      { excludeSecretExceptProjectId: OTHER_PROJECT },
    );
  });
});
