import { describe, expect, it, vi } from 'vitest';

import { counterpartyRelationsKeys } from '../api/counterparty-relations.js';
import { lettersKeys } from '../api/letters-keys.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { counterpartiesKeys } from '../counterparties/keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';
import { pushProjectKeys } from './project-invalidation.js';

function batcherOf(): { batcher: KeyBatcher; keys: string[] } {
  const keys: string[] = [];
  const batcher: KeyBatcher = {
    push: (key) => {
      keys.push(JSON.stringify(key));
    },
    flush: vi.fn(),
    dispose: vi.fn(),
  };
  return { batcher, keys };
}

describe('pushProjectKeys — адресные события проекта (#646/#632)', () => {
  it('правка атрибутов папки перечитывает списки задач и канбан (формулы наследников)', () => {
    const { batcher, keys } = batcherOf();
    const handled = pushProjectKeys(batcher, 'project.node_updated', {
      projectId: 'p1',
      nodeId: 'n1',
      fields: ['cf.f1', 'name'],
    });
    expect(handled).toBe(true);
    expect(keys).toContain(JSON.stringify(tasksKeys.listPages()));
    expect(keys).toContain(JSON.stringify(tasksKeys.kanbanAll()));
  });

  it('правка без атрибутов списки задач не трогает', () => {
    const { batcher, keys } = batcherOf();
    pushProjectKeys(batcher, 'project.node_updated', {
      projectId: 'p1',
      nodeId: 'n1',
      fields: ['name'],
    });
    expect(keys).not.toContain(JSON.stringify(tasksKeys.listPages()));
  });

  it('project.updated с атрибутом тоже обновляет списки (формулы на проект)', () => {
    const { batcher, keys } = batcherOf();
    pushProjectKeys(batcher, 'project.updated', {
      projectId: 'p1',
      fields: ['cf.f2'],
    });
    expect(keys).toContain(JSON.stringify(tasksKeys.listPages()));
    expect(keys).toContain(JSON.stringify(tasksKeys.kanbanAll()));
  });

  it('перемещение папки проекта обновляет структуру, а чужое событие не обрабатывается (#1454)', () => {
    const moved = batcherOf();
    expect(pushProjectKeys(moved.batcher, 'project.node_moved', { projectId: 'p1' })).toBe(true);
    expect(moved.keys.length).toBeGreaterThan(0);

    const foreign = batcherOf();
    expect(pushProjectKeys(foreign.batcher, 'chat.message_created', { projectId: 'p1' })).toBe(
      false,
    );
    expect(foreign.keys).toHaveLength(0);
  });

  it('инвалидирует счётчики типов проектов при смене visibility, состава участников и ростера (#1616)', () => {
    const typesKey = JSON.stringify(['projects', 'types']);

    const vis = batcherOf();
    pushProjectKeys(vis.batcher, 'project.updated', { projectId: 'p1', fields: ['visibility'] });
    expect(vis.keys).toContain(typesKey);

    const part = batcherOf();
    pushProjectKeys(part.batcher, 'project.participants_changed', { projectId: 'p1' });
    expect(part.keys).toContain(typesKey);

    const roster = batcherOf();
    pushProjectKeys(roster.batcher, 'project.roster_synced', { projectId: 'p1' });
    expect(roster.keys).toContain(typesKey);
  });

  it('инвалидирует проекты заказчика и счётчики контрагентов (W14-15)', () => {
    const { batcher, keys } = batcherOf();
    pushProjectKeys(batcher, 'project.created', { projectId: 'p1' });
    expect(keys).toContain(JSON.stringify(counterpartyRelationsKeys.projectsByClientAll()));
    expect(keys).toContain(JSON.stringify(counterpartiesKeys.all));
  });

  it('инвалидирует детали, ветку, связи задач и активный таймер при смене состава/видимости проекта (#1910)', () => {
    const timerKey = JSON.stringify(tasksKeys.timer());
    const detailsKey = JSON.stringify(tasksKeys.detailsAll());
    const branchKey = JSON.stringify(tasksKeys.branchAll());
    const relationsKey = JSON.stringify(tasksKeys.relationsAll());

    const part = batcherOf();
    pushProjectKeys(part.batcher, 'project.participants_changed', { projectId: 'p1' });
    expect(part.keys).toContain(detailsKey);
    expect(part.keys).toContain(branchKey);
    expect(part.keys).toContain(relationsKey);
    expect(part.keys).toContain(timerKey);

    const roster = batcherOf();
    pushProjectKeys(roster.batcher, 'project.roster_synced', { projectId: 'p1' });
    expect(roster.keys).toContain(detailsKey);
    expect(roster.keys).toContain(branchKey);
    expect(roster.keys).toContain(relationsKey);
    expect(roster.keys).toContain(timerKey);

    const vis = batcherOf();
    pushProjectKeys(vis.batcher, 'project.updated', { projectId: 'p1', fields: ['visibility'] });
    expect(vis.keys).toContain(detailsKey);
    expect(vis.keys).toContain(branchKey);
    expect(vis.keys).toContain(relationsKey);
    expect(vis.keys).toContain(timerKey);
    expect(vis.keys).toContain(JSON.stringify(lettersKeys.detailsAll()));
    expect(vis.keys).toContain(JSON.stringify(lettersKeys.lists()));
    expect(vis.keys).toContain(JSON.stringify(lettersKeys.counters()));
    expect(part.keys).toContain(JSON.stringify(lettersKeys.detailsAll()));
    expect(roster.keys).toContain(JSON.stringify(lettersKeys.lists()));
  });

  it('переименование/смена вида/перенос папки обновляют детали задач (хлебные крошки #2068), а правка description — нет', () => {
    const detailsKey = JSON.stringify(tasksKeys.detailsAll());

    const renamed = batcherOf();
    pushProjectKeys(renamed.batcher, 'project.node_updated', {
      projectId: 'p1',
      nodeId: 'n1',
      fields: ['name'],
    });
    expect(renamed.keys).toContain(detailsKey);

    const rekind = batcherOf();
    pushProjectKeys(rekind.batcher, 'project.node_updated', {
      projectId: 'p1',
      nodeId: 'n1',
      fields: ['kindId'],
    });
    expect(rekind.keys).toContain(detailsKey);

    const moved = batcherOf();
    pushProjectKeys(moved.batcher, 'project.node_moved', { projectId: 'p1', nodeId: 'n1' });
    expect(moved.keys).toContain(detailsKey);

    const projRenamed = batcherOf();
    pushProjectKeys(projRenamed.batcher, 'project.updated', {
      projectId: 'p1',
      fields: ['name'],
    });
    expect(projRenamed.keys).toContain(detailsKey);

    const descOnly = batcherOf();
    pushProjectKeys(descOnly.batcher, 'project.node_updated', {
      projectId: 'p1',
      nodeId: 'n1',
      fields: ['description'],
    });
    expect(descOnly.keys).not.toContain(detailsKey);
  });
});
