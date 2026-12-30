import { getActiveTabIdForStores } from '../lib/tab-scoped-store.js';
import { BROWSER_TAB_ID } from '../lib/tab-context.js';
import { onTabDispose } from '../lib/tab-dirty-registry.js';
import { registerSessionReset } from '../session-reset.js';

/**
 * Отложенные переходы мессенджер-карточки (вердикт 25.09, #300, #719, #1264, #1992):
 * все буферы скоупируются по `tabId` (в браузере `'browser'`), чтобы переход по пушу
 * или пересылке в одной вкладке не перехватывался мессенджер-карточкой в другой вкладке.
 */

interface StagedThread {
  conversationId: string;
  threadRootId: string | null;
}

export interface MessengerNavigationTarget {
  conversationId: string;
  threadRootId: string | null;
}

/** Отложенный переход в чат конкретной папки проекта (включая пустую ленивую папку, #2068). */
export interface StagedProjectFolder {
  projectId: string;
  nodeId: string;
  /** Якорная беседа проекта (`project_channel`/`project_chat`), открывшая пространство для пустой папки. */
  anchorConversationId: string | null;
}

interface TabMessengerStaging {
  thread: StagedThread | null;
  navigation: MessengerNavigationTarget | null;
  conversations: Set<string>;
  /** Отложенный переход в чат конкретной папки проекта (включая пустую ленивую папку, #2068). */
  projectFolder: StagedProjectFolder | null;
}

const stagingByTab = new Map<string, TabMessengerStaging>();
const listeners = new Set<() => void>();
const navigationListeners = new Set<() => void>();
const conversationListeners = new Set<() => void>();
const projectFolderListenersByTab = new Map<string, Set<() => void>>();
const projectFolderDisposeByTab = new Map<string, () => void>();
const targetOpenListenersByTab = new Map<
  string,
  Set<(target: MessengerNavigationTarget) => void>
>();
const targetOpenDisposeByTab = new Map<string, () => void>();

function resolveTabKey(tabId?: string): string {
  return tabId ?? getActiveTabIdForStores() ?? BROWSER_TAB_ID;
}

function getStaging(tabKey: string): TabMessengerStaging {
  let bucket = stagingByTab.get(tabKey);
  if (!bucket) {
    bucket = { thread: null, navigation: null, conversations: new Set(), projectFolder: null };
    stagingByTab.set(tabKey, bucket);
    if (tabKey !== BROWSER_TAB_ID) {
      onTabDispose(tabKey, () => {
        stagingByTab.delete(tabKey);
      });
    }
  }
  return bucket;
}

registerSessionReset(() => {
  stagingByTab.clear();
  for (const unsub of projectFolderDisposeByTab.values()) unsub();
  projectFolderDisposeByTab.clear();
  projectFolderListenersByTab.clear();
  for (const unsub of targetOpenDisposeByTab.values()) unsub();
  targetOpenDisposeByTab.clear();
  targetOpenListenersByTab.clear();
});

export function stageMessengerThread(
  conversationId: string,
  threadRootId: string | null,
  tabId?: string,
): void {
  getStaging(resolveTabKey(tabId)).thread = { conversationId, threadRootId };
  for (const fn of listeners) fn();
}

/**
 * Тред для беседы, если он пристоен к ней в этой вкладке; забирает порцию одноразово.
 */
export function takeMessengerThread(
  conversationId: string,
  tabId?: string,
): string | null | undefined {
  const bucket = stagingByTab.get(resolveTabKey(tabId));
  if (!bucket?.thread || bucket.thread.conversationId !== conversationId) return undefined;
  const threadRootId = bucket.thread.threadRootId;
  bucket.thread = null;
  return threadRootId;
}

