import { registerSessionReset } from '../session-reset.js';
import { BROWSER_TAB_ID } from './tab-context.js';
import { onTabDispose } from './tab-dirty-registry.js';
import { getActiveTabIdForStores } from './tab-scoped-store.js';

/** Ссылка на карточку сущности (структурно совместима с CardRef каркаса). */
export interface CardBridgeRef {
  kind: string;
  id: string;
  occurrenceStart?: string;
}

/** Rect источника в координатах вьюпорта — откуда «растёт» карточка
 *  (shared-element, ADR-0009). Структурно совместим с `SourceRect` слайдера:
 *  отдаём DOMRect прямо из `getBoundingClientRect` на клике (#728). */
export interface CardBridgeSourceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Мост к стеку карточек из shared-слоя (порт-адаптер, I13; аудит #45:
 * shared/chat/message-menu импортировал app/shell/use-card-stack — обратная
 * течь слоёв app → features → shared). Shared НЕ знает каркас: порт
 * объявлен здесь, реализацию регистрирует app-shell при старте
 * (registerCardBridge в AppShell). До регистрации — no-op (юнит-тесты
 * shared без каркаса).
 */
let opener: ((ref: CardBridgeRef, sourceRect?: CardBridgeSourceRect) => void) | null = null;

export function registerCardBridge(
  fn: (ref: CardBridgeRef, sourceRect?: CardBridgeSourceRect) => void,
): () => void {
  opener = fn;
  return () => {
    if (opener === fn) opener = null;
  };
}

export function openCardViaBridge(ref: CardBridgeRef, sourceRect?: CardBridgeSourceRect): void {
  opener?.(ref, sourceRect);
}

/** Мост shared→навигация на статью БЗ с опциональным якорем `#headingSlug` (#1209). */
let kbPageOpener: ((pageId: string, headingSlug?: string) => void) | null = null;

export function registerKbPageBridge(
  fn: (pageId: string, headingSlug?: string) => void,
): () => void {
  kbPageOpener = fn;
  return () => {
    if (kbPageOpener === fn) kbPageOpener = null;
  };
}

export function openKbPageViaBridge(pageId: string, headingSlug?: string): void {
  kbPageOpener?.(pageId, headingSlug);
}

/** Мост shared→SPA-навигация на пространство БЗ без перезагрузки страницы (#1543). */
let kbSpaceOpener: ((spaceId: string) => void) | null = null;

/** Регистрирует обработчик перехода в пространство БЗ из корневого каркаса. */
export function registerKbSpaceBridge(fn: (spaceId: string) => void): () => void {
  kbSpaceOpener = fn;
  return () => {
    if (kbSpaceOpener === fn) kbSpaceOpener = null;
  };
}

/** Открывает пространство БЗ через зарегистрированный роутер-мост. */
export function openKbSpaceViaBridge(spaceId: string): void {
  kbSpaceOpener?.(spaceId);
}

/** Цель подмены верхней мессенджер-карточки (вердикт 25.09, п.4): беседа
 *  приёмник пересылки/перехода + его тред. */
export interface MessengerCardTarget {
  conversationId: string;
  threadRootId: string | null;
}

let replaceTopMessenger: ((target: MessengerCardTarget) => boolean) | null = null;

export function registerReplaceTopMessenger(
  fn: (target: MessengerCardTarget) => boolean,
): () => void {
  replaceTopMessenger = fn;
  return () => {
    if (replaceTopMessenger === fn) replaceTopMessenger = null;
  };
}

/**
 * Заменить содержимое ВЕРХНЕЙ карточки, если она мессенджер (без ремаунта
 * панели, без вложенных слайдеров). false — верхняя карточка не мессенджер
 * (или стека нет): вызывающий решает следующий шаг маршрутизации.
 * До регистрации — false (юнит-тесты shared без каркаса).
 */
export function replaceTopMessengerCard(target: MessengerCardTarget): boolean {
  return replaceTopMessenger ? replaceTopMessenger(target) : false;
}

