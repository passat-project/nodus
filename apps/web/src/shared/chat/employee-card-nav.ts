import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { ConversationType } from '@nodus/contracts';

import { openCardViaBridge, type CardBridgeSourceRect } from '../lib/card-bridge.js';

/**
 * Профиль сотрудника из мессенджера (#972, #1618):
 * - из личного чата (`direct`) — карточка стартует вкладкой «Задачи», чтобы не
 *   дублировать уже открытый личный диалог;
 * - из любого группового чата, канала, треда, обсуждения задачи/письма/проекта
 *   или панели участников — стартует вкладкой «Чат», чтобы сразу написать
 *   человеку лично.
 *
 * Стек карточек (`?cards=`) несёт только `{kind,id}`, поэтому стартовая
 * вкладка «пристаивается» здесь — по образцу messenger-nav.ts: новая карточка
 * потребляет пристойку на маунте, уже открытая — по подписке (openCard на той
 * же верхней карточке — no-op).
 *
 * Модуль-level состояние: потребление одноразовое и только для своего
 * сотрудника (несколько кликов подряд не должны затирать пристойку друг друга).
 */

/** Стартовая вкладка карточки сотрудника при переходе из мессенджера. */
export type EmployeeCardStartTab = 'chat' | 'tasks';

/** Очередь отложенных стартовых вкладок по ID сотрудника. */
const staged = new Map<string, EmployeeCardStartTab>();
/** Подписчики живых карточек на появление новой пристойки. */
const listeners = new Set<() => void>();

/** Контекст стартовой вкладки для лент и встроенных элементов сообщений. */
const EmployeeCardStartTabContext = createContext<EmployeeCardStartTab>('chat');

/** Определить стартовую вкладку профиля по типу беседы: ЛС → «Задачи», остальное → «Чат». */
export function employeeCardTabForConversation(
  conversationType: ConversationType | null | undefined,
): EmployeeCardStartTab {
  return conversationType === 'direct' ? 'tasks' : 'chat';
}

/** Провайдер стартовой вкладки профиля для ленты беседы (без проброса пропсов вглубь). */
export function EmployeeCardNavProvider({
  conversationType,
  children,
}: {
  /** Тип открытой беседы, определяющий целевую вкладку карточки. */
  conversationType: ConversationType | null | undefined;
  /** Дочернее дерево ленты сообщений. */
  children: ReactNode;
}) {
  const startTab = employeeCardTabForConversation(conversationType);
  return createElement(EmployeeCardStartTabContext.Provider, { value: startTab }, children);
}

/** Прочитать стартовую вкладку карточки сотрудника из контекста текущей беседы. */
export function useChatEmployeeCardStartTab(): EmployeeCardStartTab {
  return useContext(EmployeeCardStartTabContext);
}

/** Сохранить стартовую вкладку для сотрудника и уведомить уже открытую карточку. */
export function stageEmployeeCardTab(userId: string, tab: EmployeeCardStartTab): void {
  staged.set(userId, tab);
  for (const fn of listeners) fn();
}

/** Прочитать пристойку без потребления: useState-инициализаторы React
 *  StrictMode в dev вызывает дважды (иначе первый `take` съедает вкладку,
 *  второй получает null → «Чат», #1792). Потребление — после commit. */
export function peekEmployeeCardTab(userId: string): EmployeeCardStartTab | null {
  return staged.get(userId) ?? null;
}

/** Забрать стартовую вкладку сотрудника (одноразово). */
export function takeEmployeeCardTab(userId: string): EmployeeCardStartTab | null {
  const tab = staged.get(userId);
  if (!tab) return null;
  staged.delete(userId);
  return tab;
}

/** Стартовая вкладка для маунта карточки: читает пристойку без потребления
 *  (StrictMode в dev дважды зовёт initializer), а гасит её после commit. */
export function useInitialEmployeeCardTab(userId: string): EmployeeCardStartTab | null {
  const [initial] = useState(() => peekEmployeeCardTab(userId));
  useEffect(() => {
    takeEmployeeCardTab(userId);
  }, [userId]);
  return initial;
}

/** Подписка живой карточки: клик при уже открытой карточке тоже меняет
 *  вкладку (openCard в этом случае — no-op, без подписки пристойка зависла бы). */
export function subscribeEmployeeCardTab(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Единый вход в профиль из мессенджера: аватар сообщения, панель участников,
 *  чип @упоминания, шапка личного чата. rect источника — shared-element FLIP
 *  (карточка раскрывается из кликнутого места, закрытие возвращает в чат). */
export function openEmployeeCardFromChat(
  userId: string,
  sourceRect?: CardBridgeSourceRect,
  startTab: EmployeeCardStartTab = 'chat',
): void {
  stageEmployeeCardTab(userId, startTab);
  openCardViaBridge({ kind: 'employee', id: userId }, sourceRect);
}
