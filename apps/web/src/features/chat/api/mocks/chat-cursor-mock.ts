/** Курсор ленты мока — тот же вид, что серверный `{s: seq}` (base64 JSON). */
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
