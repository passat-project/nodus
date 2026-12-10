import { z } from 'zod';
import { projectSchemeDocumentSchema, type ProjectSchemeDocument } from '@nodus/contracts';

import { getCurrentUserId } from '../../../../shared/lib/current-user-id.js';

/**
 * Хранилище неопубликованного черновика схемы типа проекта в `localStorage`
 * (зеркало `route-draft-storage.ts`, AUD-005):
 * - ключ привязан к `(userId, typeId)`, чтобы черновики разных пользователей не пересекались;
 * - zod-валидация на границе чтения защищает от битого или устаревшего JSON;
 * - гейт `baseStructureKey` отбрасывает черновик, если структура схемы на сервере уже изменилась.
 */

const schemeDraftEnvelopeSchema = z.object({
  scheme: projectSchemeDocumentSchema,
  baseStructureKey: z.string().min(1),
  savedAt: z.string(),
});

/** Формирует ключ `localStorage` черновика схемы типа проекта для текущего пользователя. */
export function schemeDraftKey(typeId: string): string {
  return `nodus-project-scheme-draft-v1:${getCurrentUserId() ?? 'anonymous'}:${typeId}`;
}

/** Читает актуальный черновик схемы типа проекта, если серверная структура не ушла вперёд. */
export function readSchemeDraft(
  typeId: string,
  baseStructureKey: string,
): ProjectSchemeDocument | null {
  try {
    const raw = localStorage.getItem(schemeDraftKey(typeId));
    if (!raw) return null;
    const parsed = schemeDraftEnvelopeSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.baseStructureKey !== baseStructureKey) return null;
    return parsed.data.scheme;
  } catch {
    return null;
  }
}

/** Сохраняет неопубликованный черновик схемы типа проекта в `localStorage`. */
export function persistSchemeDraft(
  typeId: string,
  scheme: ProjectSchemeDocument,
  baseStructureKey: string,
): void {
  try {
    localStorage.setItem(
      schemeDraftKey(typeId),
      JSON.stringify({ scheme, baseStructureKey, savedAt: new Date().toISOString() }),
    );
  } catch {
    // При недоступном localStorage (приватный режим) черновик продолжает жить в памяти.
  }
}

/** Удаляет сохранённый черновик схемы типа проекта (после публикации или нажатия «Сбросить»). */
export function clearSchemeDraft(typeId: string): void {
  try {
    localStorage.removeItem(schemeDraftKey(typeId));
  } catch {
    /* noop */
  }
}
