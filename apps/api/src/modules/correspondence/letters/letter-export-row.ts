/** Строка экспорта CSV из `letters` (#435, #465). */
export interface LetterExportRow {
  id: string;
  regNumber: string | null;
  regDate: Date | null;
  subject: string | null;
  counterpartyId: string | null;
  theirDate: Date | null;
  sentAt: Date | null;
  createdAt: Date;
  responseDeadline: Date | null;
  addresseeId: string | null;
  executorId: string | null;
  resolverId: string | null;
  createdBy: string;
  signedById: string | null;
  receiptMethodId: string | null;
  sendMethodId: string | null;
  assignmentsTotal: number;
  assignmentsClosed: number;
  assignmentsSpentMinutes: number;
  closedReason: string | null;
  typeId: string;
  projectId: string | null;
  stageId: string;
  customFields: unknown;
}

/** Приводит произвольное значение SQL-ячейки к строке или null. */
function asStr(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

/** Извлекает объект `Date` из SQL-ячейки или возвращает null. */
function asDate(v: unknown): Date | null {
  return v instanceof Date ? v : null;
}

/** Преобразует сырую SQL-строку выгрузки писем в типизированный `LetterExportRow`. */
export function mapExportRow(row: Record<string, unknown>): LetterExportRow {
  return {
    id: String(row.id),
    regNumber: asStr(row.regNumber),
    regDate: asDate(row.regDate),
    subject: asStr(row.subject),
    counterpartyId: asStr(row.counterpartyId),
    theirDate: asDate(row.theirDate),
    sentAt: asDate(row.sentAt),
    createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
    responseDeadline: asDate(row.responseDeadline),
    addresseeId: asStr(row.addresseeId),
    executorId: asStr(row.executorId),
    resolverId: asStr(row.resolverId),
    createdBy: String(row.createdBy),
    signedById: asStr(row.signedById),
    receiptMethodId: asStr(row.receiptMethodId),
    sendMethodId: asStr(row.sendMethodId),
    assignmentsTotal: Number(row.assignmentsTotal ?? 0),
    assignmentsClosed: Number(row.assignmentsClosed ?? 0),
    assignmentsSpentMinutes: Number(row.assignmentsSpentMinutes ?? 0),
    closedReason: asStr(row.closedReason),
    typeId: String(row.typeId),
    projectId: asStr(row.projectId),
    stageId: String(row.stageId),
    customFields: row.customFields,
  };
}
