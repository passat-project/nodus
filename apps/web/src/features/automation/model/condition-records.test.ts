import { describe, expect, it } from 'vitest';

import { PREDICATE_KINDS, predicateKindsOf, recordsModuleOf } from './condition-records.js';

describe('вид записей выборки (#1076)', () => {
  it('эта запись — вид маршрута, задачные субъекты — задачи', () => {
    expect(recordsModuleOf({ kind: 'self' }, 'task')).toBe('task');
    expect(recordsModuleOf({ kind: 'self' }, 'letter')).toBe('letter');
    expect(recordsModuleOf({ kind: 'subtasks' }, 'task')).toBe('task');
    expect(recordsModuleOf({ kind: 'project_tasks' }, 'letter')).toBe('task');
    expect(recordsModuleOf({ kind: 'folder_type_tasks', folderTypeId: 'x' }, 'task')).toBe('task');
  });

  it('проект и папки — свои атрибуты, поле-ссылка — по типу ссылки', () => {
    expect(recordsModuleOf({ kind: 'project' }, 'task')).toBe('project');
    expect(recordsModuleOf({ kind: 'project_folders' }, 'task')).toBe('node');
    const ref = { kind: 'ref_field', field: 'cf.00000000-0000-4000-8000-000000000001' } as const;
    expect(recordsModuleOf(ref, 'task', 'node')).toBe('node');
    expect(recordsModuleOf(ref, 'task', 'letter')).toBe('letter');
    expect(recordsModuleOf(ref, 'task', 'registry_row')).toBe('registry');
    expect(
      recordsModuleOf(
        { kind: 'registry_rows', registryId: '00000000-0000-4000-8000-000000000010', scope: 'all' },
        'task',
      ),
    ).toBe('registry');
    expect(recordsModuleOf(ref, 'task', 'text')).toBeNull();
    expect(recordsModuleOf(ref, 'task')).toBeNull();
  });

  it('у проекта — статусные предикаты и поля (#856), у папок и реестров — значения полей', () => {
    expect(predicateKindsOf('task')).toEqual(PREDICATE_KINDS);
    expect(predicateKindsOf('letter')).toEqual(PREDICATE_KINDS);
    expect(predicateKindsOf('project')).toEqual([
      'type_is',
      'type_in',
      'field',
      'stage_is',
      'system_state',
      'outcome',
    ]);
    expect(predicateKindsOf('node')).toEqual(['field']);
    expect(predicateKindsOf('registry')).toEqual(['field']);
    expect(predicateKindsOf(null)).toEqual([]);
  });
});
