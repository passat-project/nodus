import { createHash } from 'node:crypto';

/**
 * Детерминированный uuid (RFC 4122 v5) для системного каталога «Процессов»
 * (#463): id правила (#448), шаблона задачи (#436) и новой кнопки вычисляется
 * из КОДОВ каталога, а не выдаётся базой. Зачем: ссылки по кодам
 * (`@template:…`, `@transition:…`) резолвятся до записи строки, а повторный
 * засев находит ту же запись по id — «засев один раз» остаётся идемпотентным
 * без колонки кода там, где её нет (`task_templates`, `workflows.rules`).
 *
 * Пространство имён фиксировано: его смена выдаст всем правилам и шаблонам
 * новые id (старые останутся сиротами), поэтому меняется только вместе с
 * миграцией данных.
 */
const CATALOG_NAMESPACE = '6f1c4a2e-0b7d-5e39-9c41-2d8a7b6e5f03';

/** `catalogUuid('letter.incoming', 'rule', 'resolved')` — стабильный id. */
export function catalogUuid(...parts: string[]): string {
  const digest = createHash('sha1')
    .update(Buffer.from(CATALOG_NAMESPACE.replace(/-/g, ''), 'hex'))
    .update(parts.join(':'), 'utf8')
    .digest();
  const bytes = Uint8Array.from(digest.subarray(0, 16));
  // Версия 5 (SHA-1) и вариант RFC 4122 — иначе это не валидный uuid.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Buffer.from(bytes).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
