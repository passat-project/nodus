/**
 * Курсор ленты мока — тот же вид, что серверный `{s: seq}` (base64 JSON).
 * Вынесено из `chat-handlers.ts` под жёсткий лимит I5 (#785): файл перешёл
 * 500 непустых строк после #1180, поведение не меняется.
 */
export function encodeSeqCursor(seq: number): string {
  return btoa(JSON.stringify({ s: seq }));
}

export function decodeSeqCursor(raw: string | null): number | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(atob(raw)) as { s?: unknown };
    return typeof parsed.s === 'number' ? parsed.s : null;
  } catch {
    return null;
  }
}
