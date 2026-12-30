import {
  getActiveMobileHistory,
  stripExitGuardFlags,
} from '../../../app/shell/mobile-history-stack.js';
import { messengerTabSearch } from '../../../shared/chat/messenger-nav.js';

/** Состояние записи истории мобильной навигации мессенджера (#1619). */
export interface ChatHistoryLayerState {
  nodusMobileProject?: boolean;
  nodusProjectDrill?: boolean;
  nodusProjectDrillDepth?: number;
  nodusMobileChat?: boolean;
  nodusMobileThread?: boolean;
  nodusOverlay?: boolean;
}

/**
 * Search адреса беседы, выбранной из списка/поиска: тред прошлой беседы
 * сбрасывается, вкладка — по типу НОВОЙ беседы (#1062); прочие параметры
 * (стек карточек `?cards=`) сохраняются. Тип неизвестен — вкладку не трогаем.
 */
export function selectSearch(
  prev: Record<string, unknown>,
  type: string | undefined,
  hasProject?: boolean,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(prev)) {
    if (key === 'thread' || key === 'message' || key === 'project') continue;
    if (key === 'tab' && type) continue;
    next[key] = value;
  }
  if (type) Object.assign(next, messengerTabSearch(type, hasProject));
  return next;
}

/**
 * Search перехода к беседе внутренней навигацией (пересланное, цитата):
 * вкладка по типу цели, тред цели; тип ещё не разрешён — `?tab=` снимается,
 * и страница добавит его сама по разрешённой беседе (#1062).
 */
export function targetSearch(
  prev: Record<string, unknown>,
  type: string | undefined,
  hasProject?: boolean,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(prev)) {
    if (key === 'thread' || key === 'tab' || key === 'message' || key === 'project') continue;
    next[key] = value;
  }
  if (type) Object.assign(next, messengerTabSearch(type, hasProject));
  return next;
}

/** Очищает унаследованные флаги прошлых слоёв мессенджера перед пушем новой записи. */
export function cleanChatLayerState<T extends object>(prev: T | undefined | null) {
  const base = { ...stripExitGuardFlags(prev) } as Record<string, unknown>;
  delete base.nodusMobileChat;
  delete base.nodusMobileThread;
  delete base.nodusMobileProject;
  delete base.nodusProjectDrill;
  delete base.nodusProjectDrillDepth;
  return base;
}

/** Откатывает `1 + drillDepth` шагов истории (саму запись чата/проекта и вложенные слои `ProjectSpace`). */
export function popWithProjectDrill(state: {
  nodusProjectDrill?: boolean;
  nodusProjectDrillDepth?: number;
}): void {
  const drillDepth =
    typeof state.nodusProjectDrillDepth === 'number'
      ? Math.max(0, state.nodusProjectDrillDepth)
      : state.nodusProjectDrill
        ? 1
        : 0;
  const steps = 1 + drillDepth;
  if (steps > 1 && typeof window.history.go === 'function') {
    window.history.go(-steps);
  } else {
    window.history.back();
  }
}

/** Читает актуальное состояние записи истории для мобильного стека мессенджера. */
export function currentChatHistoryState(): ChatHistoryLayerState | null {
  return (getActiveMobileHistory()?.location.state ??
    window.history.state) as ChatHistoryLayerState | null;
}
