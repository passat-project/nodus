import { createElement } from 'react';
import { BarChart3, BookMarked, Link2, MessagesSquare, Table2 } from 'lucide-react';
import {
  isCardTabAllowedForHost,
  personalTabId,
  pinnedTabId,
  type CardTabHostKind,
  type CardTabRelationKind,
  type CardTabScope,
  type CardTabSource,
  type PinnedCardTab,
  type RegistryRowScopeKind,
} from '@nodus/contracts';

import { reportsAvailable } from '../api/reports-available.js';
import type { CardTabDef } from '../ui/entity-card/card-tab-strip.js';

/** Контекст карточки-хоста для вычисления рамок и контекста вкладок (#637). */
export interface CardTabHostContext {
  hostKind: CardTabHostKind;
  recordId: string;
  projectId?: string | null;
  nodeId?: string | null;
}

/** Видимая связанная задача для вкладок «Чат связанной задачи» и «Связанные записи». */
export interface CardTabRelatedTask {
  id: string;
  number: number;
  title: string;
  relationKind: CardTabRelationKind;
  direction: 'outgoing' | 'incoming';
}

/** Разрешённая вкладка-источник, готовая к показу в полосе `CardTabAreas`. */
export interface ResolvedSourceTab {
  runtimeId: string;
  tab: PinnedCardTab;
  origin: 'pinned' | 'personal';
}

/** Виды источников, допустимые в указанном виде карточки (#637, #1466). */
export function allowedSourcesFor(hostKind: CardTabHostKind): readonly CardTabSource['kind'][] {
  if (hostKind === 'project') {
    return reportsAvailable() ? ['registry', 'saved_view', 'report'] : ['registry', 'saved_view'];
  }
  if (hostKind === 'letter') return ['registry', 'saved_view', 'related_records'];
  return ['registry', 'saved_view', 'related_chat', 'related_records'];
}

/** Допустимые рамки места для пары `(hostKind, sourceKind)`. */
export function allowedScopesFor(
  hostKind: CardTabHostKind,
  sourceKind: 'registry' | 'saved_view',
): readonly CardTabScope[] {
  if (hostKind === 'project') return ['project'];
  if (hostKind === 'letter') return sourceKind === 'registry' ? ['record', 'project'] : ['project'];
  return sourceKind === 'registry' ? ['record', 'folder', 'project'] : ['folder', 'project'];
}

/** Проверяет, доступна ли рамка в контексте конкретной записи (без проекта/папки — нет). */
export function isScopeAvailableInContext(scope: CardTabScope, host: CardTabHostContext): boolean {
  if (host.hostKind === 'project') return scope === 'project';
  if (scope === 'project') return Boolean(host.projectId);
  if (scope === 'folder') return Boolean(host.nodeId);
  return true;
}

/** Преобразует рамку вкладки карточки в серверный `RegistryRowScopeKind` + `scopeId`. */
export function resolveRegistryScope(
  host: CardTabHostContext,
  scope: CardTabScope,
): { kind: RegistryRowScopeKind; id: string } | null {
  if (host.hostKind === 'project') return { kind: 'project', id: host.recordId };
  if (scope === 'project') return host.projectId ? { kind: 'project', id: host.projectId } : null;
  if (scope === 'folder') return host.nodeId ? { kind: 'node', id: host.nodeId } : null;
  return { kind: host.hostKind === 'letter' ? 'letter' : 'task', id: host.recordId };
}

/** Контекст по умолчанию для новой строки реестра, создаваемой прямо из вкладки карточки. */
export function resolveRegistryDefaultContext(
  host: CardTabHostContext,
  scope: CardTabScope,
): {
  projectId?: string | null;
  nodeId?: string | null;
  taskId?: string | null;
  letterId?: string | null;
} {
  if (host.hostKind === 'project') return { projectId: host.recordId };
  if (scope === 'project') return { projectId: host.projectId ?? null };
  if (scope === 'folder') {
    return { projectId: host.projectId ?? null, nodeId: host.nodeId ?? null };
  }
  return host.hostKind === 'letter'
    ? { projectId: host.projectId ?? null, letterId: host.recordId }
    : { projectId: host.projectId ?? null, nodeId: host.nodeId ?? null, taskId: host.recordId };
}