export function subscribeMessengerThread(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Запланировать переключение живой карточки мессенджера на беседу и тред (вкл. `null`). */
export function stageMessengerNavigation(
  conversationId: string,
  threadRootId: string | null,
  tabId?: string,
): void {
  getStaging(resolveTabKey(tabId)).navigation = { conversationId, threadRootId };
  for (const fn of navigationListeners) fn();
}

/** Забрать отложенную навигацию живой карточки мессенджера (одноразово); `null` — цели нет. */
export function takeMessengerNavigation(tabId?: string): MessengerNavigationTarget | null {
  const bucket = stagingByTab.get(resolveTabKey(tabId));
  if (!bucket?.navigation) return null;
  const target = bucket.navigation;
  bucket.navigation = null;
  return target;
}

/** Подписка активной карточки мессенджера на внешнюю смену беседы/треда. */
export function subscribeMessengerNavigation(fn: () => void): () => void {
  navigationListeners.add(fn);
  return () => navigationListeners.delete(fn);
}

export function stageMessengerConversation(conversationId: string, tabId?: string): void {
  getStaging(resolveTabKey(tabId)).conversations.add(conversationId);
  for (const fn of conversationListeners) fn();
}

/** Забрать пристойку беседы (одноразово): true — открытие внешнее. */
export function takeMessengerConversation(conversationId: string, tabId?: string): boolean {
  const bucket = stagingByTab.get(resolveTabKey(tabId));
  return bucket ? bucket.conversations.delete(conversationId) : false;
}

export function subscribeMessengerConversation(fn: () => void): () => void {
  conversationListeners.add(fn);
  return () => conversationListeners.delete(fn);
}

/**
 * Запланировать открытие чата конкретной папки проекта (`project_node`, #2068),
 * в том числе пустой ленивой папки без `conversationId`: видимый `ProjectSpace`
 * текущей вкладки забирает цель и переключается на вкладку «Папки» с выбранным `nodeId`.
 */
export function stageMessengerProjectFolder(
  projectId: string,
  nodeId: string,
  options?: { tabId?: string; anchorConversationId?: string | null },
): void {
  const key = resolveTabKey(options?.tabId);
  getStaging(key).projectFolder = {
    projectId,
    nodeId,
    anchorConversationId: options?.anchorConversationId ?? null,
  };
  const tabListeners = projectFolderListenersByTab.get(key);
  if (!tabListeners) return;
  for (const fn of tabListeners) fn();
}

/** Одноразово забрать отложенный переход в папку проекта в текущей вкладке (#2068). */
export function takeMessengerProjectFolder(
  projectId: string,
  tabId?: string,
): StagedProjectFolder | null {
  const bucket = stagingByTab.get(resolveTabKey(tabId));
  if (!bucket?.projectFolder || bucket.projectFolder.projectId !== projectId) return null;
  const staged = bucket.projectFolder;
  bucket.projectFolder = null;
  return staged;
}

/** Подписка `ProjectSpace` конкретной вкладки на внешнее открытие чата папки проекта (#2068). */
export function subscribeMessengerProjectFolder(fn: () => void, tabId?: string): () => void {
  const key = resolveTabKey(tabId);
  let set = projectFolderListenersByTab.get(key);
  if (!set) {
    set = new Set();
    projectFolderListenersByTab.set(key, set);
    if (key !== BROWSER_TAB_ID && !projectFolderDisposeByTab.has(key)) {
      const unsubDispose = onTabDispose(key, () => {
        projectFolderListenersByTab.delete(key);
        projectFolderDisposeByTab.delete(key);
      });
      projectFolderDisposeByTab.set(key, unsubDispose);
    }
  }
  set.add(fn);
  return () => {
    const current = projectFolderListenersByTab.get(key);
    if (!current) return;
    current.delete(fn);
    if (current.size === 0) {
      projectFolderListenersByTab.delete(key);
      const unsubDispose = projectFolderDisposeByTab.get(key);
      if (unsubDispose) {
        projectFolderDisposeByTab.delete(key);
        unsubDispose();
      }
    }
  };
}

/**
 * Явный сигнал принудительного перехода к целевой беседе в активной вкладке
 * (#2052): нужен, когда URL `/chat/<id>?tab=projects` уже указывает на эту же
 * беседу, но пользователь переключился внутри «Проектов» на другой проект или
 * подвкладку и повторно пересылает сообщение в тот же чат.
 */
export function notifyMessengerTargetOpen(
  conversationId: string,
  threadRootId: string | null,
  tabId?: string,
): void {
  const key = resolveTabKey(tabId);
  const tabListeners = targetOpenListenersByTab.get(key);
  if (!tabListeners) return;
  const target: MessengerNavigationTarget = { conversationId, threadRootId };
  for (const fn of tabListeners) fn(target);
}

/** Подписка активного `MessengerBody` на явный повторный переход к целевой беседе (#2052). */
export function subscribeMessengerTargetOpen(
  fn: (target: MessengerNavigationTarget) => void,
  tabId?: string,
): () => void {
  const key = resolveTabKey(tabId);
  let set = targetOpenListenersByTab.get(key);
  if (!set) {
    set = new Set();
    targetOpenListenersByTab.set(key, set);
    if (key !== BROWSER_TAB_ID && !targetOpenDisposeByTab.has(key)) {
      // Сохраняем отписку от `onTabDispose`, чтобы при повторных `<Activity>` hide/show
      // и смене `dormant` не накапливались мёртвые коллбэки очистки (#2052).
      const unsubDispose = onTabDispose(key, () => {
        targetOpenListenersByTab.delete(key);
        targetOpenDisposeByTab.delete(key);
      });
      targetOpenDisposeByTab.set(key, unsubDispose);
    }
  }
  set.add(fn);
  return () => {
    const current = targetOpenListenersByTab.get(key);
    if (!current) return;
    current.delete(fn);
    if (current.size === 0) {
      targetOpenListenersByTab.delete(key);
      const unsubDispose = targetOpenDisposeByTab.get(key);
      if (unsubDispose) {
        targetOpenDisposeByTab.delete(key);
        unsubDispose();
      }
    }
  };
}

export type MessengerWorkTabId = 'chats' | 'projects';
export type MessengerTabId = MessengerWorkTabId | 'settings';

/** Вкладка мессенджера для внешнего открытия беседы (#456, #1510):
 *  2 рабочих потока — «Чаты» (личные, группы, непроектные каналы) и «Проекты»
 *  (проектные ветки + все задачи/письма, включая виртуальный «Без проекта»). */
export function messengerTabForType(type: string, hasProject = false): MessengerWorkTabId {
  if (type === 'task' || type === 'letter' || type === 'project_chat' || type === 'project_node') {
    return 'projects';
  }
  if (type === 'project_channel' && hasProject) return 'projects';
  return 'chats';
}

/**
 * Адрес беседы со вкладкой по её типу (#1062, #456, #1510): внешние входы несут
 * `?tab=projects` для проектных веток, задач и писем.
 */
export function chatConversationUrl(
  conversationId: string,
  options: { type?: string | null; threadRootId?: string | null; hasProject?: boolean } = {},
): string {
  const params = new URLSearchParams();
  if (options.type) {
    const tab = messengerTabForType(options.type, options.hasProject);
    if (tab !== 'chats') params.set('tab', tab);
  }
  if (options.threadRootId) params.set('thread', options.threadRootId);
  const query = params.toString();
  return `/chat/${conversationId}${query ? `?${query}` : ''}`;
}

/**
 * Адрес сообщения в чате (#863): беседа + вкладка по типу + тред и `?message=`
 * — страница чата по нему прыгает к сообщению и подсвечивает его.
 */
export function chatMessageUrl(
  conversationId: string,
  messageId: string,
  options: { type?: string | null; threadRootId?: string | null; hasProject?: boolean } = {},
): string {
  const base = chatConversationUrl(conversationId, options);
  return `${base}${base.includes('?') ? '&' : '?'}message=${messageId}`;
}

/** Search-параметры вкладки для навигации к беседе по её типу (#1062, #456, #1510). */
export function messengerTabSearch(
  type: string | null | undefined,
  hasProject = false,
): { tab?: MessengerWorkTabId } {
  if (!type) return {};
  const tab = messengerTabForType(type, hasProject);
  return tab === 'chats' ? {} : { tab };
}

/**
 * Вкладка страницы `/chat` (#1062, #456, #1510): явный `?tab=` главнее
 * (устаревшие `?tab=tasks` и `?tab=letters` мягко приводятся к `projects`),
 * без него — по типу уже разрешённой беседы, до разрешения — «Чаты».
 */
export function resolveChatTab(
  searchTab: string | undefined,
  conversationType: string | null | undefined,
  hasProject = false,
): MessengerTabId {
  if (searchTab === 'chats' || searchTab === 'projects' || searchTab === 'settings') {
    return searchTab;
  }
  if (searchTab === 'tasks' || searchTab === 'letters') {
    return 'projects';
  }
  return conversationType ? messengerTabForType(conversationType, hasProject) : 'chats';
}
