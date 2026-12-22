import type { FormulaHostState } from '../../custom-fields/ports/formula-cells.port.js';
import type { ProjectRefRow } from '../projects.repository.js';
import type { NumberNodeContext, NumberProjectContext } from './project-reader.port.js';

/**
 * Чистые хелперы маппинга строк проектов и узлов для `ProjectReaderProvider`.
 */

/** Значения строки ссылки с наложением формульного состояния (#657). */
export function effectiveValues(
  row: ProjectRefRow,
  state: FormulaHostState | undefined,
): Record<string, unknown> {
  const raw =
    row.values !== null && typeof row.values === 'object'
      ? (row.values as Record<string, unknown>)
      : {};
  return { ...raw, ...((state?.values ?? {}) as Record<string, unknown>) };
}

/** Собирает контекст проекта для движка нумерации и формул. */
export function toProjectContext(row: {
  id: string;
  name: string;
  typeId: string;
  portfolioId: string | null;
  customFields: unknown;
  createdAt: Date;
}): NumberProjectContext {
  return {
    id: row.id,
    name: row.name,
    typeId: row.typeId,
    portfolioId: row.portfolioId,
    values: asValues(row.customFields),
    createdAt: row.createdAt,
  };
}

/** Собирает контекст узла дерева проекта для движка нумерации и формул. */
export function toNodeContext(row: {
  id: string;
  projectId: string;
  parentId: string | null;
  kindId: string;
  name: string;
  customFields: unknown;
  createdAt: Date;
}): NumberNodeContext {
  return {
    id: row.id,
    projectId: row.projectId,
    parentId: row.parentId,
    kindId: row.kindId,
    name: row.name,
    values: asValues(row.customFields),
    createdAt: row.createdAt,
  };
}

/** Дедуплицирует узлы по `id` с сохранением порядка. */
export function uniqueNodes<T extends { id: string }>(nodes: readonly T[]): T[] {
  return [...new Map(nodes.map((node) => [node.id, node])).values()];
}

/** Нормализует сырое JSONB-поле `customFields` к словарю. */
export function asValues(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}
