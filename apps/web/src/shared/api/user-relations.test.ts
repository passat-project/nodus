import { describe, expect, it } from 'vitest';

import { assigneeTasksUrl, memberProjectsUrl, userRelationsKeys } from './user-relations.js';

/** AUD-028 (#866): вкладки-связи карточки сотрудника не должны показывать
 *  пересечение со смотрящим — только его собственное участие. */
describe('адреса вкладок карточки сотрудника (#866, AUD-028)', () => {
  it('задачи: scope=all вместе с assigneeId', () => {
    const url = assigneeTasksUrl('00000000-0000-4000-8000-000000000001');
    expect(url).toContain('assigneeId=00000000-0000-4000-8000-000000000001');
    expect(url).toContain('scope=all');
  });

  it('проекты: scope=all вместе с memberId', () => {
    const url = memberProjectsUrl('00000000-0000-4000-8000-000000000001');
    expect(url).toContain('memberId=00000000-0000-4000-8000-000000000001');
    expect(url).toContain('scope=all');
  });

  it('серверный поиск во вкладках (#956): search в обоих списках', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(assigneeTasksUrl(id, 'ПП-12')).toContain(`search=${encodeURIComponent('ПП-12')}`);
    expect(memberProjectsUrl(id, 'Смета')).toContain(`search=${encodeURIComponent('Смета')}`);
    // Пустой запрос не добавляет параметр (канонический URL без поиска).
    expect(assigneeTasksUrl(id, '  ')).not.toContain('search=');
  });

  it('проекты: пробрасывает filterTree, viewId и archived (#1319)', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const tree = {
      kind: 'group' as const,
      logic: 'and' as const,
      items: [{ kind: 'rule' as const, field: 'name', op: 'contains' as const, value: 'Объект' }],
    };
    const url = memberProjectsUrl(
      id,
      '',
      { filter: [], sort: [], totals: [], filterTree: tree, viewId: 'v-1' },
      'all',
    );
    expect(url).toContain('archived=all');
    expect(url).toContain('viewId=v-1');
    expect(url).toContain(`filterTree=${encodeURIComponent(JSON.stringify(tree))}`);
  });
});

describe('ключи вкладок карточки сотрудника (#956, #1036)', () => {
  it('префикс накрывает канонический ключ и search-вариант', () => {
    const prefix = userRelationsKeys.tasksAll();
    expect(prefix).toEqual(['tasks', 'assignee']);
    for (const key of [userRelationsKeys.tasks('u-1'), userRelationsKeys.tasks('u-1', 'Смета')]) {
      expect(key.slice(0, prefix.length)).toEqual([...prefix]);
    }
  });

  it('без поиска — канонический ключ, с поиском — отдельная ветка', () => {
    expect(userRelationsKeys.tasks('u-1')).toEqual(['tasks', 'assignee', 'u-1']);
    expect(userRelationsKeys.tasks('u-1', 'Смета')).toEqual([
      'tasks',
      'assignee',
      'u-1',
      { search: 'Смета' },
    ]);
    expect(userRelationsKeys.projects('u-1')).toEqual(['projects', 'member', 'u-1']);
    expect(userRelationsKeys.projects('u-1', 'Смета')).toEqual([
      'projects',
      'member',
      'u-1',
      { search: 'Смета' },
    ]);
  });
});
