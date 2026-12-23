import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import type { FormulaRecordData, RecordValuesReader } from '../ports/record-values.port.js';
import { NIL_ACTOR_ID } from './formula-context.service.js';
import {
  buildFormulaRecord,
  createFormulaContextService,
  createFormulaSnapshot,
} from './formula-context.test-helper.js';

/** A7-1/A7-2: актор уезжает в выборки агрегатов (у личной задачи выборка —
 *  только его зона видимости), а задачи папки фильтруются проектом папки. */
describe('FormulaContextService: выборки агрегатов (A7-1/A7-2)', () => {
  const ACTOR = { id: 'u1', permissions: [] };
  const subtasksAst: FormulaNode = {
    kind: 'aggregate',
    from: { kind: 'related', selector: { kind: 'subtasks' } },
    fn: 'count',
  };
  const relationsAst: FormulaNode = {
    kind: 'aggregate',
    from: {
      kind: 'related',
      selector: { kind: 'relations', relation: 'blocks', direction: 'out' },
    },
    fn: 'count',
  };
  const nodeTasksAst: FormulaNode = {
    kind: 'aggregate',
    from: { kind: 'related', selector: { kind: 'node_tasks' } },
    fn: 'count',
  };

  /** Создаёт мок читателя записей для сценариев выборок агрегатов. */
  function readerFor(host: Partial<FormulaRecordData>) {
    return {
      record: vi.fn(async (kind: string, id: string) => {
        if (id === 'task1') return buildFormulaRecord({ id: 'task1', ...host });
        if (id === 'p1') return buildFormulaRecord({ kind: 'project', id: 'p1', projectId: 'p1' });
        return null;
      }),
      subtasks: vi.fn(async () => []),
      relatedTasks: vi.fn(async () => []),
      nodeTasks: vi.fn(async () => []),
      projectNodes: vi.fn(async () => [
        buildFormulaRecord({ kind: 'node', id: 'n1', projectId: 'p1', placeId: 'k1' }),
      ]),
    };
  }

  it('актор уезжает в выборки, папка — со своим проектом', async () => {
    const reader = readerFor({ projectId: 'p1', nodeId: 'n1' });
    await createFormulaContextService(reader as unknown as RecordValuesReader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [subtasksAst, relationsAst, nodeTasksAst],
      snapshot: createFormulaSnapshot(),
      actor: ACTOR,
    });
    expect(reader.subtasks).toHaveBeenCalledWith('task1', { actor: ACTOR }, undefined);
    expect(reader.relatedTasks).toHaveBeenCalledWith(
      'task1',
      'blocks',
      'out',
      { actor: ACTOR },
      undefined,
    );
    expect(reader.nodeTasks).toHaveBeenCalledWith('n1', 'p1', undefined);
  });

  it('личный хост с актором — выборка идёт с актором (не «все личные задачи»)', async () => {
    const reader = readerFor({ projectId: null });
    await createFormulaContextService(reader as unknown as RecordValuesReader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [subtasksAst],
      snapshot: createFormulaSnapshot(),
      actor: ACTOR,
    });
    expect(reader.subtasks).toHaveBeenCalledWith('task1', { actor: ACTOR }, undefined);
  });

  it('фоновый путь без актора — выборка без опций (порт вернёт пусто)', async () => {
    const reader = readerFor({ projectId: 'p1' });
    await createFormulaContextService(reader as unknown as RecordValuesReader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [subtasksAst],
      snapshot: createFormulaSnapshot(),
    });
    expect(reader.subtasks).toHaveBeenCalledWith('task1', undefined, undefined);
  });

  it('личный хост без проекта — папка не читается, node_tasks пуст', async () => {
    const reader = readerFor({ projectId: null, nodeId: 'n1' });
    const context = await createFormulaContextService(
      reader as unknown as RecordValuesReader,
    ).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [nodeTasksAst],
      snapshot: createFormulaSnapshot(),
    });
    expect(reader.projectNodes).not.toHaveBeenCalled();
    expect(reader.nodeTasks).not.toHaveBeenCalled();
    expect(context!.resolver.select({ kind: 'related', selector: { kind: 'node_tasks' } })).toEqual(
      [],
    );
  });

  it('trustHost: true изолирует внешние выборки, но сохраняет actingUserId для интерактивного актёра (#1808 Р3)', async () => {
    const reader = readerFor({ projectId: 'p1', nodeId: 'n1' });
    const context = await createFormulaContextService(
      reader as unknown as RecordValuesReader,
    ).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [subtasksAst],
      snapshot: createFormulaSnapshot(),
      actor: ACTOR,
      trustHost: true,
    });
    // Внешняя выборка идёт без visibilityActor (строгая изоляция trustHost).
    expect(reader.subtasks).toHaveBeenCalledWith('task1', undefined, undefined);
    // Но личность действующего пользователя сохраняется.
    expect(context?.actingUserId).toBe(ACTOR.id);
  });

  it('нулевой системный актёр NIL_ACTOR_ID не задаёт actingUserId (#1808 Р3)', async () => {
    const reader = readerFor({ projectId: 'p1' });
    const context = await createFormulaContextService(
      reader as unknown as RecordValuesReader,
    ).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [subtasksAst],
      snapshot: createFormulaSnapshot(),
      actor: { id: NIL_ACTOR_ID, permissions: [] },
      trustHost: true,
    });
    expect(context?.actingUserId).toBeUndefined();
  });
});
