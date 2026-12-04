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
    typeId: String(row.typeId),
    projectId: row.projectId === null ? null : String(row.projectId),
    nodeId: row.nodeId === null ? null : String(row.nodeId),
    customFields: row.customFields,
    decidedBy: row.decidedBy === null ? null : String(row.decidedBy),
    decidedAt: row.decidedAt instanceof Date ? row.decidedAt : null,
  };
}
