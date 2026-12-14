/**
 * Отложенный тред для подмены мессенджер-карточки (вердикт 25.09, п.4):
 * замена содержимого верхней карточки `messenger:<id>` идёт через стек
 * (`?cards=`), который несёт только id беседы. Если переход должен открыть
 * ещё и тред (клик по пересланному из треда канала, клик по уведомлению о
 * трэде — #300), тред «пристаивается» здесь — живая карточка потребляет его
 * по подписке, новая — на маунте, подмена id — синхронно в рендере.
 * Модуль-level состояние: потребление одноразовое.
 */

interface StagedThread {
  conversationId: string;
  threadRootId: string | null;
}

let staged: StagedThread | null = null;
const listeners = new Set<() => void>();

export function stageMessengerThread(conversationId: string, threadRootId: string | null): void {
  staged = { conversationId, threadRootId };
  for (const fn of listeners) fn();
}

/**
 * Тред для беседы, если он пристоен к ней; забирает порцию одноразово:
 * - `undefined` — пристойки для этой беседы нет;
 * - `null` — явный сброс треда обратно в основную ленту (#1264);
 * - `string` — открыть указанный тред.
 */
export function takeMessengerThread(conversationId: string): string | null | undefined {
  if (!staged || staged.conversationId !== conversationId) return undefined;
  const threadRootId = staged.threadRootId;
  staged = null;
  return threadRootId;
}

/**
 * Подписка на пристойку треда (#300): живая карточка мессенджера открывает
 * или сбрасывает тред сразу — включая случай «клик по уведомлению/поиску,
 * когда карточка той же беседы уже верхняя» (`openCard`/`replaceTopCard` там no-op).
 */
export function subscribeMessengerThread(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Принудительная навигация уже открытой верхней карточки мессенджера (#1264):
 * если пользователь переключил беседу ВНУТРИ слайдера (`?cards=messenger:C1`,
 * но локальный state уже `C2`), `replaceTopCard({ id: C1 })` окажется no-op.
 * Активный `MessengerEntry` подписан на этот канал и гарантированно переходит
 * в целевую беседу с нужным `threadRootId` (включая `null`).
 */
export interface MessengerNavigationTarget {
  conversationId: string;
  threadRootId: string | null;
}

let stagedNavigation: MessengerNavigationTarget | null = null;
const navigationListeners = new Set<() => void>();

/** Запланировать переключение живой карточки мессенджера на беседу и тред (вкл. `null`). */
export function stageMessengerNavigation(
  conversationId: string,
  threadRootId: string | null,
): void {
  stagedNavigation = { conversationId, threadRootId };
  for (const fn of navigationListeners) fn();
}

/** Забрать отложенную навигацию живой карточки мессенджера (одноразово); `null` — цели нет. */
export function takeMessengerNavigation(): MessengerNavigationTarget | null {
  if (!stagedNavigation) return null;
  const target = stagedNavigation;
  stagedNavigation = null;
  return target;
}

/** Подписка активной карточки мессенджера на внешнюю смену беседы/треда. */
export function subscribeMessengerNavigation(fn: () => void): () => void {
  navigationListeners.add(fn);
  return () => navigationListeners.delete(fn);
}

/**
 * Пристойка «беседа открыта ВНЕШНИМ источником» (уведомление, #719):
 * карточка выбирает вкладку по типу беседы, а не оставляет «Чаты» — чат
 * задачи/письма в списке «Чатов» отсутствует, и беседа выглядела потерянной.
 * Тип беседы уведомление не несёт — он известен только после разрешения самой
 * беседы в теле мессенджера, поэтому пристойка хранит лишь id.
 */
const stagedConversations = new Set<string>();
const conversationListeners = new Set<() => void>();

export function stageMessengerConversation(conversationId: string): void {
  // Множество, а не слот: несколько уведомлений подряд не должны затирать
  // пристойку друг друга (каждая карточка забирает свою беседу).
  stagedConversations.add(conversationId);
  for (const fn of conversationListeners) fn();
}

/** Забрать пристойку беседы (одноразово): true — открытие внешнее. */
export function takeMessengerConversation(conversationId: string): boolean {
  return stagedConversations.delete(conversationId);
}

/** Подписка живой карточки: уведомление той же беседы при открытой карточке
 *  тоже переключает вкладку (openCard в этом случае — no-op). */
export function subscribeMessengerConversation(fn: () => void): () => void {
  conversationListeners.add(fn);
  return () => conversationListeners.delete(fn);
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
