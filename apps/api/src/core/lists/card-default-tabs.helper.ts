import {
  ErrorCode,
  isCardTabAllowedForHost,
  type CardTabHostKind,
  type CardTabRelationKind,
  type PinnedCardTab,
} from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';

/** Минимальный срез актора для проверки видимости источников вкладок карточки. */
export interface CardTabsActor {
  id: string;
  permissions: readonly string[];
}

/** Зависимости серверной фильтрации закреплённых вкладок по правам источника (#637). */
export interface CardDefaultTabsFilterDeps {
  /** Наличие контекста рамки у конкретной записи (без проекта/папки рамка недоступна). */
  context?: {
    hasProject?: boolean;
    hasFolder?: boolean;
  };
  /** Проверка права `view` на реестр (fail-closed при отсутствии провайдера). */
  canViewRegistry?: (registryId: string, actor: CardTabsActor) => Promise<boolean>;
  /** Проверка видимости сохранённого списка (fail-closed при отсутствии провайдера). */
  canViewSavedView?: (viewId: string, actor: CardTabsActor) => Promise<boolean>;
  /** Проверка видимости отчёта/шаблона вкладки `kind = 'report'` (fail-closed при отсутствии провайдера, #1466). */
  canViewReport?: (reportId: string, actor: CardTabsActor) => Promise<boolean>;
  /** Есть ли у текущей задачи хотя бы одна видимая связанная задача указанного вида связи. */
  hasVisibleRelatedTask?: (relationKind: CardTabRelationKind) => Promise<boolean>;
}

/**
 * Проверяет совместимость закреплённых вкладок с видом карточки при сохранении типа (#637).
 * Несовместимый источник или рамка (например, `related_chat` у письма/проекта или `folder` у письма)
 * отклоняются ошибкой 422 `VALIDATION_FAILED`.
 */
export function assertDefaultTabsForHost(
  tabs: readonly PinnedCardTab[],
  hostKind: CardTabHostKind,
): void {
  const invalid = tabs.find((tab) => !isCardTabAllowedForHost(tab.source, hostKind));
  if (invalid) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Card tab source or scope is not allowed for this entity kind',
      { tabId: invalid.id, sourceKind: invalid.source.kind, hostKind },
      422,
    );
  }
}

/** Проверяет существование проектных шаблонов отчётов для вкладок `kind = 'report'` (#1466). */
export async function assertPinnedReportTabsExist(
  tabs: readonly PinnedCardTab[],
  existsProjectReport?: (reportId: string) => Promise<boolean>,
): Promise<void> {
  const reportTabs = tabs.filter((t) => t.source.kind === 'report');
  if (reportTabs.length === 0) return;
  if (!existsProjectReport) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Reports module is unavailable for report tab validation',
      undefined,
      422,
    );
  }
  for (const tab of reportTabs) {
    if (tab.source.kind !== 'report') continue;
    if (!(await existsProjectReport(tab.source.reportId))) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Pinned project report template was not found',
        { tabId: tab.id, reportId: tab.source.reportId },
        422,
      );
    }
  }
}

/**
 * Фильтрует закреплённые типом вкладки на сервере по правам и контексту смотрящего (#637):
 * - вкладки на закрытый реестр, недоступный/удалённый список или невидимую связанную задачу
 *   отсекаются ДО отправки DTO карточки (нулевая утечка UUID и названий источников);
 * - порядок вкладок, заданный типом, полностью сохраняется.
 */
export async function filterVisibleDefaultTabs(
  tabs: readonly PinnedCardTab[],
  hostKind: CardTabHostKind,
  actor: CardTabsActor,
  deps: CardDefaultTabsFilterDeps,
): Promise<PinnedCardTab[]> {
  if (tabs.length === 0) return [];
  const registryCache = new Map<string, boolean>();
  const viewCache = new Map<string, boolean>();
  const reportCache = new Map<string, boolean>();
  const relationCache = new Map<CardTabRelationKind, boolean>();
  const visible: PinnedCardTab[] = [];

  for (const tab of tabs) {
    if (!isCardTabAllowedForHost(tab.source, hostKind)) continue;
    const { source } = tab;
    if (source.kind === 'registry' || source.kind === 'saved_view') {
      if (source.scope === 'project' && deps.context?.hasProject === false) continue;
      if (source.scope === 'folder' && deps.context?.hasFolder === false) continue;
    }
    if (source.kind === 'registry') {
      if (!deps.canViewRegistry) continue;
      let ok = registryCache.get(source.registryId);
      if (ok === undefined) {
        ok = await deps.canViewRegistry(source.registryId, actor);
        registryCache.set(source.registryId, ok);
      }
      if (ok) visible.push(tab);
      continue;
    }
    if (source.kind === 'saved_view') {
      if (!deps.canViewSavedView) continue;
      let ok = viewCache.get(source.viewId);
      if (ok === undefined) {
        ok = await deps.canViewSavedView(source.viewId, actor);
        viewCache.set(source.viewId, ok);
      }
      if (ok) visible.push(tab);
      continue;
    }
    if (source.kind === 'report') {
      if (!deps.canViewReport) continue;
      let ok = reportCache.get(source.reportId);
      if (ok === undefined) {
        ok = await deps.canViewReport(source.reportId, actor);
        reportCache.set(source.reportId, ok);
      }
      if (ok) visible.push(tab);
      continue;
    }
    if (source.kind === 'related_chat') {
      if (!deps.hasVisibleRelatedTask) continue;
      let ok = relationCache.get(source.relationKind);
      if (ok === undefined) {
        ok = await deps.hasVisibleRelatedTask(source.relationKind);
        relationCache.set(source.relationKind, ok);
      }
      if (ok) visible.push(tab);
      continue;
    }
    // `related_records` всегда доступен для задачи и письма (сами записи фильтруются их запросом).
    visible.push(tab);
  }
  return visible;
}
