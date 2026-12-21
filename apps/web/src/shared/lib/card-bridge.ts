import { registerSessionReset } from '../session-reset.js';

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

/** Отложенный фокус папки проекта при переходе из гейта или закрытой задачи (#557). */
const pendingFolderFocus = new Map<string, string>();
const folderFocusListeners = new Map<string, Set<(nodeId: string) => void>>();
/** Подписчики карточек проекта на переключение на вкладку структуры при открытии папки. */
const folderActivationListeners = new Map<string, Set<() => void>>();

// Отложенный фокус папки не должен переноситься в чужую сессию после перелогина (AUD-005, W16-23).
registerSessionReset(() => {
  pendingFolderFocus.clear();
});

/** Проверяет наличие отложенного фокуса папки проекта, не удаляя его. */
export function hasPendingProjectFolderFocus(projectId: string): boolean {
  return pendingFolderFocus.has(projectId);
}

/** Подписывает хост карточки проекта на переключение на вкладку «Структура» при открытии папки. */
export function subscribeProjectFolderActivation(
  projectId: string,
  onActivate: () => void,
): () => void {
  if (pendingFolderFocus.has(projectId)) {
    onActivate();
  }
  let set = folderActivationListeners.get(projectId);
  if (!set) {
    set = new Set();
    folderActivationListeners.set(projectId, set);
  }
  set.add(onActivate);
  return () => {
    set?.delete(onActivate);
    if (set && set.size === 0) folderActivationListeners.delete(projectId);
  };
}

/** Открывает карточку проекта и передаёт фокус конкретной папке структуры (#557). */
export function openProjectFolderViaBridge(
  projectId: string,
  nodeId: string,
  sourceRect?: CardBridgeSourceRect,
): void {
  pendingFolderFocus.set(projectId, nodeId);
  const activationListeners = folderActivationListeners.get(projectId);
  if (activationListeners && activationListeners.size > 0) {
    for (const cb of activationListeners) cb();
  }
  const listeners = folderFocusListeners.get(projectId);
  if (listeners && listeners.size > 0) {
    pendingFolderFocus.delete(projectId);
    for (const cb of listeners) cb(nodeId);
  }
  openCardViaBridge({ kind: 'project', id: projectId }, sourceRect);
}

/** Забирает отложенный фокус папки при монтировании вкладки структуры и подписывается на новые. */
export function subscribeProjectFolderFocus(
  projectId: string,
  onFocus: (nodeId: string) => void,
): () => void {
  const pending = pendingFolderFocus.get(projectId);
  if (pending) {
    pendingFolderFocus.delete(projectId);
    onFocus(pending);
  }
  let set = folderFocusListeners.get(projectId);
  if (!set) {
    set = new Set();
    folderFocusListeners.set(projectId, set);
  }
  set.add(onFocus);
  return () => {
    set?.delete(onFocus);
    if (set && set.size === 0) folderFocusListeners.delete(projectId);
  };
}