/** Отложенный фокус папки проекта при переходе из гейта или закрытой задачи (#557, #1992).
 *  Ключ скоупирован по `tabId`, чтобы фокус папки не утекал между вкладками десктопа. */
const pendingFolderFocus = new Map<string, string>();
const folderFocusListeners = new Map<string, Set<(nodeId: string) => void>>();
const folderActivationListeners = new Map<string, Set<() => void>>();
const trackedFolderTabs = new Set<string>();

function folderScopeKey(projectId: string, tabId?: string): string {
  const effectiveTab = tabId ?? getActiveTabIdForStores() ?? BROWSER_TAB_ID;
  if (effectiveTab !== BROWSER_TAB_ID && !trackedFolderTabs.has(effectiveTab)) {
    trackedFolderTabs.add(effectiveTab);
    onTabDispose(effectiveTab, () => {
      trackedFolderTabs.delete(effectiveTab);
      const prefix = `${effectiveTab}:`;
      for (const k of [...pendingFolderFocus.keys()]) {
        if (k.startsWith(prefix)) pendingFolderFocus.delete(k);
      }
      for (const k of [...folderFocusListeners.keys()]) {
        if (k.startsWith(prefix)) folderFocusListeners.delete(k);
      }
      for (const k of [...folderActivationListeners.keys()]) {
        if (k.startsWith(prefix)) folderActivationListeners.delete(k);
      }
    });
  }
  return `${effectiveTab}:${projectId}`;
}

registerSessionReset(() => {
  pendingFolderFocus.clear();
  trackedFolderTabs.clear();
});

/** Проверяет наличие отложенного фокуса папки проекта в текущей вкладке, не удаляя его. */
export function hasPendingProjectFolderFocus(projectId: string, tabId?: string): boolean {
  return pendingFolderFocus.has(folderScopeKey(projectId, tabId));
}

/** Подписывает хост карточки проекта на переключение на вкладку «Структура» при открытии папки. */
export function subscribeProjectFolderActivation(
  projectId: string,
  onActivate: () => void,
  tabId?: string,
): () => void {
  const key = folderScopeKey(projectId, tabId);
  if (pendingFolderFocus.has(key)) {
    onActivate();
  }
  let set = folderActivationListeners.get(key);
  if (!set) {
    set = new Set();
    folderActivationListeners.set(key, set);
  }
  set.add(onActivate);
  return () => {
    set?.delete(onActivate);
    if (set && set.size === 0) folderActivationListeners.delete(key);
  };
}

/** Открывает карточку проекта и передаёт фокус конкретной папке структуры (#557). */
export function openProjectFolderViaBridge(
  projectId: string,
  nodeId: string,
  sourceRect?: CardBridgeSourceRect,
  tabId?: string,
): void {
  const key = folderScopeKey(projectId, tabId);
  pendingFolderFocus.set(key, nodeId);
  const activationListeners = folderActivationListeners.get(key);
  if (activationListeners && activationListeners.size > 0) {
    for (const cb of activationListeners) cb();
  }
  const listeners = folderFocusListeners.get(key);
  if (listeners && listeners.size > 0) {
    pendingFolderFocus.delete(key);
    for (const cb of listeners) cb(nodeId);
  }
  openCardViaBridge({ kind: 'project', id: projectId }, sourceRect);
}

/** Забирает отложенный фокус папки при монтировании вкладки структуры и подписывается на новые. */
export function subscribeProjectFolderFocus(
  projectId: string,
  onFocus: (nodeId: string) => void,
  tabId?: string,
): () => void {
  const key = folderScopeKey(projectId, tabId);
  const pending = pendingFolderFocus.get(key);
  if (pending) {
    pendingFolderFocus.delete(key);
    onFocus(pending);
  }
  let set = folderFocusListeners.get(key);
  if (!set) {
    set = new Set();
    folderFocusListeners.set(key, set);
  }
  set.add(onFocus);
  return () => {
    set?.delete(onFocus);
    if (set && set.size === 0) folderFocusListeners.delete(key);
  };
}
