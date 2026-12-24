import { extractMarkdownToc, extractPlainTextFromMarkdown } from '@nodus/contracts';

import {
  SEARCH_SOURCE_LIMITS,
  type SearchSourceDocument,
} from '../../core/ports/search-source.port.js';
import { buildBreadcrumbsForNode, formatPathLabel, type KbPathNode } from './kb-content.utils.js';

/** Выборка страницы БЗ для построения строки поисковой проекции (включая вложения `#1250`). */
export const searchPageSelect = {
  id: true,
  spaceId: true,
  kind: true,
  title: true,
  contentMarkdown: true,
  status: true,
  authorId: true,
  createdAt: true,
  updatedAt: true,
  files: { select: { fileId: true } },
  space: {
    select: {
      id: true,
      kind: true,
      projectId: true,
      archivedAt: true,
      updatedAt: true,
    },
  },
} as const;

export type SearchPageRow = {
  id: string;
  spaceId: string;
  kind: string;
  title: string;
  contentMarkdown: string;
  status: string;
  authorId: string;
  createdAt: Date;
  updatedAt: Date;
  files?: readonly { fileId: string }[];
  space: {
    id: string;
    kind: string;
    projectId: string | null;
    archivedAt: Date | null;
    updatedAt?: Date;
  };
};

/** Узел дерева БЗ со статусом и временем обновления для проверки предков и версии в поиске. */
export interface KbSearchTreeNode extends KbPathNode {
  status: string;
  updatedAt?: Date;
}

/**
 * Вычисляет эффективную метку времени статьи БЗ с учётом `space.updatedAt` и предков дерева,
 * чтобы восстановление пространства или публикация родительской папки перевешивали старый tombstone (#1709).
 */
export function effectiveKbUpdatedAt(
  row: SearchPageRow,
  treeById: ReadonlyMap<string, KbSearchTreeNode> | undefined,
): Date {
  let latest = row.updatedAt;
  if (row.space.updatedAt && row.space.updatedAt.getTime() > latest.getTime()) {
    latest = row.space.updatedAt;
  }
  if (!treeById) return latest;
  const visited = new Set<string>([row.id]);
  let current = treeById.get(row.id);
  while (current?.parentId) {
    if (visited.has(current.parentId)) break;
    visited.add(current.parentId);
    const parent = treeById.get(current.parentId);
    if (!parent) break;
    if (parent.updatedAt && parent.updatedAt.getTime() > latest.getTime()) {
      latest = parent.updatedAt;
    }
    current = parent;
  }
  return latest;
}

/**
 * Проверяет, что все предки узла `nodeId` в дереве базы знаний имеют статус `published`.
 * Исключает индексацию статей под черновыми/архивными родителями и утечку их названий в `pathLabel`.
 */
export function hasOnlyPublishedAncestors(
  nodeId: string,
  treeById: ReadonlyMap<string, KbSearchTreeNode> | undefined,
): boolean {
  if (!treeById) return true;
  const visited = new Set<string>([nodeId]);
  let current = treeById.get(nodeId);
  while (current?.parentId) {
    if (visited.has(current.parentId)) return false;
    visited.add(current.parentId);
    const parent = treeById.get(current.parentId);
    if (!parent || parent.status !== 'published') return false;
    current = parent;
  }
  return true;
}

/** Проверяет, относится ли статья к проектной БЗ секретного или недоступного проекта (fail-closed). */
export function isSecretProjectKbRow(
  row: SearchPageRow,
  secretProjectIds: ReadonlySet<string>,
): boolean {
  if (row.space.kind !== 'project' && row.space.projectId === null) return false;
  return row.space.projectId === null || secretProjectIds.has(row.space.projectId);
}

/** Преобразует опубликованную статью БЗ в строку поисковой проекции `SearchSourceRow`. */
export function toKbSearchRow(
  row: SearchPageRow,
  treeById: ReadonlyMap<string, KbSearchTreeNode> | undefined,
  attachmentsMeta: {
    names: ReadonlyMap<string, string>;
    excerpts: ReadonlyMap<string, string>;
    allowedAttachmentIds: ReadonlySet<string>;
  },
  secretProjectIds: ReadonlySet<string>,
): SearchSourceDocument {
  const isSecret = isSecretProjectKbRow(row, secretProjectIds);
  const pathLabel = treeById ? formatPathLabel(buildBreadcrumbsForNode(row.id, treeById)) : '';
  const headings = extractMarkdownToc(row.contentMarkdown)
    .map((item) => item.title)
    .join(' ');
  const rawFileIds = [...new Set((row.files ?? []).map((entry) => entry.fileId))];
  const attachmentFileIds = isSecret
    ? []
    : rawFileIds.filter((id) => attachmentsMeta.allowedAttachmentIds.has(id));
  const fileNames = rawFileIds
    .map((id) => attachmentsMeta.names.get(id))
    .filter((name): name is string => Boolean(name));
  const attachmentTexts = attachmentFileIds
    .map((id) => attachmentsMeta.excerpts.get(id))
    .filter((text): text is string => Boolean(text));
  const safeCut = (value: string, max: number): string => {
    if (value.length <= max) return value;
    const end =
      max > 0 && value.charCodeAt(max - 1) >= 0xd800 && value.charCodeAt(max - 1) <= 0xdbff
        ? max - 1
        : max;
    return value.slice(0, end);
  };
  const plainBody = safeCut(
    [extractPlainTextFromMarkdown(row.contentMarkdown), ...fileNames].filter(Boolean).join('\n'),
    SEARCH_SOURCE_LIMITS.body,
  );
  // OCR-выдержки вложений статьи БЗ идут в `keywords` (вес C), чтобы текст самой статьи (вес B) был выше (#1833).
  const keywords = safeCut(
    [pathLabel, headings, ...attachmentTexts].filter(Boolean).join(' '),
    SEARCH_SOURCE_LIMITS.keywords,
  );

  return {
    type: 'kb_page',
    id: row.id,
    title: safeCut(row.title, SEARCH_SOURCE_LIMITS.title),
    body: plainBody,
    keywords,
    projectId: row.space.projectId,
    spaceId: row.spaceId,
    conversationId: null,
    counterpartyId: null,
    authorId: row.authorId,
    participantIds: [],
    attachmentFileIds,
    linkedFileIds: rawFileIds,
    chunkMarkdown: row.contentMarkdown,
    confidential: isSecret,
    aiExcluded: isSecret,
    registered: true,
    aclKind: 'kb',
    payload: {
      spaceId: row.spaceId,
      spaceKind: row.space.kind,
      projectId: row.space.projectId,
      pathLabel,
    },
    sourceCreatedAt: row.createdAt,
    sourceUpdatedAt: effectiveKbUpdatedAt(row, treeById),
  };
}
