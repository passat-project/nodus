/**
 * Маппер сырых строк SQL-экспорта задач (CSV, #435).
 * Вынесен из `tasks-ext.repository.ts` по правилу I5 (≤ 300 строк).
 */
export interface TaskExportRow {
  id: string;
  number: number;
  title: string;
  stageId: string;
  deadline: Date | null;
  createdAt: Date;
  assigneeId: string;
  creatorId?: string | null;
  systemState?: string | null;
  completedAt?: Date | null;
  typeId: string;
  projectId: string | null;
  nodeId: string | null;
  customFields: unknown;
  decidedBy: string | null;
  decidedAt: Date | null;
}

/** Преобразует сырую запись `$queryRaw` в типизированную строку экспорта задачи. */
export function mapTaskExportRow(row: Record<string, unknown>): TaskExportRow {
  return {
    id: String(row.id),
    number: Number(row.number),
    title: String(row.title),
    stageId: String(row.stageId),
    deadline: row.deadline instanceof Date ? row.deadline : null,
    createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
    assigneeId: String(row.assigneeId),
    creatorId: row.creatorId === null || row.creatorId === undefined ? null : String(row.creatorId),
    systemState:
      row.systemState === null || row.systemState === undefined ? null : String(row.systemState),
    completedAt: row.completedAt instanceof Date ? row.completedAt : null,
    typeId: String(row.typeId),
    projectId: row.projectId === null ? null : String(row.projectId),
    nodeId: row.nodeId === null ? null : String(row.nodeId),
    customFields: row.customFields,
    decidedBy: row.decidedBy === null ? null : String(row.decidedBy),
    decidedAt: row.decidedAt instanceof Date ? row.decidedAt : null,
  };
}

/** Значение колонки сортировки → JSON-совместимое для курсора. */
export function normalizeSortValue(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return Number(value);
  return String(value);
}

/** Нормализует ключ группировки (день компании для моментных полей #1337, ISO-8601 фолбэк для Date). */
export function normalizeGroupKey(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  return value instanceof Date ? value.toISOString() : String(value);
}
