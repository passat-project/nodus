import { createJSONStorage } from 'zustand/middleware';
import { z } from 'zod';

import { getCurrentUserId } from '../../../shared/lib/current-user-id.js';

/** Базовое имя хранилища вкладок; актуальный ключ привязан к userId (`<name>:<userId>`). */
export const PORTAL_TABS_STORE_NAME = 'nodus-portal-tabs-v1';

/** Флаг подавления записи в localStorage при программном сбросе или смене пользователя. */
let suppressPersist = false;

/** Возвращает scoped-ключ вкладок конкретного пользователя в localStorage. */
export function portalTabsStorageKey(userId: string): string {
  return `${PORTAL_TABS_STORE_NAME}:${userId}`;
}

/** Возвращает хранилище и scoped-ключ текущего пользователя, либо null для анонима. */
function scopedTarget(
  userId: string | null = getCurrentUserId(),
): { storage: Storage; key: string } | null {
  try {
    return typeof localStorage !== 'undefined' && userId
      ? { storage: localStorage, key: portalTabsStorageKey(userId) }
      : null;
  } catch {
    return null;
  }
}

/** Удаляет устаревший общий ключ вкладок без userId, чтобы вкладки не протекали между сотрудниками. */
export function clearLegacyPortalTabsStorage(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(PORTAL_TABS_STORE_NAME);
  } catch {
    // Игнорируем недоступность localStorage.
  }
}

/**
 * Envelope персиста (I7 «zod на границах», канон persist-zod.ts): битая
 * вкладка или activeId вне состава вкладок отбрасывают хранилище целиком —
 * контроллер на старте засеет одну вкладку текущим адресом.
 */
export const portalTabsEnvelopeSchema = z
  .object({
    tabs: z
      .array(
        z.object({
          id: z.string().min(1),
          url: z
            .string()
            .min(1)
            .max(2048)
            .regex(/^\/(?!\/)[^\s\\]*$/),
          pinned: z.boolean().catch(false),
        }),
      )
      .catch([]),
    activeId: z.string().nullable().catch(null),
  })
  .superRefine((value, ctx) => {
    if (value.activeId && !value.tabs.some((t) => t.id === value.activeId)) {
      ctx.addIssue({ code: 'custom', message: 'activeId вне состава вкладок' });
    }
  });

/** Подавляет запись в localStorage на время выполнения синхронного `fn`. */
export function withSuppressedPortalTabsPersist(fn: () => void): void {
  suppressPersist = true;
  try {
    fn();
  } finally {
    suppressPersist = false;
  }
}

/** Per-user JSON storage для zustand/persist: no-op для анонима и при программном сбросе. */
export function createScopedPortalTabsStorage<T>() {
  return createJSONStorage<T>(() => ({
    getItem: () => {
      clearLegacyPortalTabsStorage();
      const target = scopedTarget();
      return target ? target.storage.getItem(target.key) : null;
    },
    setItem: (_name, value) => {
      const target = suppressPersist ? null : scopedTarget();
      target?.storage.setItem(target.key, value);
    },
    removeItem: () => {
      const target = scopedTarget();
      target?.storage.removeItem(target.key);
    },
  }));
}

/** Читает сохранённые вкладки указанного пользователя без побочной записи в хранилище. */
export function readScopedPortalTabs(userId: string | null): {
  tabs: Array<{ id: string; url: string; pinned: boolean }>;
  activeId: string | null;
} {
  clearLegacyPortalTabsStorage();
  const target = scopedTarget(userId);
  if (!target) return { tabs: [], activeId: null };
  try {
    const raw = target.storage.getItem(target.key);
    const parsed = raw ? (JSON.parse(raw) as { state?: unknown }) : null;
    const envelope = parsed ? portalTabsEnvelopeSchema.safeParse(parsed.state) : null;
    return envelope?.success ? envelope.data : { tabs: [], activeId: null };
  } catch {
    return { tabs: [], activeId: null };
  }
}
