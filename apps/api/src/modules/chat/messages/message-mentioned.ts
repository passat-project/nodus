import type { MessageRow } from './message-row.js';

/** userId упоминаний из JSONB-колонки (снапшот отправки, #100). */
export function readMentionedUserIds(row: MessageRow): string[] {
  const raw = (row.mentionedUserIds ?? null) as string[] | null;
  return Array.isArray(raw) ? raw : [];
}

/** Накопительное множество упомянутых за историю сообщения (#239). */
export function readEverMentionedUserIds(row: MessageRow): string[] {
  const raw = (row.everMentionedUserIds ?? null) as string[] | null;
  return Array.isArray(raw) ? raw : [];
}
