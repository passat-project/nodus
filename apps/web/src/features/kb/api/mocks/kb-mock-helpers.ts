import { HttpResponse } from 'msw';
import { Permission, type ErrorCode, type KbSpaceAccessState } from '@nodus/contracts';

import { demoProjectRows } from '../../../../shared/mocks/data/projects.js';
import { getMockKbStore, type MockKbSpaceRecord } from '../../../../shared/mocks/data/kb.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';

/**
 * Общие хелперы MSW-хендлеров модуля «База знаний» (#1208):
 * формирование JSON-ошибки, расчёт прав доступа и проверка циклов в дереве.
 */

/** Создаёт стандартный JSON-ответ ошибки API в формате бэкенда. */
export function kbMockError(
  status: number,
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
) {
  return HttpResponse.json(
    { code, message, ...(details ? { details } : {}), traceId: 'mock' },
    { status },
  );
}

/** Вычисляет эффективные права текущего мок-актёра на базу знаний. */
export function resolveMockKbAccess(space: MockKbSpaceRecord): KbSpaceAccessState {
  const actor = getMockActor();
  const isAdmin = actor.permissions.includes(Permission.KB_MANAGE_ALL);
  if (space.kind === 'project') {
    const proj = demoProjectRows.find((p) => p.id === space.projectId);
    if (proj?.status === 'archived') {
      return {
        canRead: true,
        canEdit: false,
        canManage: false,
        readOnlyReason: 'project_archived',
      };
    }
    return { canRead: true, canEdit: true, canManage: true, readOnlyReason: null };
  }
  const canManage = isAdmin || space.curatorId === actor.id || space.createdById === actor.id;
  if (space.archivedAt) {
    return canManage
      ? { canRead: true, canEdit: false, canManage: true, readOnlyReason: 'space_archived' }
      : { canRead: false, canEdit: false, canManage: false, readOnlyReason: 'no_edit_access' };
  }
  const canEdit = canManage || space.editMode === 'all';
  const canRead = canEdit || space.readMode === 'all';
  return { canRead, canEdit, canManage, readOnlyReason: canEdit ? null : 'no_edit_access' };
}

/** Проверяет, является ли узел `candidateId` потомком `rootId` в демо-дереве БЗ. */
export function isMockKbDescendant(rootId: string, candidateId: string): boolean {
  let cur = getMockKbStore().pages.find((p) => p.id === candidateId);
  const visited = new Set<string>();
  while (cur?.parentId) {
    if (cur.parentId === rootId) return true;
    if (visited.has(cur.parentId)) break;
    visited.add(cur.parentId);
    cur = getMockKbStore().pages.find((p) => p.id === cur!.parentId);
  }
  return false;
}
