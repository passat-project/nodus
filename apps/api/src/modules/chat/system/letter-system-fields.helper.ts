import type { ModuleRef } from '@nestjs/core';
import { ui, type LetterUpdatedPayload, type SystemFieldChangeItem } from '@nodus/contracts';

import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  buildLetterCustomFieldItem,
  formatSystemIsoDate,
  truncateInline,
} from './system-field-labels.helper.js';

/** Карта стандартных полей `correspondence.letter_updated` → человекочитаемый ключ. */
const LETTER_FIELD_MAP: Record<string, keyof typeof ui.chat.systemMessage.fieldLabels> = {
  subject: 'subject',
  counterpartyId: 'counterparty',
  signerId: 'signer',
  addresseeId: 'addressee',
  executorId: 'executor',
  resolverId: 'resolver',
  responseDeadline: 'responseDeadline',
  projectId: 'project',
  confidential: 'confidential',
  theirNumber: 'theirNumber',
  theirDate: 'theirDate',
  resolution: 'resolution',
};

/** Форматирует одно стандартное изменение поля письма для системной строки. */
function formatStandardLetterChange(
  field: string,
  label: string,
  fromRaw: unknown,
  toRaw: unknown,
): SystemFieldChangeItem {
  if (field === 'subject' || field === 'theirNumber') {
    const from =
      typeof fromRaw === 'string' && fromRaw.trim() ? truncateInline(fromRaw, 60) : undefined;
    const to =
      typeof toRaw === 'string' && toRaw.trim()
        ? truncateInline(toRaw, 60)
        : toRaw === null
          ? null
          : undefined;
    return {
      label,
      ...(from ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      source: 'field',
    };
  }
  if (field === 'responseDeadline' || field === 'theirDate') {
    const withTime = field === 'responseDeadline';
    const from = typeof fromRaw === 'string' ? formatSystemIsoDate(fromRaw, withTime) : null;
    const to = typeof toRaw === 'string' ? formatSystemIsoDate(toRaw, withTime) : null;
    return {
      label,
      ...(from ? { from } : {}),
      ...(to ? { to } : toRaw === null ? { to: null } : {}),
      source: 'field',
    };
  }
  if (field === 'confidential' && typeof toRaw === 'boolean') {
    return {
      label,
      ...(typeof fromRaw === 'boolean' ? { from: fromRaw ? 'Да' : 'Нет' } : {}),
      to: toRaw ? 'Да' : 'Нет',
      source: 'field',
    };
  }
  return { label, ...(toRaw === null ? { to: null } : {}), source: 'field' };
}

/** Преобразует `changes` из `correspondence.letter_updated` в список `SystemFieldChangeItem`. */
export async function buildLetterUpdatedFieldItems(
  changes: LetterUpdatedPayload['changes'],
  deps: { moduleRef?: ModuleRef; registry?: CustomFieldRegistry },
): Promise<SystemFieldChangeItem[]> {
  const labels = ui.chat.systemMessage.fieldLabels;
  const items: SystemFieldChangeItem[] = [];
  for (const change of changes) {
    if (change.field.startsWith('cf.')) {
      items.push(
        await buildLetterCustomFieldItem(change.field.slice(3), change.from, change.to, deps),
      );
      continue;
    }
    const key = LETTER_FIELD_MAP[change.field];
    if (!key) continue;
    items.push(formatStandardLetterChange(change.field, labels[key], change.from, change.to));
  }
  return items;
}
