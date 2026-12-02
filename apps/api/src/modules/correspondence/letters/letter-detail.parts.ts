import type { LetterAttachment, LetterBody, LetterMailInfo, UserRef } from '@nodus/contracts';

import type { LetterDetailRow } from './letter-row.js';

/**
 * Части DTO карточки письма (#55, #463): конверт, вкладка «Письмо» и люди
 * ролей участников — чистые функции без портов, чтобы маппер оставался в
 * пределах файла (одна ответственность «сборка DTO», лимит 300 строк).
 */

/** Конверт в DTO (#56): null — бумажное письмо, внесённое вручную. */
export function mailInfoOf(row: LetterDetailRow): LetterMailInfo | null {
  if (!row.mailFromAddress && !row.mailMessageId) return null;
  return {
    fromAddress: row.mailFromAddress ?? '',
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
