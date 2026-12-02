import { createHash } from 'node:crypto';
import {
  extractPlainTextFromMarkdown,
  KB_LIMITS,
  slugifyKbText,
  type KbPageBreadcrumb,
  type KbPageKind,
} from '@nodus/contracts';

/**
 * Утилиты работы с контентом, слагами и сниппетами модуля «База знаний» (#1208).
 */

/** Вычисляет детерминированный SHA-256 от заголовка и Markdown-тела статьи (задел RAG #1209). */
export function computeKbContentSha(title: string, contentMarkdown: string): string {
  return createHash('sha256').update(`${title}\n${contentMarkdown}`, 'utf8').digest('hex');
}

/**
 * Формирует базовый URL-слаг базы знаний с ограничением длины из `KB_LIMITS.spaceSlugMax`.
 * Для проектных баз использует префикс `project-<8 символов id>`.
 */
export function buildBaseSpaceSlug(
  kind: 'corporate' | 'project',
  name: string,
  projectId?: string,
): string {
  if (kind === 'project' && projectId) {
    return `project-${projectId.slice(0, 8).toLowerCase()}`;
  }
  const raw = slugifyKbText(name);
  const clipped = raw.slice(0, KB_LIMITS.spaceSlugMax - 6).replace(/-+$/g, '');
  return clipped.length > 0 ? clipped : 'space';
}

/** Добавляет числовой суффикс коллизии к базовому слагу с соблюдением лимита длины. */
export function withSlugSuffix(baseSlug: string, attempt: number): string {
  if (attempt <= 1) return baseSlug.slice(0, KB_LIMITS.spaceSlugMax);
  const suffix = `-${attempt}`;
  const head = baseSlug.slice(0, KB_LIMITS.spaceSlugMax - suffix.length).replace(/-+$/g, '');
  return `${head}${suffix}`;
}

/** Минимальный узел дерева для построения хлебных крошек и пути статьи. */
export interface KbPathNode {
  id: string;
  parentId: string | null;
  kind: string;
  title: string;
}

/**
 * Строит цепочку хлебных крошек от корня базы знаний до указанного узла (без него самого).
 * Защищён от циклов множеством посещённых идентификаторов.
 */
export function buildBreadcrumbsForNode(
  nodeId: string,
  byId: ReadonlyMap<string, KbPathNode>,
): KbPageBreadcrumb[] {
  const result: KbPageBreadcrumb[] = [];
  const visited = new Set<string>([nodeId]);
  let current = byId.get(nodeId);
  while (current?.parentId) {
    if (visited.has(current.parentId)) break;
    visited.add(current.parentId);
    const parent = byId.get(current.parentId);
    if (!parent) break;
    result.push({
      id: parent.id,
      kind: parent.kind as KbPageKind,
      title: parent.title,
    });
    current = parent;
  }
  return result.reverse();
}

/** Собирает текстовую строку пути до статьи (`Папка / Подпапка`) из хлебных крошек. */
export function formatPathLabel(breadcrumbs: readonly KbPageBreadcrumb[]): string {
  return breadcrumbs.map((crumb) => crumb.title).join(' / ');
}

/**
 * Вырезает компактный фрагмент текста вокруг первого вхождения поискового запроса `query`
 * из очищенного от Markdown тела статьи.
 */
export function buildKbSearchSnippet(contentMarkdown: string, query: string, maxLen = 180): string {
  const plain = extractPlainTextFromMarkdown(contentMarkdown);
  if (!plain) return '';
  const lowerPlain = plain.toLowerCase();
  const lowerQuery = query.trim().toLowerCase();
  const index = lowerQuery ? lowerPlain.indexOf(lowerQuery) : -1;
  if (index < 0) {
    return plain.length <= maxLen ? plain : `${plain.slice(0, maxLen - 1).trimEnd()}…`;
  }
  const half = Math.floor((maxLen - lowerQuery.length) / 2);
  const start = Math.max(0, index - Math.max(24, half));
  const end = Math.min(plain.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < plain.length ? '…' : '';
  return `${prefix}${plain.slice(start, end).trim()}${suffix}`;
}

/**
 * Отсекает невидимые узлы дерева БЗ и их потомков, чтобы не оставалось «осиротевших» веток.
 * Узел виден только если он сам и вся цепочка его предков удовлетворяют `predicate`.
 */
export function filterVisibleKbTree<T extends { id: string; parentId: string | null }>(
  rows: readonly T[],
  predicate: (row: T) => boolean,
): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const cache = new Map<string, boolean>();
  const isVisible = (row: T, depth = 0): boolean => {
    const cached = cache.get(row.id);
    if (cached !== undefined) return cached;
    if (depth > KB_LIMITS.treeMaxDepth + 4 || !predicate(row)) {
      cache.set(row.id, false);
      return false;
    }
    if (!row.parentId) {
      cache.set(row.id, true);
      return true;
    }
    const parent = byId.get(row.parentId);
    const ok = parent ? isVisible(parent, depth + 1) : false;
    cache.set(row.id, ok);
    return ok;
  };
  return rows.filter((row) => isVisible(row));
}
