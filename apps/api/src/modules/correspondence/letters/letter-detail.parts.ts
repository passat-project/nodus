import type {
  CustomFieldRef,
  CustomFieldValues,
  LetterAttachment,
  LetterBody,
  LetterListItem,
  LetterMailInfo,
  LetterRef,
  UserRef,
} from '@nodus/contracts';

import type { FormulaHostState } from '../../custom-fields/ports/formula-cells.port.js';
import { dateOnly, type LetterRefs } from './letter-refs.js';
import type { LetterDetailRow, LetterListRow } from './letter-row.js';

/**
 * Части DTO карточки письма (#55, #463): конверт, вкладка «Письмо» и люди
 * ролей участников — чистые функции без портов, чтобы маппер оставался в
 * пределах файла (одна ответственность «сборка DTO», лимит 300 строк).
 */

/** Конверт входящего письма из почты в DTO (#56, #464): null для ручных писем
 *  и исходящих (у отправленного исходящего есть `mailMessageId`, но нет `mailFromAddress`). */
export function mailInfoOf(row: LetterDetailRow): LetterMailInfo | null {
  if (!row.mailFromAddress) return null;
  return {
    fromAddress: row.mailFromAddress,
    fromName: row.mailFromName,
    messageId: row.mailMessageId,
    parseIssue: row.mailParseIssue,
    storageIncomplete: row.mailStorageIncomplete,
    bodyPdfIssue: row.mailBodyPdfIssue,
  };
}

/** Вкладка «Письмо» (Р8): документ во вьювере, иначе пусто — текст письма
 *  показывается ТОЛЬКО PDF-копией («Основной документ письма» #56, вердикт
 *  владельца 28.10). Главный де-факто — выбор канцелярии (main) или
 *  PDF-копия тела (body_pdf, системный кандидат по умолчанию). */
export function bodyOf(files: readonly LetterAttachment[]): LetterBody {
  const main = files.find((file) => file.role === 'main' || file.role === 'body_pdf');
  if (main) return { kind: 'document', attachmentId: main.id };
  return { kind: 'none' };
}

/** Люди роли участников письма (#463) — ссылки сотрудников карточки. */
export function peopleOfRole(
  users: ReadonlyMap<string, UserRef>,
  participants: readonly { userId: string; role: string }[],
  role: string,
): UserRef[] {
  return participants
    .filter((participant) => participant.role === role)
    .map((participant) => users.get(participant.userId))
    .filter((user): user is UserRef => user !== undefined);
}

/** Сборка элемента списка писем (`LetterListItem`) из строки БД и гидрированных ссылок. */
export function buildLetterListItem(
  row: LetterListRow | LetterDetailRow,
  refs: LetterRefs,
  attachmentCount: number,
  replyTo: LetterRef | null = null,
  viewed: boolean = false,
  attributes?: { refs: readonly CustomFieldRef[]; state?: FormulaHostState },
  extras?: {
    replies?: LetterRef[];
    requiresMyAction?: boolean;
    hasUnreadChat?: boolean;
  },
): LetterListItem {
  const stage = refs.stages.get(row.stageId);
  return {
    id: row.id,
    typeId: row.typeId,
    direction: row.direction as LetterListItem['direction'],
    stage: {
      id: row.stageId,
      name: stage?.name ?? 'Статус',
      order: stage?.sortOrder ?? 0,
      systemState: (stage?.systemState ??
        row.systemState) as LetterListItem['stage']['systemState'],
      color: (stage?.color ?? 'neutral') as LetterListItem['stage']['color'],
      outcome: (stage?.outcome ?? row.stageOutcome ?? null) as LetterListItem['stage']['outcome'],
    },
    regNumber: row.regNumber,
    regDate: dateOnly(row.regDate),
    registeredAt: row.registeredAt?.toISOString() ?? null,
    receivedAt: row.receivedAt.toISOString(),
    source: row.source as LetterListItem['source'],
    mailFromName: row.mailFromName,
    mailFromAddress: row.mailFromAddress,
    subject: row.subject,
    counterparty: row.counterpartyId ? (refs.counterparties.get(row.counterpartyId) ?? null) : null,
    theirNumber: row.theirNumber,
    theirDate: dateOnly(row.theirDate),
    receiptMethod: row.receiptMethodId ? (refs.receipts.get(row.receiptMethodId) ?? null) : null,
    project: row.projectId ? (refs.projects.get(row.projectId) ?? null) : null,
    addressee: row.addresseeId ? (refs.users.get(row.addresseeId) ?? null) : null,
    executor: row.executorId ? (refs.users.get(row.executorId) ?? null) : null,
    resolver: row.resolverId ? (refs.users.get(row.resolverId) ?? null) : null,
    author: row.createdBy ? (refs.users.get(row.createdBy) ?? null) : null,
    signedBy: row.signedById ? (refs.users.get(row.signedById) ?? null) : null,
    signedAt: row.signedAt?.toISOString() ?? null,
    signMethod: (row.signMethod ?? null) as LetterListItem['signMethod'],
    sentAt: row.sentAt?.toISOString() ?? null,
    sendMethod: row.sendMethodId ? (refs.deliveryMethods.get(row.sendMethodId) ?? null) : null,
    replies: extras?.replies ?? [],
    ...(extras?.requiresMyAction !== undefined
      ? { requiresMyAction: extras.requiresMyAction }
      : {}),
    ...(extras?.hasUnreadChat !== undefined ? { hasUnreadChat: extras.hasUnreadChat } : {}),
    assignmentsTotal: row.assignmentsTotal ?? 0,
    assignmentsClosed: row.assignmentsClosed ?? 0,
    spentMinutes: row.assignmentsSpentMinutes ?? 0,
    closedReason: row.closedReason ?? null,
    responseDeadline: dateOnly(row.responseDeadline),
    replyTo,
    attachmentCount,
    viewed,
    confidential: row.confidential,
    ...(attributes
      ? {
          customFields: {
            ...((row.customFields ?? {}) as CustomFieldValues),
            ...(attributes.state?.values ?? {}),
          } as LetterListItem['customFields'],
          customFieldRefs: attributes.refs as LetterListItem['customFieldRefs'],
          ...(attributes.state ? { customFieldFormulas: attributes.state.formulas } : {}),
        }
      : {}),
  };
}
