import { normalizeTypeConfig, type AuthUser, type PinnedCardTab } from '@nodus/contracts';

import { filterVisibleDefaultTabs } from '../../../core/lists/card-default-tabs.helper.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { SavedViewReader } from '../../views/ports/saved-view-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';

/** Зависимости серверного резолва закреплённых вкладок карточки письма (#637). */
export interface LetterDefaultTabsDeps {
  catalog?: ProcessCatalogReader;
  registries?: RegistryReader;
  savedViews?: SavedViewReader;
}

/**
 * Возвращает видимые смотрящему закреплённые вкладки карточки письма (#637):
 * - читает `defaultTabs` из конфига типа письма;
 * - отсекает рамку «Этот проект», если письмо не привязано к проекту;
 * - проверяет права доступа к реестрам и сохранённым спискам ДО отправки DTO.
 */
export async function resolveLetterDefaultTabs(
  letter: { typeId: string; projectId: string | null },
  user: AuthUser,
  deps: LetterDefaultTabsDeps,
): Promise<PinnedCardTab[]> {
  if (!deps.catalog) return [];
  const type = await deps.catalog.typeById(letter.typeId);
  const rawTabs = normalizeTypeConfig(type?.config).defaultTabs;
  if (rawTabs.length === 0) return [];
  return filterVisibleDefaultTabs(rawTabs, 'letter', user, {
    context: {
      hasProject: Boolean(letter.projectId),
      hasFolder: false,
    },
    canViewRegistry: deps.registries
      ? (registryId, actor) => deps.registries!.canViewRegistry(registryId, actor)
      : undefined,
    canViewSavedView: deps.savedViews
      ? (viewId, actor) => deps.savedViews!.canView(viewId, actor)
      : undefined,
  });
}
