import {
  KB_SYSTEM_GUIDE_SPACE_ID,
  type KbPageDetail,
  type KbSpaceDetail,
  type KbSpaceSummary,
  type KbTreeItem,
} from '@nodus/contracts';

import { demoProjectRows } from './projects.js';
import type { MockKbPageRecord, MockKbSpaceRecord, MockKbStore } from './kb.js';

/**
 * Преобразование записей демо-хранилища модуля «База знаний» в DTO контрактов (#1208).
 * Вынесено из `shared/mocks/data/kb.ts` по правилу I5 (≤ 300 строк).
 */

/** Функция получения ссылки на пользователя из демо-справочника. */
type UserRefResolver = (userId: string | null) => KbSpaceSummary['curator'];

/** Формирует DTO `KbSpaceSummary` из записи хранилища. */
export function mapMockSpaceSummary(
  space: MockKbSpaceRecord,
  access: KbSpaceSummary['access'],
  store: MockKbStore,
  resolveUser: UserRefResolver,
): KbSpaceSummary {
  const project = space.projectId ? demoProjectRows.find((p) => p.id === space.projectId) : null;
  return {
    id: space.id,
    kind: space.kind,
    projectId: space.projectId,
    project: project
      ? { id: project.id, code: project.code ?? null, name: project.name, color: project.color }
      : null,
    name: space.name,
    slug: space.slug,
    description: space.description,
    icon: space.icon,
    tone: space.tone,
    readMode: space.readMode,
    editMode: space.editMode,
    projectEditMode: space.projectEditMode,
    curator: resolveUser(space.curatorId),
    pageCount: store.pages.filter(
      (p) => p.spaceId === space.id && p.kind === 'page' && p.status === 'published',
    ).length,
    isSystem: space.id === KB_SYSTEM_GUIDE_SPACE_ID,
    archivedAt: space.archivedAt,
    updatedAt: space.updatedAt,
    access,
  };
}

/** Формирует DTO `KbSpaceDetail`. */
export function mapMockSpaceDetail(
  space: MockKbSpaceRecord,
  access: KbSpaceSummary['access'],
  store: MockKbStore,
  resolveUser: UserRefResolver,
): KbSpaceDetail {
  return {
    ...mapMockSpaceSummary(space, access, store, resolveUser),
    createdBy: resolveUser(space.createdById),
    createdAt: space.createdAt,
    accessRules: access.canManage && space.kind === 'corporate' ? space.accessRules : [],
  };
}

/** Формирует узел дерева `KbTreeItem`. */
export function mapMockTreeItem(page: MockKbPageRecord): KbTreeItem {
  return {
    id: page.id,
    spaceId: page.spaceId,
    parentId: page.parentId,
    kind: page.kind,
    title: page.title,
    status: page.status,
    sortOrder: page.sortOrder,
    isPinned: page.isPinned,
    curatorId: page.curatorId,
    version: page.version,
    updatedAt: page.updatedAt,
  };
}

/** Формирует подробную карточку `KbPageDetail` с хлебными крошками. */
export function mapMockPageDetail(
  page: MockKbPageRecord,
  space: MockKbSpaceRecord,
  access: KbSpaceSummary['access'],
  store: MockKbStore,
  resolveUser: UserRefResolver,
): KbPageDetail {
  const pageById = new Map(store.pages.map((p) => [p.id, p]));
  const breadcrumbs: KbPageDetail['breadcrumbs'] = [];
  let cur = page.parentId ? pageById.get(page.parentId) : undefined;
  while (cur) {
    breadcrumbs.unshift({ id: cur.id, kind: cur.kind, title: cur.title });
    cur = cur.parentId ? pageById.get(cur.parentId) : undefined;
  }
  return {
    id: page.id,
    spaceId: page.spaceId,
    spaceName: space.name,
    spaceKind: space.kind,
    projectId: space.projectId,
    parentId: page.parentId,
    kind: page.kind,
    title: page.title,
    contentMarkdown: page.contentMarkdown,
    contentSha: '0'.repeat(64),
    status: page.status,
    sortOrder: page.sortOrder,
    isPinned: page.isPinned,
    version: page.version,
    author: resolveUser(page.authorId),
    updatedBy: resolveUser(page.updatedById),
    curator: resolveUser(page.curatorId),
    breadcrumbs,
    attachments: page.attachments,
    publishedAt: page.publishedAt,
    archivedAt: page.archivedAt,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
    access,
  };
}
