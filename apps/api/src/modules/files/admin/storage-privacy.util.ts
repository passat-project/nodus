import { Permission, type AuthUser } from '@nodus/contracts';

import type {
  StorageFileUsageRecord,
  StoragePrivacyDomain,
} from '../../../core/ports/storage-usage.port.js';
import { Prisma } from '../../../generated/prisma/client.js';

/**
 * Профиль видимости доменов приватности для администратора «Хранилища» (#1709):
 * - `letter_confidential` открывается только при `Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL`;
 * - `secret_project` открывается только при `Permission.PROJECT_VIEW_SECRET`;
 * - `private_task`, `personal_report` и `restricted_kb` скрыты по умолчанию для всех админов.
 */
export interface StorageVisibilityScope {
  readonly allowedDomains: readonly StoragePrivacyDomain[];
}

/** Вычисляет разрешённые домены приватности для текущего актёра. */
export function storageVisibilityScopeFor(actor: AuthUser): StorageVisibilityScope {
  const allowed: StoragePrivacyDomain[] = [];
  if (actor.permissions.includes(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL)) {
    allowed.push('letter_confidential');
  }
  if (actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
    allowed.push('secret_project');
  }
  return { allowedDomains: allowed };
}

/** Обратная совместимость для внутренних вызовов/тестов: булев флаг → профиль видимости. */
export function normalizeStorageScope(
  scopeOrFlag: StorageVisibilityScope | boolean,
): StorageVisibilityScope {
  if (typeof scopeOrFlag !== 'boolean') return scopeOrFlag;
  return scopeOrFlag
    ? { allowedDomains: ['letter_confidential', 'secret_project'] }
    : { allowedDomains: [] };
}

/**
 * Возвращает `true`, если запись использования скрыта от данного профиля видимости (fail-closed):
 * - запись без `confidential` и без доменов всегда видима;
 * - запись с `confidential: true` без заполненных `privacyDomains` скрыта (fail-closed);
 * - запись с доменами скрыта, если хотя бы один домен не входит в `scope.allowedDomains`.
 */
export function isUsageHiddenFromScope(
  rec: Pick<StorageFileUsageRecord, 'confidential' | 'privacyDomains'> | undefined,
  scope: StorageVisibilityScope,
): boolean {
  if (!rec) return false;
  const domains = rec.privacyDomains ?? [];
  if (!rec.confidential && domains.length === 0) return false;
  if (domains.length === 0) return true;
  return domains.some((d) => !scope.allowedDomains.includes(d));
}

/**
 * Fail-closed SQL-условие видимости строки `file_usage_index` с указанным алиасом (#1709).
 * Записи `private_task`, `personal_report`, `restricted_kb` и старые `confidential=true`
 * с пустым `privacy_domains` никогда не проходят фильтр.
 */
export function sqlUsageVisible(
  alias: 'fui' | 'fui_v',
  scopeOrFlag: StorageVisibilityScope | boolean,
): Prisma.Sql {
  const scope = normalizeStorageScope(scopeOrFlag);
  const colConf = alias === 'fui' ? Prisma.sql`fui.confidential` : Prisma.sql`fui_v.confidential`;
  const colDomains =
    alias === 'fui' ? Prisma.sql`fui.privacy_domains` : Prisma.sql`fui_v.privacy_domains`;
  if (scope.allowedDomains.length === 0) {
    return Prisma.sql`NOT ${colConf}`;
  }
  const allowed = [...scope.allowedDomains];
  return Prisma.sql`(NOT ${colConf} OR (cardinality(${colDomains}) > 0 AND ${colDomains} <@ ${allowed}::text[]))`;
}
