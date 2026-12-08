import { describe, expect, it } from 'vitest';
import {
  ancestorFieldKey,
  listSystemFieldLabel,
  listsStrings,
  type FolderListItem,
  type NodeKind,
  type ProjectNode,
} from '@nodus/contracts';

import {
  buildFolderKindAndAncestorFilterDefs,
  collectAncestorRowNames,
  collectTaskFolderRowNames,
} from './folder-ancestor-helpers.js';

/** Фабрика вида папки для тестов фильтров предков. */
function makeKind(
  id: string,
  name: string,
  archivedAt: string | null = null,
): Pick<NodeKind, 'id' | 'name' | 'archivedAt'> {
  return { id, name, archivedAt };
}

/** Фабрика узла структуры проекта для тестов фильтров и имён предков. */
function makeNode(
  id: string,
  kindId: string,
  name: string,
): Pick<ProjectNode, 'id' | 'kindId' | 'name'> {
  return { id, kindId, name };
}

/** Фабрика строки списка папок для проверки клиентского match. */
function makeFolderItem(kindId: string, ancestors?: FolderListItem['ancestors']): FolderListItem {
  return {
    id: 'folder-1',
    kindId,
    ancestors,
  } as unknown as FolderListItem;
}

describe('folder-ancestor-helpers (#469)', () => {
  it('возвращает пустой список фильтров при undefined или полностью архивных видах', () => {
    expect(buildFolderKindAndAncestorFilterDefs(undefined, undefined)).toEqual([]);
    expect(
      buildFolderKindAndAncestorFilterDefs(
        [makeKind('k-arch', 'Архивный', '2026-01-01T00:00:00.000Z')],
        [makeNode('n1', 'k-arch', 'Секция 1')],
      ),
    ).toEqual([]);
  });

  it('собирает фильтр «Вид папки» и фильтры «Папка выше» только для активных видов с узлами', () => {
    const kinds = [
      makeKind('k-obj', 'Объект'),
      makeKind('k-sec', 'Раздел'),
      makeKind('k-empty', 'Пустой вид'),
      makeKind('k-arch', 'Архив', '2026-01-01T00:00:00.000Z'),
    ];
    const nodes = [
      makeNode('n-obj-1', 'k-obj', 'Корпус А'),
      makeNode('n-obj-2', 'k-obj', 'Корпус Б'),
      makeNode('n-sec-1', 'k-sec', 'АР'),
      makeNode('n-arch-1', 'k-arch', 'Старое'),
    ];

    const defs = buildFolderKindAndAncestorFilterDefs(kinds, nodes);

    // Ожидаем: kind + ancestor.k-obj + ancestor.k-sec (k-empty и k-arch пропускаются)
    expect(defs.map((d) => d.id)).toEqual([
      'kind',
      ancestorFieldKey('k-obj'),
      ancestorFieldKey('k-sec'),
    ]);

    const kindDef = defs[0]!;
    expect(kindDef.label).toBe(listSystemFieldLabel('folder', 'kind'));
    expect(kindDef.type).toBe('select');
    expect(kindDef.options).toEqual([
      { value: 'k-obj', label: 'Объект' },
      { value: 'k-sec', label: 'Раздел' },
      { value: 'k-empty', label: 'Пустой вид' },
    ]);

    const objAncestorDef = defs[1]!;
    expect(objAncestorDef.label).toBe(`${listsStrings.panel.ancestorFieldPrefix}Объект`);
    expect(objAncestorDef.options).toEqual([
      { value: 'n-obj-1', label: 'Корпус А' },
      { value: 'n-obj-2', label: 'Корпус Б' },
    ]);

    // Проверка клиентского предиката match для kind и ancestor
    const matching = makeFolderItem('k-sec', {
      'k-obj': { id: 'n-obj-1', name: 'Корпус А' },
    });
    const withoutAncestors = makeFolderItem('k-obj');

    expect(kindDef.match(matching, 'k-sec')).toBe(true);
    expect(kindDef.match(matching, 'k-obj')).toBe(false);
    expect(kindDef.match(matching, ['k-sec'] as unknown as string)).toBe(true);

    expect(objAncestorDef.match(matching, 'n-obj-1')).toBe(true);
    expect(objAncestorDef.match(matching, 'n-obj-2')).toBe(false);
    expect(objAncestorDef.match(withoutAncestors, 'n-obj-1')).toBe(false);
    expect(objAncestorDef.match(withoutAncestors, null as unknown as string)).toBe(true);
  });

  it('collectAncestorRowNames объединяет имена из structureNodes и items.ancestors без перезаписи', () => {
    const structureNodes = [
      { id: 'n-1', name: 'Корпус из дерева' },
      { id: 'n-2', name: 'Этаж 1' },
    ];
    const items = [
      {
        ancestors: {
          k1: { id: 'n-1', name: 'Устаревшее имя' },
          k2: { id: 'n-3', name: 'Дополнительный предок' },
        },
      },
      { ancestors: undefined },
    ];

    const names = collectAncestorRowNames(structureNodes, items);
    expect(names.get('n-1')).toBe('Корпус из дерева');
    expect(names.get('n-2')).toBe('Этаж 1');
    expect(names.get('n-3')).toBe('Дополнительный предок');
    expect(names.size).toBe(3);

    expect(collectAncestorRowNames(undefined, []).size).toBe(0);
  });

  it('collectTaskFolderRowNames собирает имена папок для группировки задач по folder', () => {
    const names = collectTaskFolderRowNames([
      { id: 'n-1', name: 'АР1', displayTitle: 'АР1 · Изм. 1' },
      { id: 'n-2', name: 'КЖ1', displayTitle: null },
    ]);
    expect(names.get('n-1')).toBe('АР1 · Изм. 1');
    expect(names.get('n-2')).toBe('КЖ1');
    expect(names.size).toBe(2);
    expect(collectTaskFolderRowNames(undefined).size).toBe(0);
  });
});
