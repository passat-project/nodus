import { DIRECTORY_BROADCAST_EVENTS } from '@nodus/contracts';

import { positionsKeys } from '../api/positions.js';
import { usersListKey } from '../api/users-list.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const DIRECTORY_BROADCAST_SET = new Set<string>(DIRECTORY_BROADCAST_EVENTS);

/** Общий префикс кэшей управленческого и функционального дерева подразделений. */
const DEPARTMENTS_PREFIX = ['directory', 'departments'] as const;

/**
 * Инвалидация кэша сотрудников, подразделений и должностей по WS-событиям каталога (#1589):
 * список активных сотрудников обновляется при появлении/изменении/увольнении людей,
 * а также при переименовании подразделений и должностей (меняются `departmentName`/`positionName`).
 * Используется ярус `'list'` (600 мс + джиттер 0..800 мс), чтобы широковещательная рассылка
 * в `PRESENCE_ROOM` не вызывала одновременный шторм запросов `/directory/users`.
 */
export function pushDirectoryKeys(batcher: KeyBatcher, type: string): boolean {
  if (!DIRECTORY_BROADCAST_SET.has(type)) return false;
  batcher.push(usersListKey, 'list');
  if (type.startsWith('directory.department.')) {
    batcher.push(DEPARTMENTS_PREFIX, 'list');
  } else if (type.startsWith('directory.position.')) {
    batcher.push(positionsKeys.all, 'list');
  }
  return true;
}