/** Параметры фильтрации видимых вкладок-источников на клиенте. */
export interface ResolveVisibleSourceTabsInput {
  host: CardTabHostContext;
  /** Закреплённые типом вкладки (уже отфильтрованы сервером по правам). */
  defaultTabs?: readonly PinnedCardTab[];
  /** Личные вкладки пользователя, добавленные через «+». */
  customTabs?: readonly PinnedCardTab[];
  /** Множество id доступных реестров (`undefined`, пока каталог грузится). */
  availableRegistryIds?: ReadonlySet<string>;
  /** Множество id доступных сохранённых списков (`undefined`, пока каталог грузится). */
  availableSavedViewIds?: ReadonlySet<string>;
  /** Множество id доступных отчётов для этого проекта (`undefined`, пока каталог грузится, W16-10). */
  availableReportIds?: ReadonlySet<string>;
  /** Видимые связанные задачи текущей задачи (для `related_chat`). */
  relatedTasks?: readonly CardTabRelatedTask[];
}

/**
 * Собирает единый список видимых вкладок-источников карточки (#637):
 * - закреплённые типом (`pinned:*`) всегда идут первыми;
 * - личные (`personal:*`) — после;
 * - удалённые/недоступные источники и недоступные для записи рамки исчезают без ошибки.
 */
export function resolveVisibleSourceTabs(
  input: ResolveVisibleSourceTabsInput,
): ResolvedSourceTab[] {
  const {
    host,
    defaultTabs = [],
    customTabs = [],
    availableRegistryIds,
    availableSavedViewIds,
    availableReportIds,
    relatedTasks,
  } = input;

  const isSourceVisible = (source: CardTabSource, origin: 'pinned' | 'personal'): boolean => {
    if (!isCardTabAllowedForHost(source, host.hostKind)) return false;
    if (source.kind === 'registry') {
      if (!isScopeAvailableInContext(source.scope, host)) return false;
      if (availableRegistryIds && !availableRegistryIds.has(source.registryId)) return false;
      return true;
    }
    if (source.kind === 'saved_view') {
      if (!isScopeAvailableInContext(source.scope, host)) return false;
      // Для личной вкладки сверяем наличие списка в каталоге, чтобы удалённый список исчезал.
      if (
        origin === 'personal' &&
        availableSavedViewIds &&
        !availableSavedViewIds.has(source.viewId)
      ) {
        return false;
      }
      return true;
    }
    if (source.kind === 'report') {
      if (!reportsAvailable() || host.hostKind !== 'project') return false;
      // Отсекаем удалённые, недоступные и чужие проектные отчёты других проектов (W16-10).
      if (availableReportIds && !availableReportIds.has(source.reportId)) return false;
      return true;
    }
    if (source.kind === 'related_chat') {
      if (relatedTasks === undefined) return origin === 'pinned';
      return relatedTasks.some((item) => item.relationKind === source.relationKind);
    }
    return true;
  };

  const resolved: ResolvedSourceTab[] = [];
  for (const tab of defaultTabs) {
    if (isSourceVisible(tab.source, 'pinned')) {
      resolved.push({ runtimeId: pinnedTabId(tab.id), tab, origin: 'pinned' });
    }
  }
  for (const tab of customTabs) {
    if (isSourceVisible(tab.source, 'personal')) {
      resolved.push({ runtimeId: personalTabId(tab.id), tab, origin: 'personal' });
    }
  }
  return resolved;
}

/** Возвращает иконку источника вкладки в каноническом калибре полосы `size-3.5`. */
export function sourceTabIcon(kind: CardTabSource['kind']) {
  const props = {
    className: 'size-3.5 shrink-0 opacity-80',
    strokeWidth: 1.75,
    'aria-hidden': true,
  };
  if (kind === 'registry') return createElement(Table2, props);
  if (kind === 'saved_view') return createElement(BookMarked, props);
  if (kind === 'report') return createElement(BarChart3, props);
  if (kind === 'related_chat') return createElement(MessagesSquare, props);
  return createElement(Link2, props);
}

/** Преобразует разрешённые вкладки-источники в определения для `CardTabAreas`. */
export function buildSourceTabDefs(tabs: readonly ResolvedSourceTab[]): CardTabDef[] {
  return tabs.map(({ runtimeId, tab, origin }) => ({
    id: runtimeId,
    label: tab.title,
    icon: sourceTabIcon(tab.source.kind),
    title: tab.title,
    closable: origin === 'personal',
  }));
}
