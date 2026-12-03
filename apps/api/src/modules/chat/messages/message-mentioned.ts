import type { MessageRow } from './message-row.js';

/** userId упоминаний из JSONB-колонки (снапшот отправки, #100). */
export function readMentionedUserIds(row: MessageRow): string[] {
  const raw = (row.mentionedUserIds ?? null) as string[] | null;
  return Array.isArray(raw) ? raw : [];
}
